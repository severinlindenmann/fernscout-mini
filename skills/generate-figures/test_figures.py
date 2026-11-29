"""Tests for figures.py, run on a copy of example/content: skills/run-tests.sh"""
import json
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

HERE = Path(__file__).resolve().parent
EXAMPLE = HERE.parents[1] / "example" / "content"
sys.path.insert(0, str(HERE))
import figures as F  # noqa: E402


def run(*args):
    return subprocess.run([sys.executable, str(HERE / "figures.py"), *args], capture_output=True, text=True)


class Pure(unittest.TestCase):
    # Expected values were produced by fernscout's own lib/figures/creator.ts (node, 29 Nov 2026).
    def test_derive_id_matches_fernscout(self):
        cases = [("Anna — Sommer 2026", [], "anna-sommer-2026"), ("Zoë Ångström", [], "zoe-angstrom"),
                 ("!!!", [], "figure"), ("anna", ["anna", "anna-2"], "anna-3"),
                 ("  Béla  Nagy ", [], "bela-nagy"), ("Ça va 3", ["ca-va-3"], "ca-va-3-2")]
        for name, existing, want in cases:
            self.assertEqual(F.derive_figure_id(name, existing), want, name)

    def test_preset_overrides_only_its_fields_and_is_not_kept(self):
        got = F.apply_preset({"hair": "red", "build": "broad"}, "european")
        self.assertEqual(got, {"hair": "blond", "build": "broad", "skin": "light", "hairStyle": "short",
                               "eyes": "blue", "shirt": "blue"})
        self.assertEqual(F.apply_preset({"hair": "red"}, "nope"), {"hair": "red"})
        doc = F.doc_from_spec({"name": "Anna", "preset": "european"}, None, [])
        self.assertNotIn("european", json.dumps(doc))

    def test_key_order_and_format(self):
        doc = {"accessories": ["glasses"], "shirt": "sky", "id": "a", "name": " A ", "skin": "light"}
        self.assertEqual(F.figure_to_json(doc),
                         '{\n  "id": "a",\n  "name": "A",\n  "skin": "light",\n  "shirt": "sky",\n'
                         '  "accessories": [\n    "glasses"\n  ]\n}\n')

    def test_problems(self):
        self.assertEqual(F.problems({"id": "a", "skin": "#abc", "pack": "none"}), [])
        self.assertTrue(F.problems({"id": "abc\n"}))  # fullmatch, like fernscout's regex
        bad = F.problems({"id": "A b", "hair": "purple", "hairStyle": "mohawk", "accessories": ["cape"], "x": 1})
        self.assertEqual(len(bad), 5, bad)


class OnExample(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp())
        shutil.copytree(EXAMPLE, self.tmp / "content")
        self.c = self.tmp / "content"
        shutil.rmtree(self.c / "figures", ignore_errors=True)

    def tearDown(self):
        shutil.rmtree(self.tmp)

    def test_build_trip_writes_figures_and_trip_answer(self):
        spec = self.tmp / "spec.json"
        spec.write_text(json.dumps([{"for": "Test", "name": "Test", "preset": "mediterranean", "outfit": "shorts",
                                     "accessories": ["cap", "camera"]}]))
        r = run("build-trip", "--content", str(self.c), "beispielreise-2026", "--spec", str(spec))
        self.assertEqual(r.returncode, 0, r.stderr)
        f = self.c / "figures" / "test-beispielreise.json"
        doc = json.loads(f.read_text())
        self.assertEqual(doc["name"], "Test — Beispielreise")
        self.assertEqual(doc["hairStyle"], "curly")
        trip = json.loads((self.c / "trips" / "beispielreise-2026" / "trip.json").read_text())
        self.assertEqual(trip["figures"], {"mode": "custom", "figures": ["test-beispielreise"]})
        self.assertEqual(run("check", "--content", str(self.c)).returncode, 0)
        # same spec again: unchanged, no error
        r = run("build-trip", "--content", str(self.c), "beispielreise-2026", "--spec", str(spec), "--replace")
        self.assertIn("unchanged", r.stdout)

    def test_refuses_overwrite_and_referenced_delete(self):
        self.assertEqual(run("new", "--content", str(self.c), "--name", "Anna", "--set", "hair=red").returncode, 0)
        # a second "Anna" gets anna-2 instead of overwriting
        r = run("new", "--content", str(self.c), "--name", "Anna")
        self.assertIn("anna-2", r.stdout)
        r = run("new", "--content", str(self.c), "--id", "anna", "--name", "Anna", "--set", "hair=blond")
        self.assertEqual(r.returncode, 2)
        run("trip", "--content", str(self.c), "beispielreise-2026", "--mode", "custom", "--figures", "anna")
        r = run("delete", "--content", str(self.c), "anna")
        self.assertEqual(r.returncode, 2)
        self.assertIn("beispielreise-2026", r.stderr)
        self.assertEqual(run("delete", "--content", str(self.c), "anna-2").returncode, 0)

    def test_dry_run_writes_nothing(self):
        r = run("new", "--content", str(self.c), "--name", "Anna", "--dry-run")
        self.assertEqual(r.returncode, 0)
        self.assertFalse((self.c / "figures").exists())

    def test_trip_json_keeps_its_indent(self):
        p = self.c / "trips" / "beispielreise-2026" / "trip.json"
        before = p.read_text()
        run("new", "--content", str(self.c), "--name", "Anna")
        run("trip", "--content", str(self.c), "beispielreise-2026", "--mode", "custom", "--figures", "anna")
        after = p.read_text()
        self.assertEqual(F.json_indent(before), F.json_indent(after))


if __name__ == "__main__":
    unittest.main()
