"""Tests for sync.py against a real local server with an empty content folder (the 'hosted' side).
Needs the server binary (server/target/release/server or MINI_SERVER_BIN); skipped without it.
Uses the stand-in sender, so it does not depend on the mini CLI being installed."""
import json
import os
import shutil
import socket
import subprocess
import sys
import tempfile
import time
import unittest
import urllib.request
from pathlib import Path

HERE = Path(__file__).resolve().parent
REPO = HERE.parents[1]
EXAMPLE = REPO / "example" / "content"
BIN = os.environ.get("MINI_SERVER_BIN") or str(REPO / "server" / "target" / "release" / "server")
TRIP = "beispielreise-2026"


def free_port():
    s = socket.socket(); s.bind(("127.0.0.1", 0)); p = s.getsockname()[1]; s.close(); return p


@unittest.skipUnless(Path(BIN).is_file(), "server binary not built")
class Sync(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp())
        self.c = self.tmp / "laptop"
        shutil.copytree(EXAMPLE, self.c)
        self.data = self.tmp / "server"
        (self.data / "content").mkdir(parents=True)
        port = free_port()
        self.url = f"http://127.0.0.1:{port}/"
        env = {**os.environ, "HOST": "127.0.0.1", "PORT": str(port), "DATA_DIR": str(self.data),
               "MINI_SYNC_TOKEN": "sync-test", "MINI_GPS_TOKEN": "gps-test", "MINI_SECRET": "x",
               "MINI_WEATHER_URL": "http://127.0.0.1:9/{lat}/{lon}"}
        self.srv = subprocess.Popen([BIN], env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        for _ in range(100):
            try:
                urllib.request.urlopen(self.url + "health", timeout=1); break
            except OSError:
                time.sleep(0.05)
        self.env = {**os.environ, "MINI_TOKEN": "sync-test", "MINI_SYNC_STANDIN": "1"}

    def tearDown(self):
        self.srv.terminate(); self.srv.wait()
        shutil.rmtree(self.tmp)

    def sync(self, *args):
        return subprocess.run([sys.executable, str(HERE / "sync.py"), *args, "--content", str(self.c), "--url", self.url],
                              capture_output=True, text=True, env=self.env, timeout=120)

    def test_first_sync_sends_everything_second_sends_nothing(self):
        r = self.sync("plan", "--json")
        plan = json.loads(r.stdout)
        n = len(plan["new"])
        self.assertGreater(n, 10)
        self.assertEqual(plan["delete"], [])
        r = self.sync("run")
        self.assertEqual(r.returncode, 0, r.stdout + r.stderr)
        self.assertIn(f"sent {n}", r.stdout)
        self.assertIn("server matches the folder", r.stdout)
        trip = json.load(urllib.request.urlopen(self.url + f"api/trips/{TRIP}.json"))
        self.assertEqual(len(trip["entries"]), 2)  # visitor view: the 2 public days
        r = self.sync("run")
        self.assertIn("nothing to send", r.stdout)

    def test_deletes_and_gps_coming_back(self):
        self.sync("run")
        (self.c / "trips" / TRIP / "entries" / "2026-11-03-tag-3-heimreise.json").unlink()
        req = urllib.request.Request(self.url + "api/gps", method="POST", data=b"[[1793001000, 46.955, 7.46, \"bike\"]]",
                                     headers={"Authorization": "Bearer gps-test", "content-type": "application/json"})
        urllib.request.urlopen(req)
        plan = json.loads(self.sync("plan", "--json").stdout)
        self.assertEqual(plan["delete"], [f"trips/{TRIP}/entries/2026-11-03-tag-3-heimreise.json"])
        self.assertIn("gps/2026-10.jsonl", plan["pull"])
        r = self.sync("run")
        self.assertEqual(r.returncode, 0, r.stdout)
        self.assertIn("1793001000", (self.c / "gps" / "2026-10.jsonl").read_text())
        self.assertFalse((self.data / "content" / "trips" / TRIP / "entries" / "2026-11-03-tag-3-heimreise.json").exists())

    def test_private_trip_stays_home_and_privacy_blocks(self):
        t = self.c / "trips" / TRIP / "trip.json"
        d = json.loads(t.read_text()); d["sync"] = False; t.write_text(json.dumps(d))
        plan = json.loads(self.sync("plan", "--json").stdout)
        self.assertEqual(plan["privateTrips"], [TRIP])
        self.assertFalse(any(p.startswith("trips/") for p in plan["new"]))
        d["sync"] = True; d["visibility"] = "private"; t.write_text(json.dumps(d))
        # a private day elsewhere would be an error in the privacy check: plant one in a second trip
        shutil.copytree(self.c / "trips" / TRIP, self.c / "trips" / "zweite-2026")
        t2 = self.c / "trips" / "zweite-2026" / "entries" / "2026-11-01-tag-1-ankunft.json"
        e = json.loads(t2.read_text()); e["visibility"] = "private"; t2.write_text(json.dumps(e))
        r = self.sync("run")
        self.assertEqual(r.returncode, 1)
        self.assertIn("nothing was sent", r.stdout)
        self.assertEqual(list((self.data / "content").iterdir()), [])

    def test_private_trip_already_online_and_protected_deletes(self):
        self.sync("run")
        t = self.c / "trips" / TRIP / "trip.json"
        d = json.loads(t.read_text()); d["sync"] = False; t.write_text(json.dumps(d))
        plan = json.loads(self.sync("plan", "--json").stdout)
        self.assertTrue(plan["privateOnServer"])
        self.assertEqual(plan["delete"], [])
        (self.c / "config.json").unlink()
        r = self.sync("run", "--remove-private")
        self.assertIn("not deleting without --yes", r.stdout)
        self.assertTrue((self.data / "content" / "config.json").exists())
        r = self.sync("run", "--remove-private", "--yes")
        self.assertEqual(r.returncode, 0, r.stdout)
        self.assertFalse((self.data / "content" / "trips" / TRIP / "trip.json").exists())

    def test_wrong_folder_is_refused(self):
        self.sync("run")
        empty = self.tmp / "empty"; empty.mkdir(); (empty / "trips").mkdir()
        r = subprocess.run([sys.executable, str(HERE / "sync.py"), "run", "--content", str(empty), "--url", self.url, "--yes"],
                           capture_output=True, text=True, env=self.env)
        self.assertNotEqual(r.returncode, 0)
        self.assertTrue((self.data / "content" / "config.json").exists())

    def test_wrong_token(self):
        r = subprocess.run([sys.executable, str(HERE / "sync.py"), "plan", "--content", str(self.c), "--url", self.url],
                           capture_output=True, text=True, env={**self.env, "MINI_TOKEN": "nope"})
        self.assertNotEqual(r.returncode, 0)
        self.assertIn("401", r.stderr)


if __name__ == "__main__":
    unittest.main()
