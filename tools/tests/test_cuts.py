"""CUTS / `only` / `secs` in the authoring tools.  python3 -m unittest discover -s tools/tests -p 'test_cuts.py'"""
import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

TOOLS = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(TOOLS))
import lint_deck  # noqa: E402

DECK = """<script>
const SECTIONS = [
  { year:'1', lesson:{title:'One', secs:40}, cases:[{title:'A', notes:'x', secs:90}, {title:'B', only:['40'], secs:300}] },
  { year:'2', only:'40', lesson:{title:'Two', secs:60}, cases:[{title:'C', secs:60}] },
];
const CUTS = [{ id:'40', minutes:40 }, { id:20, minutes:20 }];
</script>"""


class Cuts(unittest.TestCase):
    def time(self, *args):
        with tempfile.TemporaryDirectory() as d:
            p = Path(d, "index.html")
            p.write_text(DECK, encoding="utf-8")
            return subprocess.run([sys.executable, TOOLS / "estimate_timing.py", "--html", p, "--json", *args], capture_output=True, text=True, timeout=20, encoding="utf-8")

    def test_a_cut_is_timed_without_the_slides_it_drops(self):
        self.assertEqual(json.loads(self.time().stdout)["total_seconds"], 40 + 90 + 300 + 60 + 60)
        short = json.loads(self.time("--cut", "20").stdout)
        self.assertEqual((short["total_seconds"], short["target_minutes"]), (130, 20))
        bad = self.time("--cut", "15")
        self.assertEqual(bad.returncode, 2)
        self.assertIn("40, 20", bad.stderr)

    def test_lint_catches_a_cut_that_does_not_exist(self):
        found = lint_deck.check_cuts([{"only": "4O", "cases": [{"only": [40]}, {}]}], [{"id": "40"}])
        self.assertEqual([(f["sev"], f["where"]) for f in found], [("error", "chapter[0]")])
        self.assertEqual(lint_deck.check_cuts([{"cases": []}], None), [])
        self.assertEqual(lint_deck.check_cuts([{"only": "x"}], None)[0]["sev"], "warn")


if __name__ == "__main__":
    unittest.main()
