"""Tests for new_day.py on a copy of example/content."""
import json
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

HERE = Path(__file__).resolve().parent
EXAMPLE = HERE.parents[1] / "example" / "content"
sys.path.insert(0, str(HERE.parent / "lib"))
import mini_content as mc  # noqa: E402

TRIP = "beispielreise-2026"


def run(*args):
    return subprocess.run([sys.executable, str(HERE / "new_day.py"), *args], capture_output=True, text=True)


class NewDay(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp())
        self.c = self.tmp / "content"
        shutil.copytree(EXAMPLE, self.c)
        self.photo = self.tmp / "IMG_0101.jpg"
        shutil.copy(self.c / "trips" / TRIP / "media" / "tag-2-am-see" / "p0.jpg", self.photo)
        mc.add_exif_gps(self.photo, 46.9712, 7.4855)
        self.words = self.tmp / "day.json"
        self.words.write_text(json.dumps({
            "title": "Rückfahrt über Ærøskøbing", "content": "Text.", "transportMode": "walk",
            "translations": {"en": {"title": "Return", "content": "Text."}},
            "captions": {"IMG_0101.jpg": "Altstadt"}}))

    def tearDown(self):
        shutil.rmtree(self.tmp)

    def create(self, *extra):
        return run("create", "--content", str(self.c), "--trip", TRIP, "--date", "2026-10-26",
                   "--photos", str(self.photo), "--from", str(self.words), *extra)

    def test_create_writes_a_draft_with_facts_and_a_clean_photo(self):
        r = self.create()
        self.assertEqual(r.returncode, 0, r.stderr)
        p = self.c / "trips" / TRIP / "entries" / "2026-10-26-rueckfahrt-ueber-aeroskobing.json"
        e = json.loads(p.read_text())
        self.assertEqual(e["status"], "draft")
        self.assertEqual(e["coordinates"], {"lat": 46.971, "lng": 7.486})  # ~100 m, not the doorstep
        self.assertEqual(e["timezone"], "Europe/Zurich")
        self.assertEqual(e["weather"]["source"], "mini-weather-log")
        self.assertEqual(e["media"][0]["caption"], "Altstadt")
        self.assertIn("tags", e["declined"])
        self.assertNotIn("weather", e["declined"])
        copied = self.c / "trips" / TRIP / "media" / p.stem / e["media"][0]["src"].rsplit("/", 1)[1]
        self.assertTrue(copied.is_file())
        self.assertIsNone(mc.exif_gps(copied))
        self.assertIsNotNone(mc.exif_gps(self.photo))  # the original is untouched
        self.assertEqual(list(e)[:2], ["title", "date"])
        self.assertEqual(run("check", "--content", str(self.c), "--trip", TRIP, "--entry", p.stem).returncode, 0)

    def test_publish_only_on_request_and_no_silent_overwrite(self):
        self.assertEqual(self.create("--publish").returncode, 0)
        self.assertEqual(self.create().returncode, 2)
        p = next((self.c / "trips" / TRIP / "entries").glob("2026-10-26-*.json"))
        self.assertEqual(json.loads(p.read_text())["status"], "published")

    def test_check_catches_bad_words(self):
        self.words.write_text(json.dumps({"title": "X", "content": "", "transportMode": "rocket",
                                          "costs": [{"amount": "lots", "category": "fun"}]}))
        self.create("--weather", "none")
        r = run("check", "--content", str(self.c), "--trip", TRIP, "--entry", "2026-10-26-x")
        self.assertEqual(r.returncode, 1)
        for bit in ("transportMode must be", "amount", "cost category", "no en translation"):
            self.assertIn(bit, r.stdout)

    def test_gps_log_point_is_only_a_hint(self):
        r = run("facts", "--content", str(self.c), "--trip", TRIP, "--date", "2026-10-26")
        f = json.loads(r.stdout)
        self.assertNotIn("coordinates", f)
        self.assertIn("gpsLastPoint", f)
        self.assertEqual(f["timezoneFrom"], "day 2026-11-01-tag-1-ankunft")

    def test_slugify_matches_fernscout(self):
        # expected values from fernscout lib/slug.ts
        for text, want in [("Bei Annas Eltern", "bei-annas-eltern"), ("Hội An", "hoi-an"), ("Ðà Lạt", "da-lat"),
                           ("Rückfahrt", "rueckfahrt"), ("!!!", "entry")]:
            self.assertEqual(mc.slugify(text), want)

    def test_example_days_pass_check(self):
        self.assertEqual(run("check", "--content", str(self.c), "--trip", TRIP).returncode, 0)


if __name__ == "__main__":
    unittest.main()
