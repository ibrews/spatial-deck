#!/usr/bin/env python3
"""Serve the deck for headless passes — concurrent, so it doesn't fake its own bugs.

USE THIS, NOT `python3 -m http.server`. The stdlib one-liner is single-threaded
with a tiny listen backlog, and a headless sweep opens many subresource requests
at once (a slide's images, SVGs and videos together). The server resets the
overflow, so Chrome reports `net::ERR_CONNECTION_RESET` /
`ERR_SOCKET_NOT_CONNECTED` on random assets and the deck renders *blank image
slides* that look exactly like real deck defects.

That misdiagnosis has now cost two separate QA passes (2026-10-07 and
2026-10-08), the second one while building tools/sweep_deck.mjs — four phantom
"broken image" failures that were the server, not the deck. Hence this file:
the fix belongs next to the tool that needs it, not in a note somebody has to
remember to read.

    python3 tools/serve_deck.py                 # port 8000, repo root
    python3 tools/serve_deck.py --port 8411
    python3 tools/serve_deck.py --dir /tmp/some-deck-checkout

Then, in another shell:
    node tools/sweep_deck.mjs http://localhost:8411/ /tmp/sweep 375 812 phone
"""
import argparse
import errno
import functools
import os
import re
import socket
import sys
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer


class DeckServer(ThreadingHTTPServer):
    # The default is 5. A sweep can have dozens of requests in flight for one
    # slide; anything that doesn't fit the backlog is reset, not queued.
    request_queue_size = 256
    daemon_threads = True
    # Elsewhere this only skips the wait after a restart. On Windows it lets a second server take a port that is in use,
    # and the browser then gets whichever deck answers first.
    allow_reuse_address = os.name != "nt"

    def server_bind(self):
        # Windows also lets 0.0.0.0 and 127.0.0.1 share a port. Asking for it exclusively would refuse a quick restart,
        # so see whether somebody answers there.
        if os.name == "nt" and self.server_address[1]:
            with socket.socket() as s:
                s.settimeout(0.3)
                if s.connect_ex(("127.0.0.1", self.server_address[1])) == 0:
                    raise OSError(errno.EADDRINUSE, "another program is using it")
        super().server_bind()

    def handle_error(self, request, client_address):
        if not isinstance(sys.exc_info()[1], (ConnectionError, TimeoutError)):  # a browser or phone that went away is not news
            super().handle_error(request, client_address)


class RangeHandler(SimpleHTTPRequestHandler):
    """Adds byte ranges. The stdlib handler ignores Range, so Chrome treats every video as unseekable
    (video.seekable is 0-0): setting currentTime or looping a section silently does nothing."""

    def send_head(self):
        self._span = None
        path = self.translate_path(self.path)
        m = re.fullmatch(r"bytes=(\d*)-(\d*)", self.headers.get("Range", "").strip())
        if not os.path.isfile(path):
            return super().send_head()
        size = os.path.getsize(path)
        if not m or m[1] == m[2] == "":
            return super().send_head()
        if m[1]:
            start, end = int(m[1]), min(int(m[2]) if m[2] else size - 1, size - 1)
        else:
            start, end = max(0, size - int(m[2])), size - 1  # last N bytes
        if start > end:
            self.send_response(416)
            self.send_header("Content-Range", f"bytes */{size}")
            self.send_header("Content-Length", "0")
            self.end_headers()
            return None
        f = open(path, "rb")
        f.seek(start)
        self._span = end - start + 1
        self.send_response(206)
        self.send_header("Content-Type", self.guess_type(path))
        self.send_header("Content-Range", f"bytes {start}-{end}/{size}")
        self.send_header("Content-Length", str(self._span))
        self.end_headers()
        return f

    def end_headers(self):
        self.send_header("Accept-Ranges", "bytes")
        super().end_headers()

    def copyfile(self, source, outputfile):
        left = getattr(self, "_span", None)
        try:
            if left is None:
                return super().copyfile(source, outputfile)
            while left > 0:
                chunk = source.read(min(left, 1 << 16))
                if not chunk:
                    break
                outputfile.write(chunk)
                left -= len(chunk)
        except (ConnectionError, TimeoutError):  # Windows raises ConnectionAbortedError here
            pass  # a browser drops a video request as soon as it has what it needs


class QuietHandler(RangeHandler):
    def log_message(self, fmt, *args):  # a sweep makes thousands of these
        pass


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--port", type=int, default=8000)
    ap.add_argument("--dir", default=str(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))))
    ap.add_argument("--verbose", action="store_true", help="log every request")
    args = ap.parse_args()

    handler = functools.partial(
        RangeHandler if args.verbose else QuietHandler, directory=args.dir
    )
    try:
        httpd = DeckServer(("127.0.0.1", args.port), handler)
    except OSError as e:
        ap.error(f"port {args.port} is not free ({e.strerror}); try --port {args.port + 1}")
    with httpd:
        print(f"serving {args.dir} at http://localhost:{args.port}/ "
              f"(threaded, backlog {DeckServer.request_queue_size}) — ctrl-c to stop")
        try:
            httpd.serve_forever()
        except KeyboardInterrupt:
            print("\nstopped")
    return 0


if __name__ == "__main__":
    # Windows pipes default to cp1252, which cannot print the symbols used here.
    for stream in (sys.stdout, sys.stderr):
        stream.reconfigure(encoding="utf-8", errors="replace")
    raise SystemExit(main())
