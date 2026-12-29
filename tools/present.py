#!/usr/bin/env python3
"""Present from this laptop with your phone as the remote. No internet, no account, no app.

    python3 tools/present.py                  # this repo's deck
    python3 tools/present.py --html ~/Desktop/my-talk/index.html

It serves the deck on the local network and prints two addresses: one to open here, and one for the phone. The easy way
to get the phone there is the presenter window: press N on the deck, then Phone, and scan the code. (Not on the
projector: whoever scans it can drive the talk.) The phone shows notes, the clock, your pace and the next click, and has
Next, Back, Black and a slide list. Any number of phones can connect; the deck goes on without them if they drop.

The phone must be able to reach the laptop. Conference Wi-Fi often blocks that between guests, so the dependable setup is
the phone's own hotspot with the laptop joined to it. Nothing leaves that network.

Who can connect: this computer, and anyone with the phone address, which carries a random key made fresh on each run.
It is plain http, so on a network you do not trust somebody could read that key; use the hotspot. A phone can load only
what really lies in the deck's folder: not tools/, dotfiles or credentials, and nothing a symlink points to elsewhere.
Stdlib only.
"""
import argparse
import functools
import hmac
import json
import os
import queue
import secrets
import socket
import sys
import threading
import time
import unicodedata
import webbrowser
from collections import Counter
from http import HTTPStatus
from http.cookies import SimpleCookie
from pathlib import Path
from urllib.parse import parse_qs, unquote, urlsplit

sys.path.insert(0, str(Path(__file__).resolve().parent))
from serve_deck import DeckServer, QuietHandler  # noqa: E402

REPO = Path(__file__).resolve().parent.parent
PRIVATE = {"notes-config.json", "providers.json", ".nano-banana-config.json"}
MAX_BODY = 4 << 20
MAX_PER_ADDRESS = 40    # open connections from one other machine; a phone with previews on uses six


class Hub:
    """Carries messages between one deck and any number of phones. Commands are never stored: a press that cannot be
    delivered now is refused, because a Next that arrives a minute late is worse than none."""

    def __init__(self):
        self.lock = threading.Lock()
        self.deck = None            # queue of the deck page in charge
        self.window = 0
        self.phones = set()
        self.page = ""              # the phone page, supplied by the deck so the two always match
        self.last = {}              # newest 'deck' and 'state' message, for a phone that connects mid-talk

    def join(self, role):
        q = queue.Queue(maxsize=200)
        with self.lock:
            if role == "deck":
                if self.deck:
                    self._put(self.deck, {"type": "replaced"})
                self.window += 1
                self.deck = q
                self.last = {}
                self._all({"type": "gone"})
            else:
                self.phones.add(q)
                for m in (self.last.get("deck"), self.last.get("state")):
                    if m:
                        self._put(q, m)
            self._count()
        return q

    def leave(self, q):
        with self.lock:
            if q is self.deck:
                self.deck = None
                self.last = {}
                self._all({"type": "gone"})
            elif q in self.phones:
                self.phones.discard(q)
                self._count()

    def _put(self, q, m):
        try:
            q.put_nowait(m)
        except queue.Full:
            pass  # that client stopped reading; its connection is about to be dropped anyway

    def _all(self, m):
        for q in self.phones:
            self._put(q, m)

    def _count(self):
        if self.deck:
            self._put(self.deck, {"type": "phones", "n": len(self.phones), "window": self.window})

    def from_deck(self, m):
        with self.lock:
            if not self.deck or m.get("window") != self.window:
                return
            if m.get("type") == "page":
                self.page = str(m.get("html", ""))
            elif m.get("type") in ("deck", "state"):
                self.last[m["type"]] = m
                self._all(m)

    def command(self, m):
        with self.lock:
            if not self.deck or "state" not in self.last:
                return False
            self._put(self.deck, {"type": "cmd", "cmd": str(m.get("cmd", ""))[:20], "arg": m.get("arg"),
                                  "at": int(time.time() * 1000)})  # same clock as the deck, which drops a press it gets to too late
            return True


class PresentServer(DeckServer):
    """Limits what one other machine can hold open. A laptop allows a program a few hundred open files (256 on macOS); a
    stranger's silent connections must not use them up, because the deck itself is served from here."""

    def __init__(self, *a):
        self.open, self.open_lock = Counter(), threading.Lock()
        super().__init__(*a)

    def process_request(self, request, client_address):
        ip = client_address[0]
        with self.open_lock:
            full = ip != "127.0.0.1" and self.open[ip] >= MAX_PER_ADDRESS
            if not full:
                self.open[ip] += 1
        if full:
            return self.shutdown_request(request)
        super().process_request(request, client_address)

    def process_request_thread(self, request, client_address):
        try:
            super().process_request_thread(request, client_address)
        finally:
            with self.open_lock:
                self.open[client_address[0]] -= 1


class Handler(QuietHandler):
    timeout = 10    # seconds to say what you want; a connection that stays silent is closed

    def __init__(self, *a, cfg, hub, **k):
        self.cfg, self.hub = cfg, hub
        super().__init__(*a, **k)

    # ── who is asking ──
    def _local(self):
        return self.client_address[0] in ("127.0.0.1", "::1")

    def _keyed(self):
        c = SimpleCookie()
        try:
            c.load(self.headers.get("Cookie", ""))
        except Exception:  # noqa: BLE001 — a malformed cookie is no cookie
            return False
        v = c.get("sd_key_%d" % self.server.server_port)
        return bool(v) and hmac.compare_digest(v.value.encode(), self.cfg["key"].encode())

    def _same_site(self):
        origin = self.headers.get("Origin")
        return (origin is None or urlsplit(origin).netloc == self.headers.get("Host")) and self.headers.get("Sec-Fetch-Site", "same-origin") in ("same-origin", "none")

    def _known_host(self):
        # A web page elsewhere can point its own name at this machine (DNS rebinding); it cannot fake the Host header.
        host = self.headers.get("Host", "").rsplit(":", 1)[0].strip("[]").lower()
        return host in self.cfg["hosts"]

    def _say(self, status, body=b"", ctype="text/plain; charset=utf-8", **headers):
        body = body.encode() if isinstance(body, str) else body
        self.send_response(status)
        for k, v in {"Content-Type": ctype, "Content-Length": str(len(body)), "Cache-Control": "no-store", **headers}.items():
            self.send_header(k.replace("_", "-"), v)
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)

    def _deny(self):
        self._say(HTTPStatus.FORBIDDEN, "Scan the code in the presenter window (press N on the deck, then Phone).")

    def end_headers(self):
        # Another site must not show the deck in a frame: a framed deck would take the real one's place with the phone.
        self.send_header("Content-Security-Policy", "frame-ancestors 'self'")
        self.send_header("X-Frame-Options", "SAMEORIGIN")
        super().end_headers()

    # ── requests ──
    def do_GET(self):
        url = urlsplit(self.path)
        if not self._known_host():
            return self._deny()
        if url.path == "/r" and "k" in (q := parse_qs(url.query)):
            if not hmac.compare_digest(q["k"][0].encode(), self.cfg["key"].encode()):
                return self._deny()
            # The key moves out of the address bar, so a screenshot or a shared tab does not hand it on.
            return self._say(HTTPStatus.SEE_OTHER, Location="/r",
                             Set_Cookie=f"sd_key_{self.server.server_port}={self.cfg['key']}; HttpOnly; SameSite=Strict; Path=/; Max-Age=43200")
        if not (self._local() or self._keyed()):
            return self._deny()
        if url.path == "/r":
            return self._phone_page()
        if url.path == "/_sd/events":
            if not self._same_site():  # another site could not read this, but it could push the deck out of its seat
                return self._deny()
            return self._events(parse_qs(url.query).get("as", ["phone"])[0])
        if self._hidden(url.path):
            return self._say(HTTPStatus.NOT_FOUND, "Not found")
        if url.path == "/" or url.path == "/" + self.cfg["page"]:
            return self._deck_page()
        # From here on it is a file. A paused video stops reading for as long as it likes; a phone that left must not.
        self.connection.settimeout(None if self._local() else 60)
        return super().do_GET()

    def do_HEAD(self):
        if not self._known_host() or not (self._local() or self._keyed()):
            return self._deny()
        if self._hidden(urlsplit(self.path).path):
            return self._say(HTTPStatus.NOT_FOUND)
        return super().do_HEAD()

    def _hidden(self, path):
        path = unquote(path)
        if "\0" in path or self._private(path):
            return True
        # The name in the address is not the last word: follow symlinks and look again at where the file really is.
        root, real = (os.path.realpath(p) for p in (self.directory, self.translate_path(self.path)))
        if real == root:
            return False
        if not real.startswith(os.path.join(root, "")):
            return not self._local()  # linked from elsewhere: fine for the deck on this computer, not for the network
        return self._private(real[len(root):])

    @staticmethod
    def _private(path):
        # macOS and Windows open TOOLS/Providers.JSON too, and Windows ignores trailing dots and anything after a colon.
        parts = [unicodedata.normalize("NFKC", p).casefold().split(":")[0].rstrip(". ") or "." for p in path.replace("\\", "/").split("/") if p]
        return any(p.startswith(".") or p in PRIVATE for p in parts) or parts[:1] == ["tools"]

    def list_directory(self, path):
        self._say(HTTPStatus.NOT_FOUND, "Not found")
        return None

    def _deck_page(self):
        s = Path(self.directory, self.cfg["page"]).read_text(encoding="utf-8")
        if self._local():  # only the page on this computer may be the deck; phones get the file as it is
            i = s.lower().find("<head")
            i = s.find(">", i) + 1 if i >= 0 else 0
            s = s[:i] + "<script>window.SD_RELAY=" + json.dumps({"url": self.cfg["phone"]}).replace("<", "\\u003c") + "</script>" + s[i:]
        self._say(HTTPStatus.OK, s, "text/html; charset=utf-8")

    def _phone_page(self):
        page = self.hub.page or ('<!doctype html><meta name="viewport" content="width=device-width"><meta http-equiv="refresh" content="2">'
                                 '<body style="font:18px system-ui;padding:2em;background:#14171b;color:#eef1f6">Open the deck on the laptop first. This page follows on its own.')
        self._say(HTTPStatus.OK, page, "text/html; charset=utf-8")

    def _events(self, role):
        if role == "deck" and not self._local():
            return self._deny()
        q = self.hub.join("deck" if role == "deck" else "phone")
        try:
            self.send_response(HTTPStatus.OK)
            self.send_header("Content-Type", "text/event-stream")
            self.send_header("Cache-Control", "no-store")
            self.send_header("Connection", "close")
            self.end_headers()
            self.wfile.write(b"retry: 700\n\n")
            self.connection.settimeout(8)  # a phone that walked out of range must not hold its slot
            while True:
                try:
                    m = q.get(timeout=1 if role == "deck" else 3)  # a closed deck tab only shows as a failed write
                except queue.Empty:
                    # A deck behind another window may go quiet: browsers slow its timers, not its connection. Say it is there.
                    alive = q is not self.hub.deck and self.hub.deck is not None
                    self.wfile.write(b'data: {"type": "alive"}\n\n' if alive else b": still here\n\n")
                    continue
                self.wfile.write(b"data: " + json.dumps(m).encode() + b"\n\n")
                if m["type"] == "replaced":
                    return
        except OSError:
            pass
        finally:
            self.hub.leave(q)
            self.close_connection = True

    def do_POST(self):
        if not self._known_host() or not self._same_site() or not (self._local() or self._keyed()):
            return self._deny()
        try:
            n = int(self.headers.get("Content-Length", 0))
            if not 0 <= n <= MAX_BODY or not self.headers.get("Content-Type", "").startswith("application/json"):
                raise ValueError
            m = json.loads(self.rfile.read(n))
            if not isinstance(m, dict):
                raise ValueError
        except ValueError:
            return self._say(HTTPStatus.BAD_REQUEST, "Bad request")
        if self.path == "/_sd/deck" and self._local():
            self.hub.from_deck(m)
            return self._say(HTTPStatus.OK, "{}", "application/json")
        if self.path == "/_sd/cmd":
            ok = self.hub.command(m)
            return self._say(HTTPStatus.OK if ok else HTTPStatus.CONFLICT, "{}", "application/json")
        return self._say(HTTPStatus.NOT_FOUND, "Not found")


def addresses():
    """This machine's addresses on the local network, the one with the default route first. Sends nothing."""
    found = []
    for probe in ("10.255.255.255", "192.0.2.1"):
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as s:
            try:
                s.connect((probe, 9))  # UDP connect only picks a route
                found.append(s.getsockname()[0])
            except OSError:
                pass
    try:
        found += [a[4][0] for a in socket.getaddrinfo(socket.gethostname(), None, socket.AF_INET)]
    except OSError:
        pass
    return [a for a in dict.fromkeys(found) if not a.startswith(("127.", "0."))]


def make_server(page: Path, port=8000, ip=None, key=None):
    ips = [ip] if ip else addresses()
    cfg = {"page": page.name, "key": key or secrets.token_urlsafe(9)}
    hub = Hub()
    httpd = PresentServer(("0.0.0.0", port), functools.partial(Handler, cfg=cfg, hub=hub, directory=str(page.parent)))
    port = httpd.server_port
    name = socket.gethostname().lower().removesuffix(".local")
    cfg["hosts"] = {"localhost", "127.0.0.1", "::1", name, name + ".local", *addresses(), *ips}
    cfg["phone"] = f"http://{ips[0]}:{port}/r?k={cfg['key']}" if ips else ""
    return httpd, cfg, ips


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--html", type=Path, default=REPO / "index.html", help="the deck (default: this repo's index.html)")
    ap.add_argument("--port", type=int, default=8000)
    ap.add_argument("--ip", help="address to put in the phone link, when the guess is wrong")
    ap.add_argument("--no-open", action="store_true", help="do not open the browser")
    a = ap.parse_args()
    page = a.html.expanduser().resolve()
    if not page.is_file():
        ap.error(f"no such deck: {page}")
    try:
        httpd, cfg, ips = make_server(page, a.port, a.ip)
    except OSError as e:
        ap.error(f"port {a.port} is not free ({e.strerror}); try --port {a.port + 1}")
    here = f"http://localhost:{httpd.server_port}/"
    print(f"deck   {here}")
    print(f"phone  {cfg['phone']}" if ips else "phone  this computer is on no network; join the phone's hotspot and start again")
    for ip in ips[1:]:
        print(f"       or http://{ip}:{httpd.server_port}/r?k={cfg['key']}")
    print("Press N on the deck, then Phone, to scan it. Ctrl-C stops.", flush=True)
    if not a.no_open:
        webbrowser.open(here)
    with httpd:
        try:
            httpd.serve_forever()
        except KeyboardInterrupt:
            print("\nstopped")
    return 0


if __name__ == "__main__":
    # Windows pipes default to cp1252, which cannot print the symbols used here.
    import sys
    for stream in (sys.stdout, sys.stderr):
        stream.reconfigure(encoding="utf-8", errors="replace")
    raise SystemExit(main())
