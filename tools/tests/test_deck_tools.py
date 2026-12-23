"""Offline behavior tests. Run python3 -m unittest discover -s tools/tests."""
import argparse
import contextlib
import io
import importlib.util
import json
import os
import re
import subprocess
import sys
import tempfile
import unittest
import zipfile
import xml.etree.ElementTree as ET
from html.parser import HTMLParser
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch
from urllib.parse import urljoin

TOOLS = Path(__file__).resolve().parents[1]
ROOT = TOOLS.parent
sys.path.insert(0, str(TOOLS))

import check_branding as brand
import deck_data
import diff_decks
import estimate_timing
import export_html
import export_md
import import_html
import import_kb_deck as kb
import import_md
import import_pptx
import merge_decks
import merge_sections
import slide


def symlink(link, target):
    """Windows refuses symlinks without Developer Mode or admin; say so instead of failing the test."""
    try:
        link.symlink_to(target)
    except OSError:
        if os.name != 'nt':
            raise
        return False
    return True


class Tags(HTMLParser):
    def __init__(self, source):
        super().__init__()
        self.tags = []
        self.feed(source)

    def handle_starttag(self, tag, attrs):
        self.tags.append((tag, dict(attrs)))


class DeckTools(unittest.TestCase):
    def setUp(self):
        work = tempfile.TemporaryDirectory()
        self.addCleanup(work.cleanup)
        self.root = Path(work.name).resolve()
        self.deck = self.root / "deck.html"

    def cli(self, tool, *args):
        return subprocess.run([sys.executable, TOOLS / (tool + ".py"), *args],
                              capture_output=True, text=True, timeout=10, encoding="utf-8")

    def test_literal_reader(self):
        literal = r"""  const SECTIONS = [ // ] ignored
          {year:'2026', /* [ */ lesson: {title: 'A\'s \uD83C\uDF08', tagline:`two
lines`}, cases:[{bullets:["x]}", "a\\b",],props:{count:2.5e2,ok:true,other:null}}]},];"""
        self.deck.write_text(literal, encoding="utf-8")
        ch, = deck_data.extract_sections(self.deck)
        self.assertEqual(ch['lesson'], {'title': "A's 🌈", 'tagline': 'two\nlines'})
        self.assertEqual(ch['cases'][0], {'bullets':['x]}','a\\b'], 'props':{'count':250,'ok':True,'other':None}})
        self.assertIsNone(deck_data.extract_const(self.deck, "AGENDA"))

    def test_invalid_decks_fail_without_evaluating_expressions(self):
        for value in ("[Math.max(1,2)]", "[{a:1}", "[{a:'missing}]", "[{a:`${1}`}]", "[null]",
                      "[{cases:'two'}]", "[{lesson:[]}]", "[{cases:[{title:2}]}]", "[{cases:[{bullets:'one'}]}]"):
            with self.subTest(value=value):
                self.deck.write_text("const SECTIONS = " + value, encoding="utf-8")
                run = self.cli("lint_deck", "--html", self.deck)
                self.assertNotEqual(run.returncode, 0)
                self.assertNotIn("Traceback", run.stderr)

    def test_outline_shapes_and_module_supplied_title(self):
        self.deck.write_text("const SECTIONS = [{cases:[{use:'topic/sample'}]}];", encoding="utf-8")
        result = self.cli("lint_deck","--html",self.deck,"--json")
        self.assertEqual(json.loads(result.stdout)['totals']['error'],0)
        for definition in ("AGENDA = [1]", "AGENDA = {why:[]}", "TAKEAWAYS = {points:'abc'}"):
            self.deck.write_text("const SECTIONS = [];\nconst "+definition+";", encoding="utf-8")
            result = self.cli("lint_deck","--html",self.deck)
            self.assertNotEqual(result.returncode,0)
            self.assertNotIn('Traceback',result.stderr)

    def test_template_and_module_assets(self):
        chapters = deck_data.extract_sections(ROOT / "index.html")
        for ch in chapters:
            for case in ch['cases']:
                img = case.get('img', '')
                if img and not img.startswith(('IFRAME:', 'MEDIA_CYCLER', 'http:', 'https:')):
                    self.assertTrue((ROOT / img).is_file(), img)
        for tag, attrs in Tags((ROOT / 'index.html').read_text(encoding="utf-8")).tags:
            ref = attrs.get('src') if tag == 'script' else attrs.get('href') if tag == 'link' else None
            if ref and not re.match(r'^([a-z]+:|//)', ref):
                self.assertTrue((ROOT / ref).is_file(), ref)
        run = self.cli("slide", "check", ROOT)
        self.assertEqual(run.returncode, 0, run.stdout + run.stderr)
        for frame in (ROOT / 'slides/core').glob('*/*.html'):
            for tag, attrs in Tags(frame.read_text(encoding="utf-8")).tags:
                if tag == 'script' and attrs.get('src'):
                    self.assertTrue((frame.parent / attrs['src']).is_file(), frame)

    def test_kb_frontmatter(self):
        self.assertEqual(kb.parse_frontmatter("---\r\nspeaker: O'Neil'\r\n---\r\n# First"),
                         ({"speaker": "O'Neil'"}, "# First"))
        self.assertEqual(kb.parse_frontmatter("---\n---"), ({}, ""))
        with self.assertRaisesRegex(ValueError, "unterminated"):
            kb.parse_frontmatter("---\nsection: Lost\n# Slide")

    def test_kb_import_bullets_notes_and_escaping(self):
        slides = self.root / 'slides'
        slides.mkdir()
        (slides/'one.md').write_text("---\nspeaker: Alex\n---\n# Intro\n\n## Speaker Notes\nOpening notes", encoding="utf-8")
        (slides/'two.md').write_text("# Case\n\n- One\n- Two\n\n## Speaker Notes\n</ScRiPt>", encoding="utf-8")
        title = r"Design `v1` ${cost} & C:\work"
        (self.root/'SECTIONS.json').write_text(json.dumps({'title': title, 'sections':[{'slides':['one','two']}]}), encoding="utf-8")
        run = self.cli('import_kb_deck', self.root, '--out', self.deck)
        self.assertEqual(run.returncode, 0, run.stderr)
        source = self.deck.read_text(encoding="utf-8")
        ch, = deck_data.extract_sections(self.deck)
        self.assertEqual(ch['lesson']['notes'], 'Opening notes')
        self.assertEqual(ch['lesson']['_speaker'], 'Alex')
        self.assertEqual(ch['cases'][0]['bullets'], ['One','Two'])
        self.assertEqual(ch['cases'][0]['subtitle'], '')
        self.assertEqual(ch['cases'][0]['notes'], '</ScRiPt>')
        self.assertNotIn('</ScRiPt>', source)
        self.assertIn('&#96;v1&#96; &#36;{cost}', source)
        shim = re.search(r'<script id="kb-speaker-shim">(.*?)</script>', source, re.S)[1]
        js = """const assert=require('node:assert/strict');
const SECTIONS=[{lesson:{_speaker:'One'},cases:[{_speaker:'Two'},{_speaker:'Three'}]}];
const slides=['lesson','case','case'].map(type=>({dataset:{type}}));
slides[1].dataset.caseIndex='1'; slides[2].dataset.caseIndex='0';
const document={readyState:'complete',querySelectorAll(selector){
  assert.equal(selector,'#deck .slide[data-section="0"]');return slides}};
const setTimeout=fn=>fn();""" + shim + """
assert.deepEqual(slides.map(s=>s.dataset.speaker),['One','Three','Two']);"""
        run = subprocess.run(['node','-e',js],capture_output=True,text=True, encoding="utf-8")
        self.assertEqual(run.returncode,0,run.stderr)
        with self.assertRaises(ValueError):
            kb.build_design_token_css({'font_body': 'invalid; value'})
        src = "const SECTIONS = [/* ] */ {cases: []}]; extra"
        start, end = kb.find_sections_array(src)
        self.assertEqual(src[start:end], src[:-6])

    def test_markdown_roundtrip_and_unterminated_metadata(self):
        ch = {'year':'2026','accent':'rose','lesson':{'title':'A\nB','short':'AB'},'cases':[
            {'title':'Tools\nand cases','bullets':['One\ncontinuation\n- same bullet', 'Two'], 'notes':'Speaker'}]}
        md = self.root/'outline.md'
        md.write_text('\n'.join(export_md.emit_chapter(ch)), encoding="utf-8")
        run = self.cli('import_md', md, '--out', self.deck)
        self.assertEqual(run.returncode, 0, run.stderr)
        imported = json.loads(self.deck.read_text(encoding="utf-8"))
        self.assertEqual(imported['cases'][0]['bullets'], ch['cases'][0]['bullets'])
        self.assertEqual(imported['lesson']['title'], 'A\nB')
        self.assertEqual(imported['cases'][0]['title'], 'Tools\nand cases')
        self.assertEqual(import_md.parse('## A\n- One\n  - Two')[0]['cases'][0]['bullets'],['One','Two'])
        md.write_text('# A\n## OK\n<!-- spatial-deck\nyear: bad\n## Missing', encoding="utf-8")
        self.assertEqual(self.cli('import_md', md, '--out', self.deck).returncode, 3)

    def test_shipped_deck_markdown_roundtrip(self):
        outline = self.root/'outline.md'
        self.assertEqual(self.cli('export_md','--out',outline).returncode,0)
        data = self.root/'data.json'
        self.assertEqual(self.cli('import_md',outline,'--out',data).returncode,0)
        run = self.cli('diff_decks',ROOT/'index.html',data,'--json')
        self.assertEqual(run.returncode,0,run.stderr)
        self.assertEqual(json.loads(run.stdout)['lines'],[])

    def test_static_html_keeps_breaks_and_escapes_text_and_attributes(self):
        ch = {'lesson':{'title':'A & B','tagline':'x<br><br>y <prose>'},'cases':[
            {'img':'a" b.jpg','alt':'" & <','bullets':['a < b\nsecond']}]}
        outline = export_html.render([ch], 'A < B')
        self.assertIn('x<br><br>y &lt;prose&gt;', outline)
        self.assertIn('a &lt; b<br>second', outline)
        img, = [attrs for name, attrs in Tags(outline).tags if name == 'img']
        self.assertEqual(img, {'src':'a" b.jpg','alt':'" & <','loading':'lazy'})
        val = "O'Neil\r\n</SCRIPT>"
        emitted = merge_sections.js_string(val)
        self.assertNotIn('<', emitted)
        self.assertEqual(json.loads(emitted), val)

    def test_exported_outline_links_resolve_from_output_directory(self):
        source, dest = self.root/'talk #2', self.root/'reports'
        source.mkdir(); dest.mkdir()
        deck = source/'index.html'
        deck.write_text("const SECTIONS = [{cases:[{img:'media/one.png'}]}];", encoding="utf-8")
        out = dest/'outline.html'
        run = self.cli('export_html','--html',deck,'--out',out)
        self.assertEqual(run.returncode,0,run.stderr)
        tags = dict(Tags(out.read_text(encoding="utf-8")).tags)
        base = urljoin(out.as_uri(),tags['base']['href'])
        self.assertEqual(urljoin(base,tags['img']['src']),(source/'media/one.png').as_uri())

    def test_local_asset_urls_and_import(self):
        source = self.root/'in'
        source.mkdir()
        out = self.root/'out'
        out.mkdir()
        (source/'A B.png').write_bytes(b'image fixture')
        (self.root/'other.png').write_bytes(b'outside')
        linked = ['link.png'] if symlink(source/'link.png', self.root/'other.png') else []
        with patch.object(import_html, 'REPO_ROOT', self.root):
            def copy(src):
                return import_html.copy_image(src, source/'talk.html', out, 1, 0)
            for url in ('../other.png', '%2e%2e/other.png', str(self.root/'other.png'), *linked,
                        'data:image/png;base64,@@@@', 'data:text/plain;base64,QQ=='):
                self.assertEqual(copy(url), '', url)
            self.assertEqual(list(out.iterdir()), [])
            self.assertEqual((self.root/copy('A%20B.png?v=2#pic')).read_bytes(), b'image fixture')
            self.assertEqual((self.root/copy('data:image/png;base64,QQ==')).read_bytes(), b'A')
            self.assertEqual(copy('https://example.invalid/a.png'), 'https://example.invalid/a.png')
            _, alt = import_html.first_image([('missing','Wrong'),('A%20B.png','Right')], source/'talk.html', out, 1)
            self.assertEqual(alt,'Right')

    def test_branding_paths_truncated_png_and_repo_name(self):
        with patch.object(brand,'ROOT',self.root):
            for url in ('../pic', 'https://x.github.io/a/%2e%2e/secret', '//foreign.test/pic', 'file://x.github.io/a/pic', 'http://[bad'):
                self.assertIsNone(brand.local_path(url, 'x', 'a'), url)
            self.assertEqual(brand.local_path('https://x.github.io/a/pic%201?v=2','x','a'), self.root/'pic 1')
        self.deck.write_bytes(b'\x89PNG\r\n\x1a\n')
        self.assertIsNone(brand.image_size(self.deck))
        with patch.object(brand.subprocess,'run',return_value=SimpleNamespace(stdout='git@github.com:Owner/talk.v2.git\n')):
            self.assertEqual(brand.origin_slug(), ('owner','talk.v2'))
        self.deck.write_text('<head></head>', encoding="utf-8")
        with patch.object(brand,'origin_slug',return_value=('fork','spatial-deck')), patch.object(brand,'template_hashes',return_value=set()):
            self.assertTrue(brand.check(self.deck))

    def test_merge_diff_inputs_and_duplicate_pairing(self):
        ch = {'year':'2026','cases':[{'title':'Same','bullets':['one']},{'title':'Same','bullets':['two']}]}
        doc = self.root/'ch.json'
        merged = merge_decks.merge([(doc,[ch]),(doc,[ch])],drop_duplicates=True,prefix_year=False)
        doc.write_text(json.dumps(merged), encoding="utf-8")
        self.assertEqual(diff_decks.load(doc), [ch,{'year':'2026','cases':[]}])
        self.assertGreater(len(merged['conflicts']),0)
        self.assertEqual(diff_decks.diff_chapter(ch, ch), [])
        doc.write_text('[{"cases": false}]', encoding="utf-8")
        for tool, args in [('merge_decks',[doc]),('diff_decks',[doc,doc])]:
            result = self.cli(tool,*args)
            self.assertEqual(result.returncode, 2)
            self.assertNotIn('Traceback', result.stderr)
        self.assertEqual(self.cli('merge_decks',doc,'--threshold','nan').returncode,2)

    def test_numeric_year_from_authoring_schema(self):
        self.deck.write_text("const SECTIONS = [{year:2024, cases:[{title:'One'}]}];", encoding="utf-8")
        for tool in ('lint_deck','export_html','export_md','estimate_timing'):
            result = self.cli(tool,'--html',self.deck)
            self.assertEqual(result.returncode,0,result.stderr)
        result = self.cli('merge_decks',self.deck)
        self.assertEqual(json.loads(result.stdout)['sections'][0]['year'],2024)

    def test_timing_and_missing_pptx_notes(self):
        self.assertEqual(estimate_timing.classify_notes('A long opening sentence of prose.\n- first\nMore prose here.')[0], 'prose')
        self.assertEqual(estimate_timing.classify_notes('- first\nsecond')[0], 'bullets')
        page = SimpleNamespace(shapes=[],has_notes_slide=True,notes_slide=SimpleNamespace(notes_text_frame=None))
        self.assertEqual(import_pptx.slide_payload(page), ('', [], ''))

    @unittest.skipUnless(importlib.util.find_spec("pptx"), "optional python-pptx")
    def test_real_pptx_media_xml_notes_and_malformed_input(self):
        import export_pptx
        from pptx import Presentation
        # The production export resolves an asset next to --html, independent of tools/.
        (self.root/'image.png').write_bytes((ROOT/'social.png').read_bytes())
        ch = {'year':2024,'lesson':{'title':'A & B','notes':'lesson note'},
              'cases':[{'title':'x < y','img':'image.png','bullets':['a & b'],'notes':'speaker & note'}]}
        self.deck.write_text('const SECTIONS = '+json.dumps([ch])+';', encoding="utf-8")
        out = self.root/'slides.pptx'
        run = self.cli('export_pptx','--html',self.deck,'--out',out,'--no-report')
        self.assertEqual(run.returncode,0,run.stderr)
        with zipfile.ZipFile(out) as archive:
            self.assertTrue(any(f.startswith('ppt/media/') for f in archive.namelist()))
            for name in archive.namelist():
                if name.endswith('.xml'):
                    ET.fromstring(archive.read(name))
        prs = Presentation(out)
        self.assertEqual(len(prs.slides),2)
        self.assertEqual(prs.slides[1].notes_slide.notes_text_frame.text,'speaker & note')
        self.assertEqual(import_pptx.slide_payload(prs.slides[1])[2], 'speaker & note')
        self.assertIsNone(export_pptx._is_local_image(str(ROOT/'social.png'), self.root))
        out.write_bytes(b'not a presentation')
        run = self.cli('import_pptx',out,'--no-llm','--out', self.root/'bad.json')
        self.assertEqual(run.returncode,2,run.stderr)
        self.assertNotIn('Traceback',run.stderr)
        self.assertFalse((self.root/'bad.json').exists())
        types = ['settings','cover','agenda','lesson','case','bonus','map','takeaways','close']
        manifest = {'slides':[{'i':i,'type':ty,'title':{'case':'x < y','lesson':'A & B'}.get(ty,ty)}
                              for i,ty in enumerate(types)]}
        notes = export_pptx.build_notes_map([ch],manifest)
        self.assertEqual([notes[3],notes[4]],['lesson note','speaker & note'])


class SlideModules(unittest.TestCase):
    def setUp(self):
        work = tempfile.TemporaryDirectory()
        self.addCleanup(work.cleanup)
        self.root = Path(work.name)
        self.src, self.dst = self.root/'source', self.root/'destination'
        self.src.mkdir()
        self.dst.mkdir()
        (self.dst/'index.html').write_text(f'SD.defineSlide\n{slide.A}\n{slide.B}', encoding="utf-8")
        self.mod = self.src/'slides/topic/sample'
        self.mod.mkdir(parents=True)
        self.args = argparse.Namespace(id='topic/sample', deck=str(self.src), into=str(self.dst), force=False, dirty=False)

    def define(self, fields=''):
        (self.mod/'slide.js').write_text("SD.defineSlide({id:'topic/sample',steps:0,"+fields+"});", encoding="utf-8")

    def pull(self):
        with contextlib.redirect_stdout(io.StringIO()):
            return slide.cmd_pull(self.args)

    def test_safe_pull_repair_and_fail_before_force(self):
        self.define("shared:['kit/tool.js']")
        kit = self.src/'slides/kit/tool.js'
        kit.parent.mkdir()
        kit.write_text('fixture', encoding="utf-8")
        self.assertEqual(self.pull(),0)
        dst_kit = self.dst/'slides/kit/tool.js'
        dst_kit.unlink()
        self.assertEqual(self.pull(),0)
        self.assertEqual(dst_kit.read_text(encoding="utf-8"),'fixture')
        original = (self.dst/'slides/topic/sample/slide.js').read_bytes()
        self.args.force = True
        for fields in ("assets:['missing']", "frame:'missing.html'", "shared:['kit/missing']",
                       "assets:['../outside']", "shared:['/outside']", "shared:['%2e%2e/file']"):
            self.define(fields)
            with self.subTest(fields=fields), self.assertRaises(ValueError):
                self.pull()
            self.assertEqual((self.dst/'slides/topic/sample/slide.js').read_bytes(), original)
        self.define()
        if not symlink(self.mod/'linked', self.dst/'index.html'):
            self.skipTest('symlinks need a privilege this Windows account lacks; everything before this passed')
        with self.assertRaisesRegex(ValueError,'symlink'):
            self.pull()

    def test_copy_failure_rolls_back_existing_module_and_registration(self):
        self.define()
        self.pull()
        original = (self.dst/'slides/topic/sample/slide.js').read_bytes()
        registry = (self.dst/'index.html').read_bytes()
        self.define("shared:['kit/new.js']")
        support = self.src/'slides/kit/new.js'
        support.parent.mkdir(); support.write_text('fixture', encoding="utf-8")
        self.args.force = True
        rename = Path.rename
        def fail_on_support(path, target):
            if path.name == 'support-0':
                raise OSError("fixture disk error")
            return rename(path,target)
        with patch.object(Path,'rename',fail_on_support), self.assertRaisesRegex(OSError,'fixture disk error'):
            self.pull()
        self.assertEqual((self.dst/'slides/topic/sample/slide.js').read_bytes(),original)
        self.assertEqual((self.dst/'index.html').read_bytes(),registry)
        self.assertFalse((self.dst/'slides/kit/new.js').exists())

    def test_registry_markers_must_be_ordered_before_install(self):
        self.define()
        index = self.dst/'index.html'
        index.write_text(f'SD.defineSlide {slide.B} {slide.A}', encoding="utf-8")
        with self.assertRaisesRegex(ValueError,'ordered'):
            self.pull()
        self.assertFalse((self.dst/'slides/topic/sample').exists())

    def test_remote_manifest_validation_without_network(self):
        self.assertEqual(slide.url_base('https://deck.example/#2'),'https://deck.example/')
        self.assertEqual(slide.url_base('https://deck.example'),'https://deck.example/')
        self.assertEqual(slide.url_base('https://deck.example/a.b/index.html?edit'),'https://deck.example/a.b/')
        self.args.deck = 'https://deck.example'
        with patch.object(slide,'fetch',return_value=b"SD.defineSlide({id:'topic/sample',assets:['../note']})") as fetch:
            with self.assertRaises(ValueError):
                self.pull()
            self.assertEqual(fetch.call_count,1)
        listing = f'{slide.A}<script src="../example/slide.js"></script>{slide.B}'.encode()
        with patch.object(slide,'fetch',return_value=listing) as fetch:
            with self.assertRaises(ValueError):
                slide.cmd_list(argparse.Namespace(deck=self.args.deck,json=True))
            self.assertEqual(fetch.call_count,1)

    def test_metadata_reports_duplicate_definitions_and_isolates_logging(self):
        module = self.mod/'slide.js'
        module.write_text("console.log('author note'); SD.defineSlide({id:'topic/sample', props:{n:2},steps(p){return p.n}})", encoding="utf-8")
        self.assertEqual(slide.node_meta([module])[0]['steps'],2)
        module.write_text(module.read_text(encoding="utf-8")+"; SD.defineSlide({id:'topic/other'});", encoding="utf-8")
        self.assertIn('error',slide.node_meta([module])[0])

    def test_invalid_importmap_does_not_satisfy_dependencies(self):
        for data in ([], {'imports':[]}, {'imports':{'three':None}}):
            markup = '<script type="importmap">'+json.dumps(data)+'</script>'
            self.assertFalse(slide.mapped('three',slide.importmap_of(markup)))

    def test_module_list_failure_both_output_formats(self):
        (self.mod/'slide.js').write_text('// missing definition', encoding="utf-8")
        for as_json in (True,False):
            with contextlib.redirect_stdout(io.StringIO()):
                self.assertEqual(slide.cmd_list(argparse.Namespace(deck=str(self.src), json=as_json)),1)
        self.assertEqual(slide.uses_in('{"use":"topic/sample"}'), {'topic/sample':1})
