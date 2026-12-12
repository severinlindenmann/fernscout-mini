"""Tests for film.py's story step (standard library only; rendering needs a browser and is not tested here): skills/run-tests.sh"""
import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

HERE = Path(__file__).resolve().parent
EXAMPLE = HERE.parents[1] / "example" / "content"
sys.path.insert(0, str(HERE))
import film  # noqa: E402


class Story(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.out = Path(self.tmp.name)

    def tearDown(self):
        self.tmp.cleanup()

    def test_public_days_only(self):
        # probereise-2025: Bern, Andermatt, Bellinzona (guest only), Lugano
        s = film.build_story(EXAMPLE, "probereise-2025", self.out)
        self.assertEqual([x["name"] for x in s["stops"]], ["Bern", "Andermatt", "Lugano"])
        self.assertEqual([leg["mode"] for leg in s["legs"]], ["train", "train"])
        self.assertEqual(film.check_story(s, self.out), [])

    def test_everything_adds_guest_days(self):
        s = film.build_story(EXAMPLE, "probereise-2025", self.out, everything=True)
        self.assertIn("Bellinzona", [x["name"] for x in s["stops"]])

    def test_photos_and_track(self):
        # beispielreise-2026 is public but its middle day is guest only: with everything, three stops and photos
        s = film.build_story(EXAMPLE, "beispielreise-2026", self.out, everything=True)
        self.assertEqual(len(s["stops"]), 3)
        self.assertTrue(all((self.out / x["photo"]).is_file() for x in s["stops"]))
        self.assertEqual(film.check_story(s, self.out), [])

    def test_gallery(self):
        # Seeberg has three photos: one on the card, two in the gallery; captions like "Bild 2" are left out
        s = film.build_story(EXAMPLE, "beispielreise-2026", self.out, everything=True, gallery=4)
        g = s["stops"][1]["gallery"]
        self.assertEqual(len(g), 2)
        self.assertTrue(all((self.out / x["src"]).is_file() and x["caption"] == "" for x in g))
        self.assertNotIn("gallery", film.build_story(EXAMPLE, "beispielreise-2026", self.out, everything=True)["stops"][1])

    def test_spread(self):
        self.assertEqual(film.spread(list(range(10)), 3), [0, 4, 9])  # whole stay, not the first hour
        self.assertEqual(film.spread([1, 2], 5), [1, 2])

    def test_too_few_places(self):
        with self.assertRaises(SystemExit):
            film.build_story(EXAMPLE, "beispielreise-2026", self.out)  # only one public place

    def test_long_hop_is_a_flight(self):
        s = film.build_story(EXAMPLE, "probereise-2025", self.out, plane_km=80)
        self.assertEqual([leg["mode"] for leg in s["legs"]], ["plane", "train"])  # Bern-Andermatt 94 km, then 75 km

    def test_check_story_names_problems(self):
        bad = film.check_story({"stops": [{"name": "A", "lat": 1, "lng": 2, "date": "2027-01-01"}, {"name": "B"}],
                                "legs": [{"mode": "rocket"}]}, self.out)
        self.assertEqual(len(bad), 3, bad)

    def test_example_film_story(self):
        story = json.loads((HERE / "example" / "story.json").read_text())
        self.assertEqual(film.check_story(story, HERE / "example"), [])
        self.assertEqual({leg["mode"] for leg in story["legs"]}, {"plane", "car", "moto", "train", "boat"})

    def test_audio_sources(self):
        files = json.loads(film.SOURCES.read_text())["files"]
        for name, src in files.items():
            self.assertTrue(src["url"].startswith("https://"), name)
            self.assertEqual(len(src["sha256"]), 64, name)
            self.assertTrue(src["credit"], name)

    def test_cli_story(self):
        r = subprocess.run([sys.executable, str(HERE / "film.py"), "story", str(EXAMPLE), "probereise-2025", str(self.out)],
                           capture_output=True, text=True)
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertIn("Andermatt", r.stdout)
        self.assertTrue((self.out / "story.json").is_file())


if __name__ == "__main__":
    unittest.main()
