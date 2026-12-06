"""Tests for pair_phone.py: address rules, and against the real server (skipped without the binary):
key checks, the QR code read back, the key never printed, and waiting for the first point."""
import json
import os
import shutil
import socket
import subprocess
import sys
import tempfile
import threading
import time
import unittest
import urllib.parse
import urllib.request
from pathlib import Path

HERE = Path(__file__).resolve().parent
REPO = HERE.parents[1]
BIN = os.environ.get("MINI_SERVER_BIN") or str(REPO / "server" / "target" / "release" / "server")
sys.path.insert(0, str(HERE))
import pair_phone as pp  # noqa: E402

GPS = "gps-" + "k" * 28
SYNC = "sync-" + "s" * 27


def run(*args, env=None):
    clean = {k: v for k, v in os.environ.items() if k not in ("MINI_GPS_TOKEN", "MINI_TOKEN")}
    return subprocess.run([sys.executable, str(HERE / "pair_phone.py"), *args], capture_output=True, text=True,
                          env={**clean, "MINI_KEYCHAIN_SERVICE": "fernscout-mini-test-none", **(env or {})})


class Address(unittest.TestCase):
    def test_same_rules_as_the_app(self):
        self.assertEqual(pp.server_url("https://Publish.Example.org/a/travel/"), "https://publish.example.org/a/travel")
        self.assertEqual(pp.server_url("http://127.0.0.1:8817"), "http://127.0.0.1:8817")
        self.assertEqual(pp.server_url("http://pi.local"), "http://pi.local")
        for bad in ("http://example.org", "ftp://example.org", "https://me@evil.example", "https://evil.example/?x",
                    "https://evil.example/#x", "https://päypal.example", "example.org"):
            with self.assertRaises(pp.Stop, msg=bad):
                pp.server_url(bad)

    def test_link_carries_server_and_key(self):
        q = urllib.parse.parse_qs(urllib.parse.urlsplit(pp.setup_link("https://x.org/a/travel", "k&=1")).query)
        self.assertEqual(q, {"server": ["https://x.org/a/travel"], "token": ["k&=1"]})


@unittest.skipUnless(Path(BIN).is_file(), "server binary not built")
class AgainstServer(unittest.TestCase):
    def start(self, gps=True):
        s = socket.socket(); s.bind(("127.0.0.1", 0)); port = s.getsockname()[1]; s.close()
        env = {**os.environ, "HOST": "127.0.0.1", "PORT": str(port), "DATA_DIR": str(self.tmp / f"data{port}"),
               "MINI_SYNC_TOKEN": SYNC}
        env.pop("MINI_GPS_TOKEN", None)
        if gps:
            env["MINI_GPS_TOKEN"] = GPS
        p = subprocess.Popen([BIN], env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        self.addCleanup(lambda: (p.terminate(), p.wait()))
        url = f"http://127.0.0.1:{port}"
        for _ in range(100):
            try:
                urllib.request.urlopen(url + "/health", timeout=1); return url
            except OSError:
                time.sleep(0.1)
        self.fail("server did not start")

    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, self.tmp)

    def test_check_accepts_the_key_and_never_prints_it(self):
        url = self.start()
        r = run("check", "--url", url, env={"MINI_GPS_TOKEN": GPS})
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertIn("phone key accepted", r.stdout)
        self.assertNotIn(GPS, r.stdout + r.stderr)

    def test_check_refuses_a_wrong_key_and_a_switched_off_endpoint(self):
        url = self.start()
        r = run("check", "--url", url, env={"MINI_GPS_TOKEN": "wrong-key"})
        self.assertEqual(r.returncode, 2)
        self.assertIn("refuses this phone key", r.stderr)
        r = run("check", "--url", self.start(gps=False), env={"MINI_GPS_TOKEN": GPS})
        self.assertIn("no MINI_GPS_TOKEN set", r.stderr)
        r = run("check", "--url", url)
        self.assertIn("no phone key", r.stderr)

    def test_env_file(self):
        url = self.start()
        f = self.tmp / "travel.env"
        f.write_text(f"MINI_SYNC_TOKEN={SYNC}\nMINI_GPS_TOKEN={GPS}\n")
        self.assertEqual(run("check", "--url", url, "--env", str(f)).returncode, 0)

    @unittest.skipUnless(shutil.which("swift"), "swift missing")
    def test_pair_draws_the_link_and_sees_the_first_point(self):
        url = self.start()
        out = self.tmp / "qr.png"

        def phone():  # what the app does after the scan: one batch of rows
            time.sleep(2)
            req = urllib.request.Request(url + "/api/gps", data=json.dumps([[int(time.time()), 46.95, 7.45, "on_foot"]]).encode(),
                                         headers={"Authorization": f"Bearer {GPS}", "Content-Type": "application/json"})
            urllib.request.urlopen(req, timeout=5)
        threading.Thread(target=phone, daemon=True).start()

        r = run("pair", "--url", url, "--no-open", "--out", str(out), "--minutes", "1", "--every", "1",
                env={"MINI_GPS_TOKEN": GPS, "MINI_TOKEN": SYNC})
        self.assertEqual(r.returncode, 0, r.stdout + r.stderr)
        self.assertIn("first point arrived", r.stdout)
        self.assertNotIn(GPS, r.stdout + r.stderr)
        read = subprocess.run(["swift", str(HERE / "qr.swift"), "read", str(out)], capture_output=True, text=True)
        self.assertEqual(read.stdout.strip(), pp.setup_link(url, GPS))
        self.assertFalse(any(Path(tempfile.gettempdir()).glob("pair-phone-*")))  # temporary file gone


if __name__ == "__main__":
    unittest.main()
