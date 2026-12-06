#!/usr/bin/env python3
"""pair-phone: pair the Mini GPS iPhone app (ios/) with a fernscout-mini server by QR code.

  pair   check the server and the phone key against `api/gps`, then show the setup QR code in a window on this Mac;
         with a sync token it also waits until the phone's first point reached the server
  check  only the server checks, no QR code

The phone key (the server's MINI_GPS_TOKEN) comes from MINI_GPS_TOKEN in the environment or from `--env <file>`
(the settings file of skill mini-setup-server). It is never printed and never passed on a command line: the QR
code goes to a private temporary file that is opened in Preview and deleted again, not into the terminal or a
transcript. Contacts nothing but the server given with --url. Standard library only (plus macOS `swift`).
"""
from __future__ import annotations

import argparse
import json
import os
import shutil
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

HERE = Path(__file__).resolve().parent


class Stop(Exception):
    pass


def server_url(raw: str) -> str:
    """The same rules as the app's Setup.parse, so a code that is shown also works on the phone."""
    u = urllib.parse.urlsplit(raw.strip())
    host = (u.hostname or "").lower()
    if u.scheme not in ("http", "https") or not host:
        raise Stop(f"not a web address: {raw}")
    if u.username or u.password or u.query or u.fragment:
        raise Stop("the server address must have no user name, ? or #: the app refuses it")
    if not all(c.isascii() and (c.isalnum() or c in ".-:") for c in host):
        raise Stop("the app only takes plain ASCII host names (convert an umlaut domain to its xn-- form)")
    if u.scheme == "http" and not is_local(host):
        raise Stop("plain http only works for a local server (localhost, 127.0.0.1, 192.168.x, 10.x, .local); use https")
    return urllib.parse.urlunsplit((u.scheme, u.netloc.lower(), u.path.rstrip("/"), "", ""))


def is_local(host: str) -> bool:
    """Setup.isLocal in the app, word for word."""
    return (host in ("localhost", "127.0.0.1", "::1") or host.endswith(".local")
            or host.startswith(("192.168.", "10.")))


def phone_key(env_file: str | None) -> tuple[str, str]:
    if env_file:
        for line in Path(env_file).read_text("utf-8").splitlines():
            k, _, v = line.strip().partition("=")
            if k.strip() == "MINI_GPS_TOKEN" and v.strip():
                return v.strip().strip('"').strip("'"), f"MINI_GPS_TOKEN in {env_file}"
        raise Stop(f"no MINI_GPS_TOKEN in {env_file}")
    t = os.environ.get("MINI_GPS_TOKEN", "").strip()
    if not t:
        raise Stop("no phone key: set MINI_GPS_TOKEN for this one command (e.g. from the password manager) or pass --env <file>")
    return t, "MINI_GPS_TOKEN in the environment"


def sync_token(url: str) -> str | None:
    """The laptop's sync token, only used to see the phone's first point arrive (`mini login` keeps it)."""
    t = os.environ.get("MINI_TOKEN", "").strip()
    if t:
        return t
    if not Path("/usr/bin/security").exists():
        return None
    svc = os.environ.get("MINI_KEYCHAIN_SERVICE", "fernscout-mini")
    for account in (url, url + "/"):
        r = subprocess.run(["/usr/bin/security", "find-generic-password", "-s", svc, "-a", account, "-w"],
                           capture_output=True, text=True)
        if r.returncode == 0 and r.stdout.strip():
            return r.stdout.strip()
    return None


def call(method: str, url: str, token: str | None = None, body=None, timeout=15) -> tuple[int, object]:
    data = None if body is None else json.dumps(body).encode()
    req = urllib.request.Request(url, data=data, method=method)
    if data is not None:
        req.add_header("Content-Type", "application/json")
    if token:
        req.add_header("Authorization", f"Bearer {token}")
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            raw, code = r.read(), r.status
    except urllib.error.HTTPError as e:
        raw, code = e.read(), e.code
    except (urllib.error.URLError, OSError) as e:
        raise Stop(f"cannot reach {url}: {getattr(e, 'reason', e)}")
    try:
        return code, json.loads(raw or b"null")
    except ValueError:
        return code, raw.decode("utf-8", "replace")[:200]


def check(url: str, key: str) -> list[str]:
    """Health, the GPS endpoint without a key, then with the phone key and an empty batch (stores nothing)."""
    out = []
    code, _ = call("GET", f"{url}/health")
    if code != 200:
        raise Stop(f"health answers {code}: is this the fernscout-mini server?")
    out.append("ok   server answers  (health 200)")
    code, _ = call("POST", f"{url}/api/gps", body=[])
    if code == 503:
        raise Stop("the server has no MINI_GPS_TOKEN set: api/gps is switched off (skill mini-setup-server)")
    if code != 401:
        raise Stop(f"api/gps without a key answers {code}, expected 401")
    out.append("ok   api/gps needs a key  (401)")
    code, body = call("POST", f"{url}/api/gps", key, body=[])
    if code == 401:
        raise Stop("the server refuses this phone key (401): it is not the server's MINI_GPS_TOKEN")
    if code != 200 or not isinstance(body, dict) or "accepted" not in body:
        raise Stop(f"api/gps with the key answers {code} {body!r}")
    out.append("ok   phone key accepted  (200, empty batch, nothing stored)")
    return out


def setup_link(url: str, key: str) -> str:
    return "minigps://setup?" + urllib.parse.urlencode({"server": url, "token": key})


def make_qr(text: str, png: Path) -> None:
    cmd = os.environ.get("MINI_QR_CMD")
    argv = cmd.split() if cmd else ["swift", str(HERE / "qr.swift")]
    if not cmd and not shutil.which("swift"):
        raise Stop("swift is missing (Xcode command line tools): cannot draw the QR code")
    r = subprocess.run(argv + ["make", str(png)], input=text.encode(), capture_output=True)
    if r.returncode != 0 or not png.is_file():
        raise Stop(f"could not draw the QR code: {r.stderr.decode(errors='replace')[-300:]}")


def gps_state(url: str, tok: str) -> dict[str, str] | None:
    code, body = call("GET", f"{url}/api/sync/manifest", tok)
    if code != 200 or not isinstance(body, dict):
        return None
    return {f["path"]: f.get("sha256", "") for f in body.get("files", []) if str(f.get("path", "")).startswith("gps/")}


def cmd_check(a) -> int:
    url = server_url(a.url)
    key, src = phone_key(a.env)
    print("\n".join(check(url, key)))
    print(f"phone key from {src} (not shown)")
    return 0


def cmd_pair(a) -> int:
    url = server_url(a.url)
    key, src = phone_key(a.env)
    print("\n".join(check(url, key)))

    tok = None if a.no_wait else sync_token(url)
    before = gps_state(url, tok) if tok else None

    tmp = Path(tempfile.mkdtemp(prefix="pair-phone-"))  # mode 700, only this user
    png = tmp / "Scan with Mini GPS.png"
    try:
        make_qr(setup_link(url, key), png)
        os.chmod(png, 0o600)
        if a.out:  # tests only: keep a copy where they can read it
            shutil.copy(png, a.out)
        if not a.no_open:
            subprocess.run(["/usr/bin/open", "-a", "Preview", str(png)], check=False)
            time.sleep(4)  # Preview has read the file by then; the window stays open without it
    finally:
        shutil.rmtree(tmp, ignore_errors=True)

    print(f"\nQR code for {url} {'open in Preview on this Mac' if not a.no_open else 'drawn (not opened)'}; "
          f"phone key from {src} (not shown, temporary file deleted).")
    print("On the iPhone: Mini GPS → scan the code → allow location (Always). Close the Preview window afterwards.")

    if before is None:
        why = "--no-wait" if a.no_wait else "no sync token (run `mini login` or set MINI_TOKEN)"
        print(f"not waiting for the first point: {why}. The app's Status tab shows the last upload.")
        return 0
    print(f"waiting up to {a.minutes} min for the phone's first point …", flush=True)
    end = time.time() + a.minutes * 60
    while time.time() < end:
        time.sleep(a.every)
        now = gps_state(url, tok)
        if now is not None and now != before:
            changed = sorted(p for p in now if now[p] != before.get(p))
            print(f"ok   first point arrived  ({', '.join(changed)})")
            return 0
    print("no point arrived yet: is location set to Always, and has the phone moved or been opened? "
          "The app's Status tab says what it waits for.")
    return 1


def main(argv=None) -> int:
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = p.add_subparsers(dest="cmd", required=True)
    for name in ("pair", "check"):
        s = sub.add_parser(name)
        s.add_argument("--url", required=True, help="the blog's base address, e.g. https://publish.example.org/a/travel")
        s.add_argument("--env", help="settings file with MINI_GPS_TOKEN (else the environment)")
        if name == "pair":
            s.add_argument("--minutes", type=float, default=5, help="how long to wait for the first point (default 5)")
            s.add_argument("--every", type=float, default=10, help=argparse.SUPPRESS)
            s.add_argument("--no-wait", action="store_true", help="do not wait for the first point")
            s.add_argument("--no-open", action="store_true", help=argparse.SUPPRESS)
            s.add_argument("--out", help=argparse.SUPPRESS)
    a = p.parse_args(argv)
    try:
        return cmd_pair(a) if a.cmd == "pair" else cmd_check(a)
    except Stop as e:
        print(f"BAD  {e}", file=sys.stderr)
        return 2


if __name__ == "__main__":
    sys.exit(main())
