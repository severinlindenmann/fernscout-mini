#!/usr/bin/env python3
"""mini-sync: send a content folder to the fernscout-mini server, safely.

  plan   dry run: what would go up, what would be deleted, what would come back (changes nothing)
  run    the privacy check, then the sync: `mini sync` when the mini command is installed, else a small
         stand-in that follows the same API (PUT new and changed files, DELETE removed ones, pull gps/ and
         weather/ back). Asks before deleting more than 10 files unless --yes.

The token: MINI_TOKEN in the environment, else the macOS Keychain item `mini login <url>` saved
(service "fernscout-mini", account = the server address). It is never printed or written to a file.
Trips with "visibility": "private" or "sync": false stay on the laptop, like in `mini sync`.
Standard library only.
"""
from __future__ import annotations

import argparse
import json
import os
import shutil
import subprocess
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "lib"))
import mini_content as mc  # noqa: E402

HERE = Path(__file__).resolve().parent
LOGS = ("gps/", "weather/")
DELETE_ASK = 10


def token_for(url: str) -> str:
    t = os.environ.get("MINI_TOKEN")
    if t:
        return t
    r = subprocess.run(["/usr/bin/security", "find-generic-password", "-s", os.environ.get("MINI_KEYCHAIN_SERVICE", "fernscout-mini"),
                        "-a", url, "-w"], capture_output=True, text=True)
    if r.returncode == 0 and r.stdout.strip():
        return r.stdout.strip()
    sys.exit(f"no sync token for {url}: run `mini login {url}` (or set MINI_TOKEN for this one command)")


def norm_url(u: str) -> str:
    mc.check_token_url(u)
    return u if u.endswith("/") else u + "/"


def api(method: str, url: str, token: str, body: bytes | None = None, headers: dict | None = None):
    req = urllib.request.Request(url, data=body, method=method,
                                 headers={"Authorization": f"Bearer {token}", **(headers or {})})
    try:
        with mc.token_opener().open(req, timeout=60) as r:
            return r.status, r.read()
    except urllib.error.HTTPError as e:
        return e.code, e.read()


def private_trips(content: Path) -> set[str]:
    out = set()
    for tj in (content / "trips").glob("*/trip.json"):
        try:
            t = mc.read_json(tj)
        except ValueError:
            continue
        if t.get("visibility") == "private" or t.get("sync") is False:
            out.add(tj.parent.name)
    return out


def local_manifest(content: Path) -> tuple[dict[str, dict], set[str], list[str]]:
    skip = private_trips(content)
    files, odd = {}, []
    for rel in mc.sync_files(content):
        parts = rel.parts
        if parts[0] == "trips" and len(parts) > 1 and parts[1] in skip:
            continue
        if any(ch in str(rel) for ch in "\\:"):
            odd.append(rel.as_posix())
            continue
        p = content / rel
        files[rel.as_posix()] = {"sha256": mc.sha256(p), "size": p.stat().st_size}
    return files, skip, odd


PROTECTED = ("config.json", "guests.json")


def make_plan(content: Path, url: str, token: str) -> dict:
    s, body = api("GET", url + "api/sync/manifest", token)
    if s == 401:
        sys.exit("the server refused the sync token (401)")
    if s != 200:
        sys.exit(f"manifest answered {s}: {body[:200]!r}")
    remote = {f["path"]: f for f in json.loads(body)["files"] if mc.safe_rel(content, f.get("path", ""))}
    local, skip, odd = local_manifest(content)
    up_new = sorted(p for p in local if p not in remote)
    up_changed = sorted(p for p in local if p in remote and remote[p]["sha256"] != local[p]["sha256"])
    delete = sorted(p for p in remote if p not in local and not p.startswith(LOGS)
                    and not (p.startswith("trips/") and p.split("/")[1] in skip))
    private_online = sorted(p for p in remote if p.startswith("trips/") and p.split("/")[1] in skip)
    pull = sorted(p for p in remote if p.startswith(LOGS) and (p not in local or remote[p]["sha256"] != local[p]["sha256"]))
    days = sorted({p.split("/")[3][:-5] for p in up_new if p.startswith("trips/") and "/entries/" in p})
    photos = sum(1 for p in up_new + up_changed if "/media/" in p)
    return {"url": url, "new": up_new, "changed": up_changed, "delete": delete, "pull": pull,
            "privateTrips": sorted(skip), "privateOnServer": private_online, "skippedNames": odd,
            "protectedDeletes": [p for p in delete if p in PROTECTED],
            "looksEmpty": bool(remote) and not (content / "config.json").is_file() and not any((content / "trips").glob("*/trip.json")),
            "newDays": days, "photos": photos,
            "bytes": sum(local[p]["size"] for p in up_new + up_changed)}


def print_plan(plan: dict) -> None:
    mb = plan["bytes"] / 1e6
    print(f"to {plan['url']}")
    print(f"  up:     {len(plan['new'])} new, {len(plan['changed'])} changed ({mb:.1f} MB; {len(plan['newDays'])} new days, {plan['photos']} photos)")
    for p in (plan["new"] + plan["changed"])[:40]:
        print(f"          {'+' if p in plan['new'] else '~'} {p}")
    if len(plan["new"]) + len(plan["changed"]) > 40:
        print("          …")
    print(f"  delete: {len(plan['delete'])}" + ("" if len(plan["delete"]) <= DELETE_ASK else f"  (more than {DELETE_ASK}: asks first)"))
    for p in plan["delete"][:40]:
        print(f"          - {p}")
    print(f"  back:   {len(plan['pull'])} GPS / weather files")
    if plan["privateTrips"]:
        print(f"  kept on the laptop (private): {', '.join(plan['privateTrips'])}")
    if plan["privateOnServer"]:
        print(f"  WARNING {len(plan['privateOnServer'])} files of private trips are still on the server and visible to readers;"
              " `run --remove-private` deletes them there")
    for p in plan["skippedNames"]:
        print(f"  not sent (\\ or : in the name): {p}")
    if plan["protectedDeletes"]:
        print(f"  WARNING would delete {', '.join(plan['protectedDeletes'])} on the server (needs --yes)")
    if plan["looksEmpty"]:
        print("  WARNING the folder has no config.json and no trips but the server has files: wrong --content?")


def privacy_gate(content: Path, home: list[str]) -> bool:
    args = [sys.executable, str(HERE.parent / "mini-privacy-check" / "privacy_check.py"), "--content", str(content)]
    for h in home:
        args += ["--home", h]
    r = subprocess.run(args, capture_output=True, text=True)
    if r.returncode != 0:
        print(r.stdout)
        print("privacy check found something to fix or look at; nothing was sent. "
              "Fix it, or pass --skip-privacy after the owner said it is fine.")
        return False
    return True


def fallback_sync(content: Path, url: str, token: str, plan: dict, yes: bool) -> dict:
    """The same steps as `mini sync`, without resume or parallel uploads; used until the mini CLI is installed."""
    t0 = time.time()
    sent, failed, deleted, pulled = [], [], [], []
    for p in plan["new"] + plan["changed"]:
        data = (content / p).read_bytes()
        s, body = api("PUT", url + "api/sync/file/" + urllib.parse.quote(p), token, data,
                      {"X-Sha256": mc.sha256(content / p), "Content-Type": "application/octet-stream"})
        (sent if s == 200 else failed).append(p if s == 200 else (p, f"{s} {body[:120]!r}"))
        if s == 200 and p.startswith(LOGS) and json.loads(body).get("merged"):
            plan["pull"].append(p)  # the server merged lines: fetch the merged file back
    if (len(plan["delete"]) > DELETE_ASK or plan["protectedDeletes"]) and not yes:
        print(f"{len(plan['delete'])} files would be deleted on the server"
              + (f", including {', '.join(plan['protectedDeletes'])}" if plan["protectedDeletes"] else "")
              + "; not deleting without --yes.")
    else:
        for p in plan["delete"]:
            s, body = api("DELETE", url + "api/sync/file/" + urllib.parse.quote(p), token)
            (deleted if s == 200 else failed).append(p if s == 200 else (p, f"{s} {body[:120]!r}"))
    for p in sorted(set(plan["pull"])):
        s, body = api("GET", url + "api/sync/file/" + urllib.parse.quote(p), token)
        dest = mc.safe_rel(content, p, ("gps", "weather"))
        if dest is None:
            failed.append((p, "unsafe path from the server, not written"))
            continue
        if s == 200:
            dest.parent.mkdir(parents=True, exist_ok=True)
            tmp = dest.with_name(dest.name + ".mini-tmp")
            tmp.write_bytes(body)
            tmp.replace(dest)
            pulled.append(p)
        else:
            failed.append((p, f"{s}"))
    return {"dryRun": False, "ok": not failed, "sent": sent, "deleted": deleted, "pulled": pulled,
            "failed": [{"path": p, "error": e} for p, e in failed], "secs": round(time.time() - t0, 1),
            "via": "stand-in (mini not installed)"}


def cmd_plan(a):
    content, url = Path(a.content).resolve(), norm_url(a.url)
    plan = make_plan(content, url, token_for(url))
    print(json.dumps(plan, indent=2) if a.json else "", end="")
    if not a.json:
        print_plan(plan)


def cmd_run(a):
    content, url = Path(a.content).resolve(), norm_url(a.url)
    if not a.skip_privacy and not privacy_gate(content, a.home):
        sys.exit(1)
    token = token_for(url)
    plan = make_plan(content, url, token)
    if a.remove_private:
        plan["delete"] = sorted(set(plan["delete"]) | set(plan["privateOnServer"]))
    print_plan(plan)
    if plan["looksEmpty"]:
        sys.exit("refusing: this folder looks empty while the server has content (wrong --content?)")
    if not (plan["new"] or plan["changed"] or plan["delete"] or plan["pull"]):
        print("\nnothing to send, nothing to bring back")
        return
    if shutil.which("mini") and not os.environ.get("MINI_SYNC_STANDIN"):
        if a.remove_private:
            sys.exit("--remove-private works with the stand-in only for now; delete those files with mini first")
        argv = ["mini", "sync", "--dir", str(content), "--url", url.rstrip("/"), "--json"] + (["--yes"] if a.yes else [])
        r = subprocess.run(argv, capture_output=True, text=True, env={**os.environ, "MINI_TOKEN": token})
        try:
            rep = json.loads(r.stdout)
        except ValueError:
            sys.exit(f"mini sync failed ({r.returncode}): {r.stderr.strip()[:400]}")
        rep["via"] = "mini sync"
    else:
        rep = fallback_sync(content, url, token, plan, a.yes)
    again = make_plan(content, url, token)
    # gps/ and weather/ files the phone added to meanwhile do not count: the next sync merges them
    left = len([p for p in again["new"] + again["changed"] if not p.startswith(LOGS)])
    print(f"\nsent {len(rep.get('sent', []))}, deleted {len(rep.get('deleted', []))}, "
          f"brought back {len(rep.get('pulled', []))}, failed {len(rep.get('failed', []))} "
          f"({rep['via']}, {rep.get('secs', 0)} s)")
    for f in rep.get("failed", []):
        print(f"  FAILED {f['path']}: {f['error']}")
    print("server matches the folder" if not left else f"{left} files still differ: run again")
    sys.exit(0 if rep.get("ok") and not left else 1)


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="cmd", required=True)
    p = sub.add_parser("plan"); p.add_argument("--content", required=True); p.add_argument("--url", required=True)
    p.add_argument("--json", action="store_true"); p.set_defaults(fn=cmd_plan)
    p = sub.add_parser("run"); p.add_argument("--content", required=True); p.add_argument("--url", required=True)
    p.add_argument("--yes", action="store_true", help=f"delete more than {DELETE_ASK} files without asking")
    p.add_argument("--home", action="append", default=[], help="passed to the privacy check")
    p.add_argument("--remove-private", action="store_true", help="delete files of private trips that are still on the server")
    p.add_argument("--skip-privacy", action="store_true", help="only after the owner said the findings are fine")
    p.set_defaults(fn=cmd_run)
    a = ap.parse_args(argv)
    a.fn(a)


if __name__ == "__main__":
    main()
