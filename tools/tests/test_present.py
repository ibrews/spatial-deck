"""The server behind the phone remote: what it hands out, to whom, and what a stranger on the same network can do to it.

    python3 -m unittest discover -s tools/tests
"""
import os
import socket
import sys
import tempfile
import threading
import time
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import present  # noqa: E402


class Relay(unittest.TestCase):
    def test_delayed_window_cannot_replace_the_current_state_or_page(self):
        h = present.Hub()
        a = h.join("deck")
        first = a.get_nowait().get("window", "a")
        phone = h.join("phone")
        b = h.join("deck")
        second = b.get_nowait().get("window", "b")
        while not phone.empty():
            phone.get_nowait()  # transition before the new deck posts
        for window, slide in [(second, 7), (first, 2)]:
            h.from_deck({"type": "page", "window": window, "html": str(slide)})
            h.from_deck({"type": "deck", "window": window, "title": str(slide)})
            h.from_deck({"type": "state", "window": window, "slide": slide})
        self.assertEqual(h.last["state"]["slide"], 7)
        self.assertEqual(h.page, "7")
        self.assertEqual(h.last["deck"]["title"], "7")
        self.assertEqual(phone.get_nowait()["type"], "deck")
        self.assertEqual(phone.get_nowait()["slide"], 7)
        self.assertTrue(phone.empty())

    def test_deck_gets_both_directions_even_before_state_catches_up(self):
        h = present.Hub()
        q = h.join("deck")
        window = q.get_nowait().get("window")
        h.from_deck({"type": "state", "window": window, "blank": "black"})
        self.assertTrue(h.command({"cmd": "next"}))
        self.assertTrue(h.command({"cmd": "next"}))
        self.assertEqual(q.get_nowait()["cmd"], "next")
        self.assertEqual(q.get_nowait()["cmd"], "next")
        self.assertTrue(h.command({"cmd": "prev"}))
        self.assertEqual(q.get_nowait()["cmd"], "prev")
        h.from_deck({"type": "state", "window": window, "blank": ""})
        self.assertTrue(h.command({"cmd": "next"}))
        self.assertTrue(h.command({"cmd": "next"}))
        self.assertEqual(q.qsize(), 2)  # ordinary quick advances still work


LAN = next(iter(present.addresses()), None)


@unittest.skipUnless(LAN, "no LAN address")
class PresentServer(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        base = Path(tmp.name)
        self.deck = base / "deck"
        for name, text in {"index.html": "<head></head>deck", "media/a.txt": "PICTURE", ".git/config": "SECRET", "tools/providers.json": "SECRET",
                           "notes-config.json": "SECRET", "../outside.txt": "OUTSIDE"}.items():
            p = self.deck / name
            p.parent.mkdir(parents=True, exist_ok=True)
            p.write_text(text, encoding="utf-8")
        self.httpd, cfg, _ = present.make_server(self.deck / "index.html", 0, LAN, "K")
        self.port = self.httpd.server_port
        threading.Thread(target=self.httpd.serve_forever, daemon=True).start()
        self.addCleanup(self.httpd.server_close)
        self.addCleanup(self.httpd.shutdown)

    def ask(self, path, host=LAN, method="GET", key=True, headers="", wait=5):
        with socket.create_connection((host, self.port), wait) as s:
            s.sendall(f"{method} {path} HTTP/1.1\r\nHost: {host}:{self.port}\r\n{f'Cookie: sd_key_{self.port}=K' if key else 'X-No: key'}\r\n{headers}\r\n".encode())
            out = b""
            while chunk := s.recv(65536):
                out += chunk
        return out

    def status(self, *a, **k):
        return int(self.ask(*a, **k).split(b" ", 2)[1])

    def test_private_files_stay_private_however_the_address_is_spelled(self):
        self.assertIn(b"PICTURE", self.ask("/media/a.txt"))
        for p in ("/.git/config", "//.git/config", "/media/..%2f.git/config", "/%5c.git/config", "/tools/providers.json", "/x/../tools/providers.json",
                  "/notes-config.json", "/../outside.txt", "/..%2foutside.txt", "/%00", "/media/"):
            self.assertEqual(self.status(p), 404, p)

    def test_other_spellings_macos_and_windows_accept(self):
        for p in ("/TOOLS/Providers.JSON", "/Notes-Config.json", "/tools./x", "/notes-config.json::$DATA", "/notes-config.json%20", "/tool\u017f/x"):
            self.assertTrue(present.Handler._private(present.unquote(p)), p)
        self.assertFalse(present.Handler._private("/images/my.tools/a.png"))

    @unittest.skipUnless(hasattr(os, "symlink") and os.name != "nt", "needs symlinks")
    def test_a_symlink_does_not_open_a_way_out_to_the_network(self):
        (self.deck / "media/out.txt").symlink_to(self.deck.parent / "outside.txt")
        (self.deck / "media/repo").symlink_to(self.deck / ".git")
        (self.deck / "media/same.txt").symlink_to(self.deck / "media/a.txt")
        self.assertEqual(self.status("/media/out.txt"), 404)
        self.assertEqual(self.status("/media/out.txt", method="HEAD"), 404)
        self.assertEqual(self.status("/media/repo/config"), 404)
        self.assertEqual(self.status("/media/same.txt"), 200)
        # The projector still shows a clip that is linked in from another drive.
        self.assertIn(b"OUTSIDE", self.ask("/media/out.txt", "127.0.0.1", key=False))
        self.assertEqual(self.status("/media/repo/config", "127.0.0.1", key=False), 404)

    def test_a_port_in_use_is_refused_not_shared(self):
        # Windows would let both bind; the browser then gets either deck and the phone's key fits only one of them.
        with self.assertRaises(OSError):
            present.make_server(self.deck / "index.html", self.port, LAN, "K")[0].server_close()
        with self.assertRaises(OSError):  # a plain local server on the same port, too
            present.DeckServer(("127.0.0.1", self.port), present.QuietHandler).server_close()

    def test_a_connection_that_vanishes_leaves_the_terminal_quiet(self):
        import contextlib
        import io
        import struct
        err = io.StringIO()
        with contextlib.redirect_stderr(err):
            for start in (b"", b"GET / HT", b"POST /_sd/cmd HTTP/1.1\r\nHost: localhost\r\nContent-Type: application/json\r\nContent-Length: 50\r\n\r\n{"):
                for _ in range(10):
                    s = socket.create_connection(("127.0.0.1", self.port))
                    s.setsockopt(socket.SOL_SOCKET, socket.SO_LINGER, struct.pack("hh" if os.name == "nt" else "ii", 1, 0))  # close with a reset
                    if start:
                        s.sendall(start)
                    time.sleep(.02)
                    s.close()
            time.sleep(.3)
        self.assertEqual(err.getvalue(), "")

    def test_no_other_site_may_frame_the_deck(self):
        self.assertIn(b"frame-ancestors 'self'", self.ask("/", "127.0.0.1", key=False))

    def test_a_negative_length_is_refused_at_once(self):
        self.assertEqual(self.status("/_sd/cmd", "127.0.0.1", "POST", False, "Content-Type: application/json\r\nContent-Length: -1\r\n", 3), 400)

    def test_silent_connections_cannot_crowd_out_the_deck(self):
        self.httpd.RequestHandlerClass.func.timeout, old = 1, self.httpd.RequestHandlerClass.func.timeout
        self.addCleanup(setattr, self.httpd.RequestHandlerClass.func, "timeout", old)
        idle = [socket.create_connection((LAN, self.port)) for _ in range(present.MAX_PER_ADDRESS + 40)]
        self.addCleanup(lambda: [s.close() for s in idle])
        time.sleep(.3)
        self.assertLessEqual(self.httpd.open[LAN], present.MAX_PER_ADDRESS)
        self.assertIn(b"deck", self.ask("/", "127.0.0.1", key=False))
        time.sleep(1.5)
        self.assertEqual(self.httpd.open[LAN], 0, "a silent connection is closed")
        self.assertEqual(self.status("/media/a.txt"), 200)


if __name__ == "__main__":
    unittest.main()
