#!/usr/bin/env python3
"""mini-preview: show a content folder with the real fernscout-mini server on this computer, and check it.

  start   run the server from this repo against the folder (127.0.0.1 only), in the background
  check   compare what a visitor and a signed-in reader get with what the folder says
  shot    phone-width (and desktop) screenshots with headless Chromium, as visitor and as reader
  stop    stop the preview

Uses `mini preview` when the mini CLI is installed; until then the server binary from server/ (built with cargo
on first use). The folder is never changed: the server's cache, database and keys go to
~/.cache/fernscout-mini/preview/<name>/, with `content` linked to the folder. Sign-in codes are written to the
server log (no mail is sent). Standard library only.
"""
from __future__ import annotations

import argparse
import hashlib
from http.cookiejar import CookieJar
import json
import os
import re
import secrets
import shutil
import signal
import subprocess
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "lib"))
import mini_content as mc  # noqa: E402

REPO = Path(__file__).resolve().parents[2]
CACHE = Path(os.environ.get("MINI_PREVIEW_HOME", Path.home() / ".cache" / "fernscout-mini" / "preview"))
READER = ("Vorschau", "preview@example.com")


def state_dir(content: Path) -> Path:
    content = content.resolve()
    return CACHE / (content.name + "-" + hashlib.sha1(str(content).encode()).hexdigest()[:8])


def server_bin() -> list[str]:
    if os.environ.get("MINI_SERVER_BIN"):
        return [os.environ["MINI_SERVER_BIN"]]
    b = REPO / "server" / "target" / "release" / "server"
    if not b.is_file():
        cargo = shutil.which("cargo") or str(Path.home() / ".rustup/toolchains/stable-aarch64-apple-darwin/bin/cargo")
        print("building the server (first run, a minute or two) ...", file=sys.stderr)
        subprocess.run([cargo, "build", "--release"], cwd=REPO / "server", check=True)
    return [str(b)]


def http(method, url, body=None, headers=None, opener=None):
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(url, data=data, method=method, headers={**({"content-type": "application/json"} if data else {}), **(headers or {})})
    try:
        with (opener or urllib.request.build_opener()).open(req, timeout=10) as r:
            raw = r.read()
            return r.status, (json.loads(raw) if raw[:1] in (b"{", b"[") else raw)
    except urllib.error.HTTPError as e:
        return e.code, e.read()


def cmd_start(a):
    content = Path(a.content).resolve()
    if not (content / "trips").is_dir():
        sys.exit(f"no trips/ folder in {content}")
    st = state_dir(content)
    st.mkdir(parents=True, exist_ok=True)
    info = st / "preview.json"
    if info.is_file():
        old = json.loads(info.read_text())
        try:
            os.kill(old["pid"], 0)
            print(f"already running: {old['url']}  (pid {old['pid']}, log {old['log']})")
            return
        except OSError:
            pass
    link = st / "content"
    if link.is_symlink() or link.exists():
        link.unlink()
    link.symlink_to(content)
    if shutil.which("mini") and not os.environ.get("MINI_SERVER_BIN"):
        argv = ["mini", "preview", "--content", str(content), "--port", str(a.port)]
    else:
        argv = server_bin()
    sync_token = secrets.token_urlsafe(24)
    env = {**os.environ, "HOST": "127.0.0.1", "PORT": str(a.port), "DATA_DIR": str(st),
           "WEB_DIR": str(REPO / "server" / "web"), "MINI_SYNC_TOKEN": sync_token,
           "MINI_SECRET": secrets.token_urlsafe(24), "MINI_PUBLIC_URL": f"http://127.0.0.1:{a.port}/"}
    for k in ("MINI_SMTP_URL", "MINI_GPS_TOKEN"):
        env.pop(k, None)  # never mail from a preview, never take GPS
    log = st / "server.log"
    url = f"http://127.0.0.1:{a.port}/"

    def write_info(pid):
        info.write_text(json.dumps({"pid": pid, "url": url, "log": str(log), "content": str(content),
                                    "syncToken": sync_token}, indent=2))
        info.chmod(0o600)
    if a.foreground:
        # same pid after exec; output goes to the log so `check` can read sign-in codes
        write_info(os.getpid())
        fd = os.open(log, os.O_WRONLY | os.O_CREAT | os.O_APPEND, 0o600)
        os.dup2(fd, 1); os.dup2(fd, 2)
        os.execvpe(argv[0], argv, env)
    p = subprocess.Popen(argv, env=env, stdout=open(log, "ab"), stderr=subprocess.STDOUT, start_new_session=True)
    for _ in range(100):
        try:
            if http("GET", url + "health")[0] == 200:
                break
        except OSError:
            pass
        if p.poll() is not None:
            sys.exit(f"the server stopped at once; see {log}")
        time.sleep(0.1)
    write_info(p.pid)
    print(f"preview: {url}  (pid {p.pid}, log {log})")


def load_info(a) -> dict:
    info = state_dir(Path(a.content)) / "preview.json"
    if not info.is_file():
        sys.exit("no preview running for this folder; run `preview.py start` first")
    return json.loads(info.read_text())


def reader_session(info: dict) -> tuple[urllib.request.OpenerDirector, str]:
    """Sign in a preview reader with the code from the server log (approves the address with the sync token)."""
    url = info["url"]
    http("POST", url + "api/readers/approve", {"email": READER[1], "name": READER[0]},
         {"Authorization": f"Bearer {info['syncToken']}"})
    mark = Path(info["log"]).stat().st_size
    s, r = http("POST", url + "api/auth/start", {"name": READER[0], "email": READER[1]})
    if s != 200:
        sys.exit(f"sign-in start answered {s}: {r!r}")
    code = None
    for _ in range(30):
        with open(info["log"], "rb") as f:
            f.seek(mark)
            m = re.findall(rb"\b(\d{6})\b", f.read())
        if m:
            code = m[-1].decode()
            break
        time.sleep(0.1)
    if not code:
        sys.exit("no sign-in code in the server log")
    op = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(CookieJar()))
    s, r = http("POST", url + "api/auth/verify", {"email": READER[1], "code": code}, opener=op)
    if s != 200:
        sys.exit(f"sign-in verify answered {s}: {r!r}")
    return op, r["token"]


def expected(content: Path) -> dict:
    """What the folder says each trip should show, by the server's rules."""
    _, trips = mc.load(content)
    out = {}
    for t in trips:
        pub = [e for e in t.entries if e.published]
        out[t.id] = {"public": t.public,
                     "readerDays": len(pub), "visitorDays": sum(e.public for e in pub) if t.public else 0,
                     "readerPhotos": sum(len([m for m in e.media if m.path.is_file() and m.kind != "other"]) for e in pub),
                     "visitorPhotos": sum(len([m for m in e.media if m.public and m.path.is_file() and m.kind != "other"]) for e in pub) if t.public else 0,
                     "drafts": len(t.entries) - len(pub),
                     "guestMedia": [m.src[len("/"):] for e in pub for m in e.media if not m.public and m.path.is_file()]}
    return out


def cmd_check(a):
    info = load_info(a)
    content = Path(info["content"])
    url = info["url"]
    want = expected(content)
    op, token = reader_session(info)
    bad = 0
    print(f"{'trip':28} {'visitor days/photos':>20} {'reader days/photos':>19}  drafts")
    for tid, w in want.items():
        sv, v = http("GET", f"{url}api/trips/{tid}.json")
        sr, r = http("GET", f"{url}api/trips/{tid}.json", opener=op)
        vd = (len(v["entries"]), sum(len(e["media"]) for e in v["entries"])) if sv == 200 else (0, 0)
        rd = (len(r["entries"]), sum(len(e["media"]) for e in r["entries"])) if sr == 200 else (0, 0)
        problems = []
        if vd != (w["visitorDays"], w["visitorPhotos"]):
            problems.append(f"visitor sees {vd}, folder says {(w['visitorDays'], w['visitorPhotos'])}")
        if rd != (w["readerDays"], w["readerPhotos"]):
            problems.append(f"reader sees {rd}, folder says {(w['readerDays'], w['readerPhotos'])}")
        if sv == 200 and ("costTotalCHF" in v or any("costs" in e for e in v["entries"])):
            problems.append("visitor gets costs")
        for src in w["guestMedia"][:20]:
            code = http("GET", f"{url}{src}?w=640")[0]
            if code != 404:
                problems.append(f"visitor can open guest photo {src} ({code})")
        print(f"{tid:28} {'%d / %d' % vd:>20} {'%d / %d' % rd:>19}  {w['drafts']}" + ("" if w["public"] else "   (guest trip)"))
        for p in problems:
            print(f"   FAIL {p}")
        bad += len(problems)
    print(f"\nreader view in a browser: {url}?g={token}")
    print("all views match the folder" if not bad else f"{bad} problem(s)")
    sys.exit(1 if bad else 0)


def chromium() -> str | None:
    for c in [os.environ.get("CHROMIUM"), shutil.which("chromium"),
              *sorted(Path.home().glob("Library/Caches/ms-playwright/chromium-*/chrome-mac*/Chromium.app/Contents/MacOS/Chromium")),
              *sorted(Path.home().glob("Library/Caches/ms-playwright/chromium-*/chrome-mac*/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing")),
              "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"]:
        if c and Path(c).exists():
            return str(c)
    return None


def cmd_shot(a):
    info = load_info(a)
    browser = chromium()
    if not browser:
        sys.exit("no Chromium found; set CHROMIUM=/path/to/chromium")
    out = Path(a.out)
    out.mkdir(parents=True, exist_ok=True)
    _, token = reader_session(info)
    page = a.path.lstrip("/")
    views = {"visitor": f"{info['url']}{page}", "reader": f"{info['url']}{page}{'&' if '?' in page else '?'}g={token}"}
    sizes = {"phone": (390, 844), "desktop": (1280, 800)}
    for view, url in views.items():
        for size, (w, h) in sizes.items():
            f = out / f"{view}-{size}.png"
            prof = state_dir(Path(info["content"])) / "chromium-profile"
            subprocess.run([browser, "--headless=new", "--use-mock-keychain", "--password-store=basic",
                            f"--user-data-dir={prof}", "--hide-scrollbars", f"--window-size={w},{h}",
                            "--virtual-time-budget=6000", f"--screenshot={f}", url],
                           capture_output=True, timeout=60)
            print(("ok   " if f.is_file() else "FAIL ") + str(f))


def cmd_stop(a):
    st = state_dir(Path(a.content))
    info = st / "preview.json"
    if not info.is_file():
        print("not running")
        return
    pid = json.loads(info.read_text())["pid"]
    try:
        os.killpg(pid, signal.SIGTERM)
    except OSError:
        pass
    info.unlink()
    print(f"stopped (pid {pid})")


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="cmd", required=True)
    p = sub.add_parser("start"); p.add_argument("--content", required=True); p.add_argument("--port", type=int, default=8790)
    p.add_argument("--foreground", action="store_true", help="run in this terminal (for orch services)"); p.set_defaults(fn=cmd_start)
    p = sub.add_parser("check"); p.add_argument("--content", required=True); p.set_defaults(fn=cmd_check)
    p = sub.add_parser("shot"); p.add_argument("--content", required=True); p.add_argument("--out", required=True)
    p.add_argument("--path", default="", help="page path after the base URL, e.g. '#/trip/<id>'"); p.set_defaults(fn=cmd_shot)
    p = sub.add_parser("stop"); p.add_argument("--content", required=True); p.set_defaults(fn=cmd_stop)
    a = ap.parse_args(argv)
    a.fn(a)


if __name__ == "__main__":
    main()
