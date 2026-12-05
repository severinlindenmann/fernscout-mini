"""Tests for preview.py: start the real server on a copy of example/content, check both views, stop.
Needs the server binary (server/target/release/server or MINI_SERVER_BIN); skipped without it."""
import json
import os
import shutil
import socket
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

HERE = Path(__file__).resolve().parent
REPO = HERE.parents[1]
EXAMPLE = REPO / "example" / "content"
BIN = os.environ.get("MINI_SERVER_BIN") or str(REPO / "server" / "target" / "release" / "server")


def free_port():
    s = socket.socket(); s.bind(("127.0.0.1", 0)); p = s.getsockname()[1]; s.close(); return p


@unittest.skipUnless(Path(BIN).is_file(), "server binary not built")
class Preview(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp())
        self.c = self.tmp / "content"
        shutil.copytree(EXAMPLE, self.c)
        self.env = {**os.environ, "MINI_SERVER_BIN": BIN, "MINI_PREVIEW_HOME": str(self.tmp / "home")}

    def tearDown(self):
        self.run_("stop")
        shutil.rmtree(self.tmp)

    def run_(self, *args):
        return subprocess.run([sys.executable, str(HERE / "preview.py"), *args, "--content", str(self.c)],
                              capture_output=True, text=True, env=self.env, timeout=60)

    def test_views_match_the_folder_and_a_leak_is_caught(self):
        self.assertEqual(self.run_("start", "--port", str(free_port())).returncode, 0)
        r = self.run_("check")
        self.assertEqual(r.returncode, 0, r.stdout + r.stderr)
        self.assertIn("2 / 3", r.stdout)   # visitor: 2 public days, 3 public photos
        self.assertIn("3 / 6", r.stdout)   # reader: all 3 days, 6 photos
        # a draft day disappears from both views and is counted as a draft
        p = self.c / "trips" / "beispielreise-2026" / "entries" / "2026-11-03-tag-3-heimreise.json"
        d = json.loads(p.read_text()); d["status"] = "draft"; p.write_text(json.dumps(d))
        r = self.run_("check")
        self.assertEqual(r.returncode, 0, r.stdout)
        self.assertIn("1 / 1", r.stdout)
        self.assertIn("2 / 4", r.stdout)
        # the folder was not written to by the server
        self.assertFalse((self.c / "mini.sqlite").exists())
        self.assertFalse((self.c / "cache").exists())


if __name__ == "__main__":
    unittest.main()
