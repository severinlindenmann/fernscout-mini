#!/usr/bin/env python3
"""mini-setup-server: helpers for putting the fernscout-mini server online as an orch publish app.

  preflight  check the app folder (app.toml, Dockerfile) and a settings file before a deploy; changes nothing
  make-env   write a new settings file with fresh random tokens (mode 600, outside the repo), print the names only
  verify     after a deploy (or a local rehearsal): health, trips, visitor vs token rules, sign-in mode

Nothing here deploys, spends money or contacts anything but the URL given to `verify`.
Standard library only.
"""
from __future__ import annotations

import argparse
import json
import os
import re
import secrets
import sys
import tomllib
import urllib.error
import urllib.request
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "lib"))
import mini_content as mc  # noqa: E402

REQUIRED = ["MINI_SYNC_TOKEN", "MINI_GPS_TOKEN", "MINI_SECRET"]
MAIL = ["MINI_SMTP_URL", "MINI_MAIL_FROM", "MINI_PUBLIC_URL"]
KNOWN = REQUIRED + MAIL + ["MINI_MAIL_PER_HOUR", "MINI_IP_PER_HOUR", "MINI_TRUSTED_PROXIES", "MINI_MAX_FILE_MB",
                           "MINI_MAX_VIDEO_MB", "MINI_WEATHER_URL", "MINI_WEATHER_MIN_SECS", "MINI_SEED_DEMO"]


def read_env(p: Path) -> dict[str, str]:
    out = {}
    for line in p.read_text("utf-8").splitlines():
        line = line.strip()
        if line and not line.startswith("#") and "=" in line:
            k, v = line.split("=", 1)
            out[k.strip()] = v.strip().strip('"').strip("'")
    return out


def cmd_preflight(a):
    app = Path(a.app)
    bad, warn = [], []
    try:
        cfg = tomllib.loads((app / "app.toml").read_text("utf-8"))
    except (OSError, tomllib.TOMLDecodeError) as e:
        sys.exit(f"BAD  app.toml: {e}")
    if cfg.get("stack") != "docker":
        bad.append('app.toml stack must be "docker" (the Rust server ships as a container)')
    if not (app / "Dockerfile").is_file():
        bad.append("no Dockerfile next to app.toml")
    if cfg.get("health") != "/health":
        warn.append('app.toml health is not "/health"')
    if cfg.get("auth") is not False:
        bad.append("app.toml auth must be false: the app does its own sign-in, and orch's link token would hide it from readers")
    if cfg.get("reach") == "public":
        warn.append("app.toml reach is public: on the internet. Needs the owner's yes before deploying")
    for sub in ("web", "demo-content"):
        if not (app / sub).exists():
            warn.append(f"no {sub}/ in the app folder (the Dockerfile copies it)")
    if a.env:
        env = read_env(Path(a.env))
        for k in REQUIRED:
            if not env.get(k):
                bad.append(f"{k} is not set (without it that part of the server answers 503)")
            elif k != "MINI_SECRET" and len(env[k]) < 24:
                bad.append(f"{k} is shorter than 24 characters")
        if env.get("MINI_SYNC_TOKEN") and env.get("MINI_SYNC_TOKEN") == env.get("MINI_GPS_TOKEN"):
            bad.append("MINI_SYNC_TOKEN and MINI_GPS_TOKEN must differ (the phone must not be able to sync)")
        if env.get("MINI_SMTP_URL", "log") in ("", "log"):
            warn.append("no MINI_SMTP_URL: sign-in codes only go to the server log, so readers cannot sign in yet "
                        "(a mail account costs money: ask the owner)")
        else:
            for k in ("MINI_MAIL_FROM", "MINI_PUBLIC_URL"):
                if not env.get(k):
                    bad.append(f"{k} is required with MINI_SMTP_URL (the server will not start without it)")
        pu = env.get("MINI_PUBLIC_URL")
        if pu and not re.match(r"^https://[^/]+/.*/$|^https://[^/]+/$", pu):
            bad.append("MINI_PUBLIC_URL must be the https address of the app, ending in /")
        for k in env:
            if k not in KNOWN and k not in ("HOST", "PORT", "DATA_DIR"):
                warn.append(f"{k} is not a setting the server reads")
        if env.get("MINI_SEED_DEMO") == "1":
            warn.append("MINI_SEED_DEMO=1 copies the demo trip into an empty content folder: leave it out for the real blog")
    for b in bad:
        print("BAD  " + b)
    for w in warn:
        print("WARN " + w)
    print("ready to deploy" if not bad else f"{len(bad)} thing(s) to fix before a deploy")
    sys.exit(1 if bad else 0)


def cmd_make_env(a):
    p = Path(a.out)
    if p.exists() and not a.replace:
        sys.exit(f"{p} exists; pass --replace to make new tokens (the old ones stop working after the next deploy)")
    repo = Path(__file__).resolve().parents[2]
    if repo in p.resolve().parents:
        sys.exit("write the settings file outside the repository (it holds tokens)")
    lines = [f"MINI_SYNC_TOKEN={secrets.token_urlsafe(32)}", f"MINI_GPS_TOKEN={secrets.token_urlsafe(32)}",
             f"MINI_SECRET={secrets.token_urlsafe(48)}"]
    if a.public_url:
        lines.append(f"MINI_PUBLIC_URL={a.public_url}")
    fd = os.open(p, os.O_WRONLY | os.O_CREAT | os.O_TRUNC | os.O_NOFOLLOW, 0o600)
    os.fchmod(fd, 0o600)  # also when --replace reuses a file that had looser rights
    with os.fdopen(fd, "w") as f:
        f.write("\n".join(lines) + "\n")
    print(f"wrote {p} (mode 600) with: " + ", ".join(line.split("=")[0] for line in lines))
    print("store the values in the password manager now; the file is only for `orch publish env set <app> --from`")


def get(url, headers=None):
    req = urllib.request.Request(url, headers=headers or {})
    try:
        with mc.token_opener().open(req, timeout=15) as r:
            return r.status, r.read()
    except urllib.error.HTTPError as e:
        return e.code, e.read()
    except OSError as e:
        return 0, str(e).encode()


def cmd_verify(a):
    url = a.url if a.url.endswith("/") else a.url + "/"
    env = read_env(Path(a.env)) if a.env else {}
    sync = os.environ.get("MINI_TOKEN") or env.get("MINI_SYNC_TOKEN")
    gps = env.get("MINI_GPS_TOKEN")
    if sync or gps:
        mc.check_token_url(url)
    results = []

    def ok(name, cond, detail=""):
        results.append(cond)
        print(("ok   " if cond else "FAIL ") + name + (f"  ({detail})" if detail else ""))

    s, b = get(url + "health")
    ok("health answers ok", s == 200 and b.strip() == b"ok", f"{s}")
    s, b = get(url + "api/index.json")
    ok("trip list for visitors", s == 200, f"{s}")
    trips = json.loads(b).get("trips", []) if s == 200 else []
    print(f"     visitors see {len(trips)} trip(s): {', '.join(t['id'] for t in trips) or 'none'}")
    ok("no costs for visitors", all("costTotalCHF" not in t for t in trips))
    s, _ = get(url + "api/sync/manifest")
    ok("sync needs a token", s == 401, f"{s}")
    if sync:
        s, b = get(url + "api/sync/manifest", {"Authorization": f"Bearer {sync}"})
        n = len(json.loads(b)["files"]) if s == 200 else 0
        ok("sync token accepted", s == 200, f"{n} files on the server")
    if gps:
        s, _ = get(url + "api/sync/manifest", {"Authorization": f"Bearer {gps}"})
        ok("GPS token cannot sync", s == 401, f"{s}")
    s, b = get(url + "api/me")
    ok("sign-in answers", s == 200, b.decode(errors="replace")[:80])
    s, b = get(url + "api/now")
    ok("live position needs a reader", s in (401, 403), f"{s}")
    print("all checks passed" if all(results) else f"{results.count(False)} check(s) failed")
    sys.exit(0 if all(results) else 1)


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="cmd", required=True)
    p = sub.add_parser("preflight"); p.add_argument("--app", required=True, help="the folder with app.toml (server/)")
    p.add_argument("--env", help="the settings file you will deploy with"); p.set_defaults(fn=cmd_preflight)
    p = sub.add_parser("make-env"); p.add_argument("--out", required=True); p.add_argument("--public-url")
    p.add_argument("--replace", action="store_true"); p.set_defaults(fn=cmd_make_env)
    p = sub.add_parser("verify"); p.add_argument("--url", required=True); p.add_argument("--env")
    p.set_defaults(fn=cmd_verify)
    a = ap.parse_args(argv)
    a.fn(a)


if __name__ == "__main__":
    main()
