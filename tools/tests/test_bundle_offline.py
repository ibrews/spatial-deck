"""tools/bundle_offline.py: remote files come along, and the check catches a copy that would fail on stage.
No test touches the network; downloads are answered from FAKE. Tests that open a browser skip when there is none.
    python3 -m unittest discover -s tools/tests -p 'test_bundle_offline.py'"""
import base64
import contextlib
import io
import json
import shutil
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "tools"))
import bundle_offline as bo  # noqa: E402
import capture_slides  # noqa: E402

PNG = base64.b64decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==")
FACE = "/* {n} */\n@font-face {{ font-family:'F'; src:url(https://fonts.gstatic.com/{n}.woff2) format('woff2'); unicode-range:{r}; }}\n"
DECK = """<!doctype html><html><head><link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=F&amp;display=swap" rel="stylesheet">
<script type="importmap">{"imports":{"three":"https://cdn.test/three.js","three/addons/":"https://cdn.test/jsm/"}}</script></head><body>
<script>
const SRC=['https://img.test/a.png','images/b.png'],allSlides=[];let current=0;
for(const s of SRC){const d=document.createElement('div');d.innerHTML='<img src="'+s+'">';document.body.append(d);allSlides.push(d);}
const total=allSlides.length;function goTo(i){current=i;}
async function model(){const T=await import('three');const {L}=await import('three/addons/loaders/L.js');document.title=T.V+L;}model();
</script></body></html>"""


def has_chrome():
    try:
        with contextlib.redirect_stderr(io.StringIO()):
            return bool(capture_slides.find_chrome())
    except SystemExit:
        return False


class Bundle(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, self.tmp, True)
        self.deck = self.tmp / "deck"
        (self.deck / "images").mkdir(parents=True)
        (self.deck / "images/b.png").write_bytes(PNG)
        (self.deck / "slides").mkdir()
        (self.deck / "slides/look.js").write_text('ln.href="https://fonts.googleapis.com/css2?family=F&display=swap";', encoding="utf-8")
        (self.deck / "tools").mkdir()
        (self.deck / "drafts").mkdir()
        (self.deck / "drafts/private.txt").write_text("x", encoding="utf-8")
        (self.deck / "notes-config.json").write_text('{"key":"secret"}', encoding="utf-8")
        (self.deck / "index.html").write_text(DECK, encoding="utf-8")
        self.net = {
            "https://fonts.googleapis.com/css2?family=F&display=swap": ((FACE.format(n="latin", r="U+0000-00FF") + FACE.format(n="cyrillic", r="U+0400-045F")).encode(), "text/css"),
            "https://fonts.gstatic.com/latin.woff2": (b"wOF2", "font/woff2"),
            "https://img.test/a.png": (PNG, "image/png"),
            "https://cdn.test/three.js": (b"export const V='three ok ';", "text/javascript"),
            "https://cdn.test/jsm/loaders/L.js": (b"import {V} from 'three';import {u} from '../utils/U.js';export const L=u+V.length;", "text/javascript"),
            "https://cdn.test/jsm/utils/U.js": (b"export const u='addon ok ';", "text/javascript"),
        }
        real = bo.fetch
        self.addCleanup(setattr, bo, "fetch", real)

        def fake(url):
            if url not in self.net:
                raise OSError("no such host")
            return self.net[url]
        bo.fetch = fake

    def run_tool(self, *args):
        argv, sys.argv = sys.argv, ["bundle_offline.py", *map(str, args)]
        buf = io.StringIO()
        try:
            with contextlib.redirect_stdout(buf):
                return bo.main(), buf.getvalue()
        finally:
            sys.argv = argv

    def test_only_complete_paths_name_folders(self):
        page = self.deck / "index.html"
        paths = ["Custom/Pat's [2].png", "More photos/Pat's.png", "Art/[2].png", "Icons/a b.svg"]
        for name in paths:
            p = self.deck / name
            p.parent.mkdir()
            p.write_bytes(PNG)
        page.write_text("""'drafts/person averaged 2.50' 'drafts/missing.png' "drafts/private.txt later"
            "Custom/Pat's%20[2].png" "More%20photos/Pat's.png" './Art/[2].png' url(Icons/a%20b.svg)""", encoding="utf-8")
        bo.copy_deck(self.deck, self.tmp / "copy", page)
        self.assertFalse((self.tmp / "copy/drafts").exists())
        for name in paths:
            self.assertTrue((self.tmp / "copy" / name).is_file(), name)

    def test_spaces_in_local_media(self):
        paths = ["My photos/My photo.png", "Encoded photos/photo.png", "cover photo.png"]
        for name in paths:
            p = self.deck / name
            p.parent.mkdir(exist_ok=True)
            p.write_bytes(PNG)
        page = self.deck / "index.html"
        page.write_text('<img src="My photos/My photo.png"><img src="Encoded%20photos/photo.png"><img src="cover%20photo.png">', encoding="utf-8")
        bo.copy_deck(self.deck, self.tmp / "copy", page)
        self.assertEqual([name for name in paths if not (self.tmp / "copy" / name).is_file()], [])

    def test_every_remote_file_is_stored_and_nothing_private_is_copied(self):
        out = self.tmp / "out"
        rc, log = self.run_tool("--html", self.deck / "index.html", "--out", out, "--no-check")
        self.assertEqual(rc, 0, log)
        s = (out / "index.html").read_text(encoding="utf-8")
        self.assertNotRegex(s, r"https://(?:fonts|img|cdn)")
        imports = json.loads(s.split('<script type="importmap">')[1].split("</script>")[0])["imports"]
        self.assertEqual(sorted(imports), ["three", "three/addons/loaders/L.js", "three/addons/utils/U.js"])
        self.assertTrue(all(v.startswith("data:text/javascript") for v in imports.values()))
        self.assertIn("three/addons/utils/U.js", bo.unquote(imports["three/addons/loaders/L.js"]))
        css = next((out / "offline/fonts").glob("*.css")).read_text(encoding="utf-8")
        self.assertIn("latin", css)
        self.assertNotIn("cyrillic", css)
        self.assertIn("document.currentScript", (out / "slides/look.js").read_text(encoding="utf-8"))
        self.assertEqual(sorted(p.name for p in out.iterdir()), ["images", "index.html", "offline", "slides"])
        self.assertIn("drafts", log)

    def test_a_folder_it_did_not_make_is_left_alone(self):
        out = self.tmp / "mine"
        out.mkdir()
        (out / "keep.txt").write_text("x", encoding="utf-8")
        with contextlib.redirect_stderr(io.StringIO()), self.assertRaises(SystemExit):
            self.run_tool("--html", self.deck / "index.html", "--out", out, "--no-check")
        self.assertTrue((out / "keep.txt").exists())
        with contextlib.redirect_stderr(io.StringIO()), self.assertRaises(SystemExit):
            self.run_tool("--html", self.deck / "index.html", "--out", self.deck, "--no-check")

    def test_a_download_that_fails_fails_the_run(self):
        del self.net["https://img.test/a.png"]
        rc, log = self.run_tool("--html", self.deck / "index.html", "--out", self.tmp / "out", "--no-check")
        self.assertEqual(rc, 1)
        self.assertIn("https://img.test/a.png", log)

    def test_a_font_google_labels_as_a_web_page_is_still_a_font(self):
        self.net["https://fonts.gstatic.com/latin.woff2"] = (b"wOF2....", "text/html")
        rc, log = self.run_tool("--html", self.deck / "index.html", "--out", self.tmp / "out", "--no-check")
        self.assertEqual(rc, 0, log)
        self.net["https://fonts.gstatic.com/latin.woff2"] = (b"<!doctype html>", "text/html")
        rc, log = self.run_tool("--html", self.deck / "index.html", "--out", self.tmp / "out2", "--no-check")
        self.assertEqual(rc, 1)
        self.assertIn("got a web page", log)

    def test_check_only_remembers_what_could_not_be_downloaded(self):
        del self.net["https://img.test/a.png"]
        self.run_tool("--html", self.deck / "index.html", "--out", self.tmp / "out", "--no-check")
        real = bo.check
        self.addCleanup(setattr, bo, "check", real)
        bo.check = lambda out: {"visible": 2, "media": 2, "frames": {}, "remote": {}, "bad": {}}
        rc, log = self.run_tool("--check-only", self.tmp / "out")
        self.assertEqual(rc, 1, log)
        self.assertIn("NOT READY", log)

    @unittest.skipUnless(has_chrome(), "needs Chrome")
    def test_the_walk_passes_a_good_copy_and_fails_a_broken_one(self):
        out = self.tmp / "my talk"
        rc, log = self.run_tool("--html", self.deck / "index.html", "--out", out)
        # The fixture's font is not a real font, so the only acceptable complaint is that one.
        self.assertIn("walked 2 slides", log)
        self.assertNotIn("a.png", log)
        self.assertNotIn("module", log)
        self.assertFalse((out / "offline-check.html").exists())
        (out / "images/b.png").unlink()
        rc, log = self.run_tool("--check-only", out)
        self.assertEqual(rc, 1)
        self.assertIn("images/b.png", log)
        # A raw copy of the deck, the way people do it by hand, does not pass.
        rc, log = self.run_tool("--check-only", self.deck)
        self.assertEqual(rc, 1)
        self.assertIn("module three", log)
        self.assertIn("https://img.test/a.png", log)

    @unittest.skipUnless(has_chrome(), "needs Chrome")
    def test_the_walk_covers_slides_only_another_cut_shows(self):
        out = self.tmp / "cuts"
        out.mkdir()
        (out / "index.html").write_text("""<!doctype html><html><head></head><body><script>
const allSlides=['','cut','mine'].map(k=>{const d=document.createElement('div');if(k){d.dataset.hidden='1';if(k==='cut')d.dataset.cut='1';d.innerHTML='<video preload="none" src="'+k+'.mp4"></video>';}document.body.append(d);return d;});
let current=0;const total=3;function goTo(i){current=i;}</script></body></html>""", encoding="utf-8")
        rc, log = self.run_tool("--check-only", out)
        self.assertEqual(rc, 1)
        self.assertIn("cut.mp4", log)
        self.assertNotIn("mine.mp4", log)


if __name__ == "__main__":
    unittest.main()
