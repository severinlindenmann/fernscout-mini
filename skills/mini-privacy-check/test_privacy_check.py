"""Tests for privacy_check.py on a copy of example/content with problems planted on purpose."""
import json
import os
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


def run(content, *args, env=None):
    return subprocess.run([sys.executable, str(HERE / "privacy_check.py"), "--content", str(content), *args],
                          capture_output=True, text=True, env={**os.environ, **(env or {})})


class PrivacyCheck(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp())
        self.c = self.tmp / "content"
        shutil.copytree(EXAMPLE, self.c)
        self.entries = self.c / "trips" / TRIP / "entries"
        # a fake face counter: says the public photo tag-3-heimreise/p1.jpg has 2 faces
        fake = self.tmp / "faces.py"
        fake.write_text("import sys\nfor p in sys.argv[1:]: print(('2' if p.endswith('tag-3-heimreise/p1.jpg') else '0') + '\\t' + p)\n")
        self.env = {"MINI_FACES_CMD": f"{sys.executable} {fake}"}

    def tearDown(self):
        shutil.rmtree(self.tmp)

    def edit(self, name, fn):
        p = self.entries / name
        d = json.loads(p.read_text())
        fn(d)
        p.write_text(json.dumps(d, indent=1, ensure_ascii=False))

    def kinds(self, out):
        return {(f["level"], f["kind"], f["where"]) for f in json.loads(out)}

    def test_example_is_clean(self):
        r = run(self.c, "--home", "47.5,8.5,1000", "--json", env={"MINI_FACES_CMD": f"{sys.executable} -c pass"})
        self.assertEqual(r.returncode, 0, r.stdout + r.stderr)

    def test_finds_every_planted_problem_and_strips_gps(self):
        # guest photo p2 of day 2 reused on public day 3
        self.edit("2026-11-03-tag-3-heimreise.json", lambda d: d["media"].append(
            {"src": "/media/beispielreise-2026/tag-2-am-see/p2.jpg", "type": "image"}))
        # day 3 public text with an e-mail address and a phone number; day 1 lost its status
        self.edit("2026-11-03-tag-3-heimreise.json", lambda d: d.update(
            content="Schreibt uns: anna@example.com oder +41 79 123 45 67"))
        self.edit("2026-11-01-tag-1-ankunft.json", lambda d: d.pop("status"))
        # GPS position inside a public photo, close to home
        photo = self.c / "trips" / TRIP / "media" / "tag-1-ankunft" / "cover.jpg"
        mc.add_exif_gps(photo, 46.9501, 7.4502)
        self.assertEqual(mc.exif_gps(photo), (46.9501, 7.4502))
        # a face in a public photo (fake counter)
        r = run(self.c, "--home", "46.95,7.45,800", "--json", env=self.env)
        self.assertEqual(r.returncode, 1)
        got = self.kinds(r.stdout)
        media = f"trips/{TRIP}/media"
        want = {
            ("error", "guest-public", f"{media}/tag-2-am-see/p2.jpg"),
            ("error", "contact", f"trips/{TRIP}/entries/2026-11-03-tag-3-heimreise.json"),
            ("warn", "draft", f"trips/{TRIP}/entries/2026-11-01-tag-1-ankunft.json"),
            ("error", "home", f"trips/{TRIP}/entries/2026-11-01-tag-1-ankunft.json"),
            ("error", "home", f"trips/{TRIP}/track.json"),
            ("error", "exif", f"{media}/tag-1-ankunft/cover.jpg"),
            ("look", "faces", f"{media}/tag-3-heimreise/p1.jpg"),
        }
        self.assertTrue(want <= got, sorted(want - got))
        contacts = [f for f in json.loads(r.stdout) if f["kind"] == "contact"]
        self.assertEqual(len(contacts), 2)

        before = photo.stat().st_size
        r = run(self.c, "--home", "46.95,7.45,800", "--strip-gps", "--json", env=self.env)
        self.assertIsNone(mc.exif_gps(photo))
        self.assertEqual(photo.stat().st_size, before)  # blanked in place, nothing else touched
        self.assertTrue((self.c / ".mini" / "originals" / media / "tag-1-ankunft" / "cover.jpg").is_file())
        self.assertNotIn("exif", {f["kind"] for f in json.loads(r.stdout)})

        # looked at: the face finding goes away until the photo changes
        run(self.c, "--reviewed", f"{media}/tag-3-heimreise/p1.jpg", env=self.env)
        r = run(self.c, "--home", "46.95,7.45,800", "--json", env=self.env)
        self.assertNotIn("faces", {f["kind"] for f in json.loads(r.stdout)})

    def test_review_gaps(self):
        # XMP-only position in a JPEG, a day with "status": null (the server shows it), a local phone number in location
        photo = self.c / "trips" / TRIP / "media" / "tag-3-heimreise" / "p0.jpg"
        data = photo.read_bytes()
        xmp = b'http://ns.adobe.com/xap/1.0/\x00<x:xmpmeta><rdf:Description exif:GPSLatitude="46,57.0N"/></x:xmpmeta>'
        seg = b"\xff\xe1" + (len(xmp) + 2).to_bytes(2, "big") + xmp
        photo.write_bytes(data[:2] + seg + data[2:])
        self.edit("2026-11-03-tag-3-heimreise.json", lambda d: d.update(status=None, location="Ruf an: 079 123 45 67"))
        r = run(self.c, "--no-faces", "--json")
        got = self.kinds(r.stdout)
        self.assertIn(("error", "exif", f"trips/{TRIP}/media/tag-3-heimreise/p0.jpg"), got)
        self.assertIn(("error", "contact", f"trips/{TRIP}/entries/2026-11-03-tag-3-heimreise.json"), got)

    def test_strip_refuses_a_broken_gps_block(self):
        import struct
        photo = self.c / "trips" / TRIP / "media" / "tag-1-ankunft" / "cover.jpg"
        mc.add_exif_gps(photo, 46.95, 7.45)
        data = bytearray(photo.read_bytes())
        i = data.index(b"Exif\x00\x00") + 6 + 26 + 2 + 12 + 8   # latitude value offset in the GPS IFD
        data[i:i + 4] = struct.pack("<I", 10 ** 6)
        photo.write_bytes(bytes(data))
        size = photo.stat().st_size
        self.assertFalse(mc.strip_exif_gps(photo))
        self.assertEqual(photo.stat().st_size, size)
        self.assertTrue(mc.exif_gps(photo))  # unreadable counts as "has a position"

    def test_private_trip_is_an_error(self):
        p = self.c / "trips" / TRIP / "trip.json"
        d = json.loads(p.read_text())
        d["visibility"] = "private"
        p.write_text(json.dumps(d))
        r = run(self.c, "--no-faces", "--json")
        self.assertIn(("error", "guest-public", f"trips/{TRIP}/trip.json"), self.kinds(r.stdout))

    def test_real_face_counter_runs(self):
        if not shutil.which("swift"):
            self.skipTest("no swift")
        if sys.platform != "darwin":
            self.skipTest("faces.swift needs Apple's Vision framework (macOS)")
        photo = self.c / "trips" / TRIP / "media" / "tag-2-am-see" / "p0.jpg"
        r = subprocess.run(["swift", str(HERE / "faces.swift"), str(photo)], capture_output=True, text=True)
        self.assertEqual(r.stdout.split("\t")[0], "0")


if __name__ == "__main__":
    unittest.main()
