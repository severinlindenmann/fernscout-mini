"""Tests for setup.py: preflight rules, make-env, and verify against the real server (skipped without the binary)."""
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
BIN = os.environ.get("MINI_SERVER_BIN") or str(REPO / "server" / "target" / "release" / "server")
GOOD_TOML = 'name = "travel"\nstack = "docker"\nstore = "sqlite"\nhealth = "/health"\nreach = "private"\nauth = false\n'


def run(*args, env=None):
    return subprocess.run([sys.executable, str(HERE / "setup.py"), *args], capture_output=True, text=True,
                          env={**os.environ, **(env or {})})


class Setup(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp())
        self.app = self.tmp / "travel"
        for d in ("web", "demo-content"):
            (self.app / d).mkdir(parents=True)
        (self.app / "Dockerfile").write_text("FROM scratch\n")
        (self.app / "app.toml").write_text(GOOD_TOML)
        self.env = self.tmp / "travel.env"

    def tearDown(self):
        shutil.rmtree(self.tmp)

    def test_make_env_then_preflight_passes(self):
        r = run("make-env", "--out", str(self.env), "--public-url", "https://publish.example.org/a/travel/")
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertEqual(self.env.stat().st_mode & 0o777, 0o600)
        self.assertNotIn(self.env.read_text().split("MINI_SYNC_TOKEN=")[1].split()[0], r.stdout)  # never printed
        r = run("preflight", "--app", str(self.app), "--env", str(self.env))
        self.assertEqual(r.returncode, 0, r.stdout)
        self.assertIn("MINI_SMTP_URL", r.stdout)  # warned: costs money, ask

    def test_make_env_refuses_the_repo_and_overwrite(self):
        self.assertNotEqual(run("make-env", "--out", str(REPO / "travel.env")).returncode, 0)
        self.assertFalse((REPO / "travel.env").exists())
        run("make-env", "--out", str(self.env))
        self.assertNotEqual(run("make-env", "--out", str(self.env)).returncode, 0)

    def test_preflight_catches_mistakes(self):
        (self.app / "app.toml").write_text(GOOD_TOML.replace("auth = false", "auth = true"))
        self.env.write_text("MINI_SYNC_TOKEN=" + "a" * 30 + "\nMINI_GPS_TOKEN=" + "a" * 30 +
                            "\nMINI_SMTP_URL=smtps://u:p@mail.example.org:465\n")
        r = run("preflight", "--app", str(self.app), "--env", str(self.env))
        self.assertEqual(r.returncode, 1)
        for bit in ("auth must be false", "MINI_SECRET is not set", "must differ", "MINI_MAIL_FROM is required",
                    "MINI_PUBLIC_URL is required"):
            self.assertIn(bit, r.stdout)

    @unittest.skipUnless(Path(BIN).is_file(), "server binary not built")
    def test_verify_against_the_server(self):
        run("make-env", "--out", str(self.env))
        s = socket.socket(); s.bind(("127.0.0.1", 0)); port = s.getsockname()[1]; s.close()
        settings = dict(line.split("=", 1) for line in self.env.read_text().split())
        (self.tmp / "data" / "content").mkdir(parents=True)
        srv = subprocess.Popen([BIN], env={**os.environ, **settings, "HOST": "127.0.0.1", "PORT": str(port),
                                           "DATA_DIR": str(self.tmp / "data")},
                               stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        try:
            for _ in range(100):
                try:
                    urllib.request.urlopen(f"http://127.0.0.1:{port}/health", timeout=1); break
                except OSError:
                    time.sleep(0.05)
            r = run("verify", "--url", f"http://127.0.0.1:{port}", "--env", str(self.env))
            self.assertEqual(r.returncode, 0, r.stdout)
            self.assertIn("GPS token cannot sync", r.stdout)
            r = run("verify", "--url", f"http://127.0.0.1:{port}", env={"MINI_TOKEN": "wrong"})
            self.assertEqual(r.returncode, 1)
        finally:
            srv.terminate(); srv.wait()


if __name__ == "__main__":
    unittest.main()
