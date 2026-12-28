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
import geo  # noqa: E402
import studio  # noqa: E402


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

    def test_time_order_and_gps_legs(self):
        # a made-up day: hotel 09:00 (written then), drive to the beach, photos 13:00, drive back, dinner at the
        # hotel 20:00; the GPS log has the drives. The film: hotel, drive, beach, drive, hotel (not hotel, beach).
        c = self.out / "content"
        trip = c / "trips" / "t"
        (trip / "entries").mkdir(parents=True)
        (c / "gps").mkdir()
        (c / "config.json").write_text('{"visibility": "public"}')
        (trip / "trip.json").write_text('{"title": "T", "visibility": "public"}')
        hotel, beach = (37.12, -8.54), (37.10, -8.67)
        for slug, time, (lat, lng), place in [("1-hotel", "09:00", hotel, "Hotel"), ("2-beach", "13:00", beach, "Beach"),
                                               ("3-dinner", "20:00", hotel, "Hotel")]:
            (trip / "entries" / f"2026-06-27-{slug}.json").write_text(json.dumps(
                {"title": slug, "date": "2026-06-27", "time": time, "timezone": "Europe/Lisbon", "location": place,
                 "coordinates": {"lat": lat, "lng": lng}, "transportMode": "car"}))
        t9 = 1782547200  # 2026-06-27 09:00 Lisbon (08:00 UTC)
        pts = [[t9 + 60 * k, hotel[0], hotel[1]] for k in range(0, 120, 10)]  # at the hotel until 11:00
        pts += [[t9 + 7200 + 60 * k, hotel[0] - .002 * k, hotel[1] - .013 * k] for k in range(1, 11)]  # drive out
        pts += [[t9 + 7200 + 60 * k, beach[0], beach[1]] for k in range(11, 300, 15)]  # the beach
        pts += [[t9 + 25200 + 60 * k, beach[0] + .002 * k, beach[1] + .013 * k] for k in range(1, 11)]  # drive back
        (c / "gps" / "2026-06.jsonl").write_text("".join(json.dumps(p) + "\n" for p in pts))
        s = film.build_story(c, "t", self.out / "film")
        self.assertEqual([x["name"] for x in s["stops"]], ["Hotel", "Beach", "Hotel"])
        self.assertTrue(all(leg["coords"] and len(leg["coords"]) >= 10 for leg in s["legs"]), s["legs"])
        out_leg = s["legs"][0]["coords"]
        self.assertLess(film.km(out_leg[1], [hotel[1], hotel[0]]), 1.5)  # starts where the drive left the hotel
        self.assertEqual(film.check_story(s, self.out / "film"), [])

    def test_studio_proposal_and_compose(self):
        s = film.build_story(EXAMPLE, "beispielreise-2026", self.out, everything=True, gallery=1, pool=True)
        state = studio.proposal(s, gallery=1)
        mid = state["story"]["stops"][1]
        self.assertEqual(len(mid["pool"]), 3)
        self.assertTrue(mid["card"] and len(mid["gallery"]) == 1 and mid["card"] not in mid["gallery"])
        mid["pool"][0]["focus"] = [.2, .3]  # set in the focus editor
        mid["card"] = mid["pool"][0]["src"]
        story = studio.compose(state)
        self.assertEqual(story["stops"][1]["photoFocus"], [.2, .3])
        self.assertNotIn("pool", story["stops"][1])
        self.assertEqual(film.check_story(story, self.out), [])
        mid["include"] = False  # left out: one leg from the first to the last stop
        story = studio.compose(state)
        self.assertEqual(len(story["stops"]), 2)
        self.assertEqual(len(story["legs"]), 1)

    def test_jpeg_ratio(self):
        img = next((EXAMPLE / "trips" / "beispielreise-2026" / "media").rglob("*.jpg"))
        self.assertGreater(film.jpeg_ratio(img), 0)

    def test_url_path_decodes_accents(self):
        # the world trip film showed empty cards for Hội An, Huế, Kumano Kodō ...: the asked-for name was not decoded
        self.assertEqual(film.url_path("photos/h%E1%BB%99i_an.jpg?v=1"), "photos/hội_an.jpg")
        self.assertEqual(film.url_path("photos/kumano_kod%C5%8D.jpg"), "photos/kumano_kodō.jpg")
        self.assertEqual(film.url_path("player.html?style=toon&zoom=9"), "player.html")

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



class Surface(unittest.TestCase):
    """Where a vehicle must change (PER-278: a car on the Bodensee, a train across the sea to Hanoi)."""

    @staticmethod
    def samples(pattern, step=.5):
        # one character per sample: '.' land, '~' water; step km apart
        n = len(pattern) - 1
        return [(i / n, i * step, c == "~") for i, c in enumerate(pattern)]

    def test_ferry_on_a_road_trip_is_a_boat(self):
        s = self.samples("....." + "~" * 20 + ".....")
        sur = geo.surface_of(s, "car", lambda i0, i1, w: 5)
        self.assertEqual(len(sur), 1)
        self.assertEqual(sur[0][2], "boat")
        self.assertAlmostEqual(sur[0][0], 5 / 29, places=2)

    def test_bridge_and_coast_road_stay_a_car(self):
        s = self.samples("....." + "~" * 20 + ".....")
        self.assertEqual(geo.surface_of(s, "car", lambda i0, i1, w: .3), [])  # never far from the shore
        self.assertEqual(geo.surface_of(self.samples("..........~~..........") , "car", lambda *a: 5), [])  # 1 km

    def test_gps_needs_more_and_joins_crossings(self):
        s = self.samples("." * 10 + "~" * 12 + ".." + "~" * 6 + "." * 10)
        self.assertEqual(geo.surface_of(s, "car", lambda i0, i1, w: 1.2, gps=True), [])
        sur = geo.surface_of(s, "car", lambda i0, i1, w: 2 if i1 - i0 > 8 else .5, gps=True)
        self.assertEqual(len(sur), 1)  # the small island between does not make the boat a car for a moment
        self.assertAlmostEqual(sur[0][1], 29 / 39, places=2)

    def test_land_on_a_boat_trip_is_a_car(self):
        sur = geo.surface_of(self.samples("." * 12 + "~" * 20), "boat", lambda *a: 3)
        self.assertEqual([x[2] for x in sur], ["car"])

    def test_fractions_join_parts(self):
        coords, sur = film.fractions([([[0, 0], [0, 1]], "car"), ([[0, 1], [0, 3]], None), ([[0, 3], [0, 4]], "car")])
        self.assertEqual(coords, [[0, 0], [0, 1], [0, 3], [0, 4]])
        self.assertEqual([x[2] for x in sur], ["car", "car"])
        self.assertAlmostEqual(sur[0][1], .25, places=2)
        self.assertAlmostEqual(sur[1][0], .75, places=2)

    def test_curve_matches_the_player(self):
        c = film.curve([0, 0], [10, 0])
        self.assertEqual((c[0], c[-1]), ([0, 0], [10, 0]))
        self.assertAlmostEqual(c[24][1], .6, places=6)  # the bend goes to the left of the way, as in player.html

    def test_ski_is_a_vehicle(self):
        self.assertEqual(film.MODES["ski"], "ski")
        story = {"stops": [{"name": "A", "lat": 46.8, "lng": 9.8, "date": "2026-01-30"},
                           {"name": "B", "lat": 46.81, "lng": 9.82, "date": "2026-01-31"}], "legs": [{"mode": "ski"}]}
        self.assertEqual(film.check_story(story, Path(".")), [])
        self.assertIn("ski", (HERE / "player" / "icons.js").read_text())

    def test_music_by_region(self):
        # each country gets its region's piece; the change sits in the middle of the leg into the new region
        self.assertEqual(film.music_region({"cc": "VN"}), "vietnam")
        self.assertEqual(film.music_region({"cc": "US", "lng": -157.8}), "hawaii")
        self.assertEqual(film.music_region({"cc": "US", "lng": -118.2}), "usa")
        self.assertEqual(film.music_region({"cc": "VN", "music": "china"}), "china")
        self.assertIsNone(film.music_region({"cc": "XX"}))
        story = {"stops": [{"cc": "TH"}, {"cc": "TH"}, {"cc": "VN"}]}
        cues = {"duration": 30, "events": [{"kind": "intro", "t0": 0, "dur": 4}, {"kind": "stop", "t0": 4, "dur": 2},
                {"kind": "leg", "t0": 6, "dur": 4}, {"kind": "stop", "t0": 10, "dur": 2}, {"kind": "leg", "t0": 12, "dur": 6},
                {"kind": "stop", "t0": 18, "dur": 4}, {"kind": "outro", "t0": 22, "dur": 8}]}
        with tempfile.TemporaryDirectory() as d:
            for r in ("thailand", "vietnam"):
                (Path(d) / f"music-{r}.mp3").write_bytes(b"x")
            plan = film.music_plan(cues, story, Path(d))
            self.assertEqual([(a, b, Path(f).name) for a, b, f in plan],
                             [(0., 15., "music-thailand.mp3"), (15., 30.5, "music-vietnam.mp3")])
            (Path(d) / "music-vietnam.mp3").unlink()  # a missing piece: the main music
            self.assertEqual(film.music_plan(cues, story, Path(d))[-1][2], None)
        regions = json.loads(film.REGIONS.read_text())["regions"]
        ccs = [c for v in regions.values() for c in v["cc"]]
        self.assertEqual(len(ccs), len(set(ccs)), "a country is in two regions")

    def test_music_loops_without_a_gap(self):
        try:
            import numpy as np
        except ImportError:
            self.skipTest("numpy is only there in the film's uv environment")
        SR = 1000
        clip = np.concatenate([np.zeros((1500, 2)), np.full((4000, 2), .5), np.zeros((2000, 2))]).astype(np.float32)
        x = film.trim_quiet(clip, SR)
        self.assertLess(abs(len(x) - 4000), 60)  # the quiet lead-in and tail are gone
        y = film.loop(x, 20000, SR)
        self.assertEqual(len(y), 20000)
        self.assertGreater(np.abs(y[100:-100]).min(), .2)  # never silent where one repeat meets the next

    def test_bus_and_taxi_are_vehicles(self):
        # no hire car everywhere: a bus or a taxi shows as itself, drives on the road and has a label and an icon
        self.assertEqual((film.MODES["bus"], film.MODES["taxi"], film.MODES["grab"], film.MODES["van"]), ("bus", "taxi", "taxi", "car"))
        for m in ("bus", "taxi"):
            self.assertIn(m, film.ROAD)
            story = {"stops": [{"name": "A", "lat": 21.03, "lng": 105.85, "date": "2027-04-07"},
                               {"name": "B", "lat": 20.25, "lng": 105.97, "date": "2027-04-08"}], "legs": [{"mode": m}]}
            self.assertEqual(film.check_story(story, Path(".")), [])
            self.assertIn(f"VEHICLES.{m} =", (HERE / "player" / "icons.js").read_text())
            self.assertIn(f'"{m}": {{', (HERE / "player" / "vehicles.js").read_text())
            self.assertIn(f"{m}: 'Bus'" if m == "bus" else f"{m}: 'Taxi'", (HERE / "player" / "player.html").read_text())

    def test_prepare_offline_keeps_the_story(self):
        # no network, no map: the story comes back as it was (a warning, no crash)
        story = {"stops": [{"name": "A", "lat": 46.8, "lng": 9.8, "date": "2026-01-30"},
                           {"name": "B", "lat": 46.81, "lng": 9.82, "date": "2026-01-31"}], "legs": [{"mode": "foot"}]}
        with tempfile.TemporaryDirectory() as d:
            out = film.prepare_legs(story, Path(d), quiet=True)
        self.assertEqual(out["legs"][0]["mode"], "foot")


if __name__ == "__main__":
    unittest.main()
