#!/usr/bin/env python3
"""Make a folder that presents with no internet, and prove it.

Copying the deck folder is not enough: Google Fonts and Three.js come from the network, and a local copy of
Three.js does not help on file:// (a browser refuses to import a module from a file). This tool

  1. copies the deck without the authoring side (tools, docs, .git, credentials),
  2. stores every remote font, script, image and video next to it and points the copy there,
     with Three.js inside the import map as data: modules, which file:// accepts,
  3. opens the copy in headless Chrome with the network cut off and walks every slide, listing anything that
     failed to load and anything that still wants a connection (embedded websites, YouTube).

Exit status: 0 ready, 1 something failed the check, 2 bad arguments. An embedded website is reported, not failed:
no export can carry it, so decide whether to keep that slide.

    python3 tools/bundle_offline.py --out ~/Desktop/my-talk
    python3 tools/bundle_offline.py --out ~/Desktop/my-talk --zip
    python3 tools/bundle_offline.py --check-only ~/Desktop/my-talk     # again, on the venue's machine

The copy contains your speaker notes. It does not contain Settings or Move Mode changes that only live in your
browser's storage: the one-file export in Settings carries those. Stdlib only; the check needs Chrome (CHROME_BIN picks one).
"""
import argparse
import hashlib
import html
import http.server
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import threading
import urllib.request
from pathlib import Path
from urllib.parse import quote, unquote, urljoin, urlsplit

sys.path.insert(0, str(Path(__file__).resolve().parent))
from capture_slides import find_chrome  # noqa: E402

REPO = Path(__file__).resolve().parent.parent
MARK = "offline/bundle.json"
KEEP = {"slides", "media", "images", "lib", "LICENSE"}  # kept even when nothing names them
SKIP = {"tools", "node_modules", "__pycache__", "notes-config.json"}
MEDIA = r"png|jpe?g|gif|webp|avif|svg|ico|mp4|webm|mov|m4v|mp3|wav|ogg|m4a|glb|gltf|hdr|vtt|woff2?|css|js|json"
# Google serves woff2 only to a browser it recognizes.
UA = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36"

FONT_MAGIC = {b"wOF2": ".woff2", b"wOFF": ".woff", b"OTTO": ".otf", b"\0\1\0\0": ".ttf"}


def fetch(url, _cache={}):
    if url not in _cache:
        with urllib.request.urlopen(urllib.request.Request(url, headers={"User-Agent": UA}), timeout=60) as r:
            _cache[url] = (r.read(), r.headers.get_content_type())
    return _cache[url]


def human(n):
    return f"{n / 1048576:.1f} MB" if n >= 1048576 else f"{max(1, round(n / 1024))} KB"


# ── 1. Copy ────────────────────────────────────────────────────────────────
def copy_deck(src: Path, out: Path, page: Path):
    code = "\n".join(p.read_text(encoding="utf-8", errors="replace") for p in [page, *sorted((src / "slides").rglob("*.js"))])
    code = code.replace("%20", " ")
    left = []
    out.mkdir(parents=True, exist_ok=True)
    for p in sorted(src.iterdir()):
        name = p.name
        # A folder or file the deck never names is somebody's working material: leave it, and say so.
        path = r"\s*(?:\./)?" + re.escape(name)
        named = name in KEEP or re.search(r"""["'`(:|,]""" + path, code)
        if named and p.is_dir() and name not in KEEP:
            # Match the opening quote so a name like "Pat's [2].png" stays whole.
            quoted = r"""(["'`])""" + path + r"""/([^\r\n?#]+?)(?=\1|[?#])"""
            css = r"url\(" + path + r"/([^\r\n?#)]+)(?=[?#)])"
            files = (Path(m[2] or m[3]) for m in re.finditer(quoted + "|" + css, code))
            named = any(not f.anchor and ".." not in f.parts and f.suffix and f.suffix != ".md" and (p / f).is_file() for f in files)
        if p == page:
            continue
        if name.startswith(".") or name in SKIP or name.endswith(".md") or not named or p.resolve() == out.resolve():
            left.append(name)
        elif p.is_dir():
            shutil.copytree(p, out / name, ignore=shutil.ignore_patterns(".*", "*.md", *SKIP))
        else:
            shutil.copy2(p, out / name)
    shutil.copy2(page, out / "index.html")
    return left


# ── 2. Bring the network in ────────────────────────────────────────────────
class Localizer:
    def __init__(self, out: Path):
        self.out, self.failed, self.stored = out, {}, {}
        self.files = [p for p in sorted(out.rglob("*")) if p.suffix in (".html", ".js", ".css")]
        self.words = {ord(c) for p in self.files for c in p.read_text(encoding="utf-8", errors="replace")}

    def _save(self, url, body, ext, kind):
        stem = re.sub(r"[^\w-]+", "-", Path(unquote(urlsplit(url).path)).stem)[:40].strip("-") or kind
        p = self.out / "offline" / kind / f"{stem}-{hashlib.sha256(url.encode()).hexdigest()[:8]}{ext}"
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_bytes(body)
        self.stored[url] = p
        return p

    def store(self, url, kind="media", ext=None):
        if url in self.stored:
            return self.stored[url]
        if url in self.failed:
            return None
        try:
            body, ctype = fetch(url)
            ext = ext or Path(urlsplit(url).path).suffix.lower()
            if kind == "fonts" and body[:4] in FONT_MAGIC:
                ext = ext or FONT_MAGIC[body[:4]]  # Google labels some of its fonts text/html, so go by the bytes
            elif ctype == "text/html" and ext not in (".html", ".htm"):
                raise ValueError("got a web page instead of a file")
            return self._save(url, body, ext, kind)
        except Exception as e:  # noqa: BLE001 — any failure means the same thing here: it stays remote, and we say so
            self.failed[url] = str(e)
            return None

    def _uses(self, ranges):
        for part in ranges.split(","):
            m = re.match(r"\s*U\+([0-9A-Fa-f?]+)(?:-([0-9A-Fa-f]+))?", part)
            if not m:
                return True
            a, b = int(m[1].replace("?", "0"), 16), int(m[2] or m[1].replace("?", "f"), 16)
            if any(a <= w <= b for w in self.words):
                return True
        return False

    def fonts(self, url):
        """A Google Fonts stylesheet, minus the scripts (Cyrillic, Vietnamese, ...) this deck has no letters from."""
        if url in self.stored:
            return self.stored[url]
        try:
            css = fetch(url)[0].decode("utf-8")
        except Exception as e:  # noqa: BLE001
            self.failed[url] = str(e)
            return None

        def face(m):
            r = re.search(r"unicode-range:\s*([^;}]+)", m[0])
            return m[0] if not r or self._uses(r[1]) else ""

        css = re.sub(r"(?:/\*[^*]*\*/\s*)?@font-face\s*\{[^}]*\}", face, css)
        css = re.sub(r"url\(([^)]+)\)", lambda m: self._font_file(m[1].strip("\"' ")) or m[0], css)
        return self._save(url, css.encode("utf-8"), ".css", "fonts")

    def _font_file(self, url):
        p = self.store(url, "fonts")
        return f"url({p.name})" if p else None

    def importmap(self, raw, code):
        imports, out, seen = json.loads(raw).get("imports", {}), {}, set()

        def add(spec):
            if spec in seen:
                return
            seen.add(spec)
            key = spec if spec in imports else max((k for k in imports if k.endswith("/") and spec.startswith(k)), key=len, default=None)
            if key is None:
                return
            url = imports[key] + spec[len(key):]
            try:
                if re.match(r"https?:", url):
                    body = fetch(url)[0]
                else:
                    body = (self.out / url).resolve().read_bytes()
            except Exception as e:  # noqa: BLE001
                self.failed[url] = str(e)
                out[spec] = url
                return
            deps = []

            def dep(m):  # inside a data: module a relative import has nothing to resolve against, so name it through the map
                d = m[3]
                if d.startswith("."):
                    d = urljoin("https://x/" + spec, d)[len("https://x/"):]
                deps.append(d)
                return m[1] + m[2] + d + m[2]

            js = re.sub(r"""((?:import|export)\s*(?:[\w*${}\s,]*?\sfrom\s*)?|\bimport\s*\(\s*)(["'])([^"']+)\2""", dep, body.decode("utf-8"))
            out[spec] = "data:text/javascript;charset=utf-8," + quote(js, safe="~()*!.'")
            for d in deps:
                add(d)

        for k in imports:
            if not k.endswith("/"):
                add(k)
        for m in re.finditer(r"""(?:from|import)\s*\(?\s*["']([^"'./][^"']*)["']""", code):
            add(m[1])
        return json.dumps({"imports": out})

    def rewrite(self):
        code = "\n".join(p.read_text(encoding="utf-8", errors="replace") for p in self.files if "offline" not in p.relative_to(self.out).parts[:1])
        for p in self.files:
            raw = p.read_bytes()
            try:
                s = raw.decode("utf-8")
            except UnicodeDecodeError:
                continue
            # A path in a .js file resolves against the page that loads it; in .html and .css, against the file itself.
            here = self.out if p.suffix == ".js" else p.parent

            def rel(t):
                return quote(Path(os.path.relpath(t, here)).as_posix())

            def remote(m):
                url = html.unescape(m[0])
                if "fonts.googleapis.com/css" in url:
                    t = self.fonts(url)
                elif "api.qrserver.com" in url:
                    t = self.store(url, "media", ".png")
                else:
                    t = self.store(url)
                return rel(t) if t else m[0]

            t = s
            if p.suffix == ".html":
                t = re.sub(r'(<script type="importmap">)(\s*\{[^<]*\}\s*)(</script>)', lambda m: m[1] + self.importmap(m[2], code) + m[3], t)
                t = re.sub(r'<link\b[^>]*rel="preconnect"[^>]*>\s*', "", t)
            if p.suffix == ".js":  # slides/look.js loads fonts from inside frames at any depth: resolve from the script instead
                t = re.sub(r'(\.href\s*=\s*)"(https://fonts\.googleapis\.com/css[^"]+)"', lambda m: self._script_relative(m, p), t)
            t = re.sub(r"https://fonts\.googleapis\.com/css2?\?[^\"'`\s)<>]+", remote, t)
            t = re.sub(r"https://api\.qrserver\.com/[^\"'`\s)<>$]+(?=[\"'`\s)])", remote, t)
            t = re.sub(r"""(?<=["'`(])https?://[^"'`\s)<>$\\]+\.(?:%s)(?:\?[^"'`\s)<>$\\]*)?(?=["'`)])""" % MEDIA, remote, t, flags=re.I)
            if t != s:
                p.write_bytes(t.encode("utf-8"))

    def _script_relative(self, m, p):
        t = self.fonts(m[2])
        if not t:
            return m[0]
        return m[1] + f"((document.currentScript||{{}}).src||'').replace(/[^/]*$/,'')+{json.dumps(quote(Path(os.path.relpath(t, p.parent)).as_posix()))}"


def leftovers(out: Path):
    """Remote addresses the copy would still load. Links a visitor may click are fine; loads are not."""
    found = {}
    for p in sorted(out.rglob("*")):
        if p.suffix not in (".html", ".js", ".css") or p.name == "offline-check.html":
            continue
        s = p.read_text(encoding="utf-8", errors="replace")
        pats = (r"""IFRAME:(https?://[^"'`\s]+)""", r"""<(?:script|img|iframe|video|source|audio)\b[^>]*\ssrc=["'](https?://[^"'$]+)["']""",
                r"""<link\b[^>]*\shref=["'](https?://[^"'$]+)["'][^>]*>""", r"""url\(["']?(https?://[^"')$]+)""")
        for pat in pats:
            for m in re.finditer(pat, s):
                found.setdefault(m[1], p.relative_to(out).as_posix())
    return found


# ── 3. Prove it ────────────────────────────────────────────────────────────
HEAD = """<script>window.__off={bad:{},remote:{}};
addEventListener('error',function(e){var t=e.target,u=t&&t!==window&&(t.currentSrc||t.src||t.href);if(u)__off.bad[String(u)]=t.tagName.toLowerCase()+' did not load';else if(e.message)__off.bad['script error: '+e.message]='page error';},true);
addEventListener('unhandledrejection',function(e){__off.bad['rejection: '+(e.reason&&e.reason.message||e.reason)]='page error';});
try{new PerformanceObserver(function(l){l.getEntries().forEach(function(e){if(/^https?:/.test(e.name)&&!/^http:\\/\\/127\\.0\\.0\\.1/.test(e.name))__off.remote[e.name]='tried to load';});}).observe({type:'resource',buffered:true});}catch(e){}</script>"""
TAIL = """<script>addEventListener('load',async function(){
  var wait=function(ms){return new Promise(function(r){setTimeout(r,ms);});},out={slides:0,visible:0,media:0,frames:{}};
  try{
    var im=document.querySelector('script[type="importmap"]'),keys=im?Object.keys(JSON.parse(im.textContent).imports):[];
    for(const k of keys)if(!k.endsWith('/'))try{await import(k);}catch(e){__off.bad['module '+k]=e.message;}
    out.slides=total;
    for(let i=0;i<total;i++){const s=allSlides[i];if(s.dataset.hidden==='1'&&s.dataset.cut!=='1')continue;out.visible++;goTo(i);  // a slide only another cut shows has to work too

      const m=[...s.querySelectorAll('img,video')].filter(e=>e.currentSrc||e.getAttribute('src'));m.forEach(e=>{e.loading='eager';if(e.tagName==='VIDEO'){e.preload='auto';}});
      const ok=e=>e.tagName==='IMG'?e.complete:(e.readyState>=2||!!e.error);
      for(let n=0;n<40&&!m.every(ok);n++)await wait(100);
      m.forEach(e=>{out.media++;const u=decodeURI((e.currentSrc||e.src).slice(0,300));if(e.tagName==='IMG'?!e.naturalWidth:(e.error||e.readyState<2))__off.bad[u]='slide '+i+': '+e.tagName.toLowerCase()+' shows nothing';});
      s.querySelectorAll('iframe').forEach(f=>{const u=f.getAttribute('src')||'';if(/^(https?:)?\\/\\//.test(u))out.frames[u]=i;});
      await wait(150);}
    document.fonts.forEach(f=>{if(f.status==='error')__off.bad['font '+f.family+' '+f.weight]='did not load';});
    out.fonts=[...document.fonts].filter(f=>f.status==='loaded').length;
  }catch(e){__off.bad['walk: '+e.message]='stopped at slide '+(typeof current==='undefined'?'?':current);}
  out.bad=__off.bad;out.remote=__off.remote;
  fetch('http://127.0.0.1:@@PORT@@/',{method:'POST',mode:'no-cors',body:JSON.stringify(out)});
});</script>"""


def check(out: Path, timeout=600):
    """Walk every slide of the bundle from file:// in headless Chrome with DNS and every host but ours blocked."""
    done, box = threading.Event(), {}

    class H(http.server.BaseHTTPRequestHandler):
        def do_POST(self):
            box.update(json.loads(self.rfile.read(int(self.headers["Content-Length"]))))
            self.send_response(204)
            self.end_headers()
            done.set()

        def log_message(self, *a):
            pass

    srv = http.server.ThreadingHTTPServer(("127.0.0.1", 0), H)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    page = out / "offline-check.html"
    s = (out / "index.html").read_text(encoding="utf-8")
    s = re.sub(r"<head[^>]*>", lambda m: m[0] + HEAD, s, count=1)
    i = s.rfind("</body>")
    tail = TAIL.replace("@@PORT@@", str(srv.server_port))
    s = s[:i] + tail + s[i:] if i > 0 else s + tail
    profile, proc = tempfile.mkdtemp(prefix="sd-offline-"), None
    try:
        page.write_text(s, encoding="utf-8")
        proc = subprocess.Popen([find_chrome(), "--headless=new", "--hide-scrollbars", "--mute-audio", "--no-first-run", "--disable-extensions",
                                 "--disable-background-networking", "--no-proxy-server", "--enable-unsafe-swiftshader", "--window-size=1920,1080",
                                 "--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1", "--autoplay-policy=no-user-gesture-required",
                                 *(["--no-sandbox"] if hasattr(os, "geteuid") and os.geteuid() == 0 else []),
                                 f"--user-data-dir={profile}", page.resolve().as_uri() + "?beats=skip&loop"],
                                stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        if not done.wait(timeout):
            return {"error": f"the deck did not finish walking its slides in {timeout} s"}
        return box
    finally:
        if proc:
            proc.kill()
            proc.wait()
        srv.shutdown()
        srv.server_close()
        page.unlink(missing_ok=True)
        shutil.rmtree(profile, ignore_errors=True)


def report(out: Path, res, failed):
    base = out.resolve().as_uri() + "/"
    short = lambda u: unquote(u.replace(base, ""))  # noqa: E731
    if res.get("error"):
        print(f"CHECK FAILED: {res['error']}")
        return False
    needs = {**{u: "embedded page" for u in res["frames"]}, **{u: f"in {f}" for u, f in leftovers(out).items()}, **res["remote"]}
    bad = {k: v for k, v in res["bad"].items() if k not in needs}
    print(f"walked {res['visible']} slides with the network off: {res['media']} images and videos, {res.get('fonts', 0)} fonts in use")
    # An address we could not download is a failure; an embedded site is a fact about the slide.
    broken = {**{short(k): v for k, v in bad.items()}, **{u: "could not be downloaded: " + e for u, e in failed.items()}}
    for t, d in (("MISSING", broken), ("still needs a connection", {u: w for u, w in needs.items() if u not in failed})):
        if d:
            print(f"\n{t}:")
            for k, v in sorted(d.items()):
                print(f"  {k[:150]}  ({v})")
    print("\nREADY: " + str(out / "index.html") if not broken else "\nNOT READY")
    return not broken


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--html", type=Path, default=REPO / "index.html", help="the deck (default: this repo's index.html)")
    ap.add_argument("--out", type=Path, help="folder to create")
    ap.add_argument("--zip", action="store_true", help="also write <out>.zip")
    ap.add_argument("--no-check", action="store_true", help="skip the walk with the network off")
    ap.add_argument("--check-only", type=Path, metavar="FOLDER", help="check a folder made earlier")
    a = ap.parse_args()
    if a.check_only:
        d = a.check_only.expanduser()
        if not (d / "index.html").exists():
            ap.error(f"no index.html in {d}")
        try:  # what could not be downloaded when the folder was made is still missing
            failed = json.loads((d / MARK).read_text(encoding="utf-8")).get("failed", {})
        except (OSError, ValueError):
            failed = {}
        return 0 if report(d, check(d), failed) else 1
    if not a.out:
        ap.error("--out is required")
    page, out = a.html.expanduser().resolve(), a.out.expanduser()
    if not page.is_file():
        ap.error(f"no such deck: {page}")
    if page.parent == out.resolve() or out.resolve() in page.parents:
        ap.error("--out would overwrite the deck itself")
    if out.exists() and any(out.iterdir()):
        if not (out / MARK).exists():
            ap.error(f"{out} is not empty and was not made by this tool")
        shutil.rmtree(out)
    left = copy_deck(page.parent, out, page)
    loc = Localizer(out)
    loc.rewrite()
    (out / "offline").mkdir(exist_ok=True)
    (out / MARK).write_text(json.dumps({"tool": "bundle_offline.py", "stored": {u: p.relative_to(out).as_posix() for u, p in loc.stored.items()}, "failed": loc.failed}, indent=1), encoding="utf-8")
    size = sum(p.stat().st_size for p in out.rglob("*") if p.is_file())
    print(f"copied the deck to {out} ({human(size)}); stored {len(loc.stored)} remote files; left out: {', '.join(left) or 'nothing'}")
    ok = True
    if a.no_check:
        for u, e in loc.failed.items():
            print(f"  could not be downloaded: {u} ({e})")
        ok = not loc.failed
        print("not checked (--no-check)")
    else:
        ok = report(out, check(out), loc.failed)
    if a.zip:
        z = shutil.make_archive(str(out), "zip", root_dir=out.parent, base_dir=out.name)
        print(f"zipped: {z} ({human(Path(z).stat().st_size)})")
    return 0 if ok else 1


if __name__ == "__main__":
    # Windows pipes default to cp1252, which cannot print the symbols used here.
    import sys
    for stream in (sys.stdout, sys.stderr):
        stream.reconfigure(encoding="utf-8", errors="replace")
    raise SystemExit(main())
