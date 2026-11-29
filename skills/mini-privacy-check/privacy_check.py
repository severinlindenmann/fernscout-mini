#!/usr/bin/env python3
"""mini-privacy-check: look through a fernscout-mini content folder before it is synced.

Finds what a visitor without a sign-in would see that they should not:
  - guest-only material that ends up public (a photo marked guest on one day and used on a public day,
    a "private" trip or day, which mini does not have and shows to every reader)
  - exact home places: public days, photo positions (EXIF GPS) and track points near a home place
  - photo positions (EXIF GPS) in any photo, since the server hands out the original file
  - e-mail addresses and phone numbers in public text
  - days with no "status" (mini publishes them, fernscout treats them as drafts)
  - faces in public photos, listed for a look by a person (on-device face count, Apple Vision)

Home places come from --home LAT,LON[,RADIUS_M] or `.mini/home.json` in the content folder
({"places": [{"name": "home", "lat": .., "lon": .., "radiusM": 1000}]}). `.mini/` is never synced.

Exit code: 0 nothing to fix, 1 something to fix, 2 bad arguments. Read only, except --strip-gps.
"""
from __future__ import annotations

import argparse
import json
import os
import re
import shutil
import subprocess
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "lib"))
import mini_content as mc  # noqa: E402

EMAIL_RE = re.compile(r"[\w.+-]+@[\w-]+\.[\w.-]+")
PHONE_RE = re.compile(r"(?<![\w.])(?:(?:\+|00)\d[\d \-/]{7,}\d|0\d{2}[ \-/]?\d{3}[ \-/]?\d{2}[ \-/]?\d{2})(?!\d)")
HERE = Path(__file__).resolve().parent


def homes(content: Path, args_home: list[str]) -> list[dict]:
    out = []
    for h in args_home:
        parts = [float(x) for x in h.split(",")]
        out.append({"name": "home", "lat": parts[0], "lon": parts[1], "radiusM": parts[2] if len(parts) > 2 else 1000})
    p = content / ".mini" / "home.json"
    if p.is_file():
        out += mc.read_json(p).get("places", [])
    return out


def near_home(ll, places) -> dict | None:
    for h in places:
        if mc.distance_m(ll, (h["lat"], h["lon"])) <= float(h.get("radiusM", 1000)):
            return h
    return None


def count_faces(paths: list[Path]) -> dict[Path, int]:
    """Face counts via faces.swift. MINI_FACES_CMD replaces the command (tests)."""
    if not paths:
        return {}
    cmd = os.environ.get("MINI_FACES_CMD")
    argv = cmd.split() if cmd else ["swift", str(HERE / "faces.swift")]
    if not cmd and not shutil.which("swift"):
        return {p: -2 for p in paths}
    out: dict[Path, int] = {}
    for i in range(0, len(paths), 50):
        chunk = paths[i:i + 50]
        r = subprocess.run(argv + [str(p) for p in chunk], capture_output=True, text=True)
        for line in r.stdout.splitlines():
            n, _, path = line.partition("\t")
            try:
                out[Path(path)] = int(n)
            except ValueError:
                continue
    return out


def check(content: Path, places: list[dict], faces: bool) -> list[dict]:
    cfg, trips = mc.load(content)
    found: list[dict] = []

    def add(level, kind, where, what, fix=None, **extra):
        found.append({"level": level, "kind": kind, "where": where, "what": what, **({"fix": fix} if fix else {}), **extra})

    rel = lambda p: str(Path(p).relative_to(content))  # noqa: E731

    if not places:
        add("warn", "home", "config", "No home place given, so home positions were not checked.",
            "Add .mini/home.json or pass --home LAT,LON,RADIUS_M.")
    for h in (cfg.get("live") or {}).get("hideAround") or []:
        if "lat" in h and "lon" in h:
            add("info", "home", "config.json",
                "live.hideAround holds exact coordinates; the server keeps them and never sends them to readers.")

    # 1. guest-only material that ends up public
    uses: dict[Path, list] = {}
    for t in trips:
        if t.data.get("visibility") == "private":
            add("error", "guest-public", rel(t.path / "trip.json"),
                'Trip is "private": mini has no private level, so every signed-in reader sees it.',
                "Leave the trip out of the sync, or make it \"guest\" on purpose.")
        if t.public and not t.data.get("visibility"):
            add("info", "guest-public", rel(t.path / "trip.json"), 'Trip is public because config.json says "visibility": "public".')
        for e in t.entries:
            if e.data.get("visibility") == "private":
                add("error", "guest-public", rel(e.path), 'Day is "private": on mini that means every signed-in reader sees it.',
                    'Set "visibility": "guest" or move the day out of the folder.')
            if "status" not in e.data:
                add("warn", "draft", rel(e.path), 'Day has no "status": mini publishes it, fernscout would keep it as a draft.',
                    'Write "status": "published" or "draft".')
            if not e.published:
                continue
            for m in e.media:
                uses.setdefault(m.path, []).append(m)
    for path, ms in uses.items():
        pub = [m for m in ms if m.public]
        guest = [m for m in ms if not m.public and m.said not in (None, "public", "trip")]
        if pub and guest:
            add("error", "guest-public", rel(path),
                f"Photo is marked guest on {guest[0].entry.slug} but shown publicly on {pub[0].entry.slug}, "
                "so visitors can open it.", "Mark it guest on the public day too, or use another photo there.")

    # 2. public text: e-mail addresses, phone numbers
    for t in trips:
        texts = []
        if t.public:
            people = " ".join(str(p.get("nickname") or p.get("name") or "") for p in t.data.get("people") or [] if isinstance(p, dict))
            texts.append((rel(t.path / "trip.json"), " ".join(str(t.data.get(k) or "") for k in ("title", "tagline", "intro", "teaser")) + " " + people))
        for e in t.entries:
            if e.public and e.published:
                tr = " ".join(str(v.get("content", "")) + " " + str(v.get("title", "")) for v in (e.data.get("translations") or {}).values() if isinstance(v, dict))
                caps = " ".join(str(m.get("caption") or "") for m in e.data.get("media") or [])
                facts = [str(e.data.get(k) or "") for k in ("title", "content", "location", "transportFrom", "transportTo")]
                tags = " ".join(str(x) for x in e.data.get("tags") or [])
                texts.append((rel(e.path), " ".join(facts + [tr, caps, tags])))
        for where, text in texts:
            for mail in sorted(set(EMAIL_RE.findall(text))):
                add("error", "contact", where, f"Public text contains an e-mail address ({mail}).", "Remove it or make the day guest.")
            for phone in sorted(set(PHONE_RE.findall(text))):
                add("error", "contact", where, f"Public text contains a phone number ({phone.strip()}).", "Remove it or make the day guest.")

    # 3. home places: public days, track pieces, photo positions
    public_days = {}
    for t in trips:
        for e in t.entries:
            c = e.data.get("coordinates") or {}
            if e.public and e.published and "lat" in c and "lng" in c:
                public_days.setdefault(t.id, set()).add(e.data.get("date"))
                h = near_home((c["lat"], c["lng"]), places)
                if h:
                    add("error", "home", rel(e.path), f'Public day is placed within {float(h.get("radiusM", 1000)):g} m of "{h.get("name", "home")}".',
                        "Move the pin to the town centre or a nearby landmark, or make the day guest.")
            elif e.public and e.published:
                public_days.setdefault(t.id, set()).add(e.data.get("date"))
        track = t.path / "track.json"
        if t.public and track.is_file() and places:
            try:
                segs = mc.read_json(track).get("segments") or []
            except ValueError:
                segs = []
            hits = guest_hits = 0
            for s in segs:
                public_piece = s.get("day") in public_days.get(t.id, set())  # the server shows only these to visitors
                for pt in s.get("points") or []:
                    try:
                        near = near_home((float(pt[0]), float(pt[1])), places)
                    except (TypeError, ValueError, IndexError):
                        continue
                    if near and public_piece:
                        hits += 1
                    elif near:
                        guest_hits += 1
            if guest_hits:
                add("warn", "home", rel(track), f"{guest_hits} track points of guest days lie near a home place "
                    "(signed-in readers see them; visitors would only if those days became public).")
            if hits:
                add("error", "home", rel(track), f"{hits} public track points lie near a home place (the route starts or ends at home).",
                    "Cut the track to start at the station or airport, or make those days guest.")

    # 4. photo positions (EXIF GPS) and 5. faces
    face_candidates = []
    for path, ms in uses.items():
        public = any(m.public for m in ms)
        if path.suffix.lower() in (".jpg", ".jpeg") and path.is_file():
            g = mc.exif_gps(path)
            if g:
                h = near_home(g, places) if isinstance(g, tuple) else None
                level = "error" if public or h else "warn"
                what = "Photo has its GPS position in the file" + (f' and it is near "{h.get("name", "home")}"' if h else "")
                what += " (visitors can download the original)." if public else " (signed-in readers can download the original)."
                add(level, "exif", rel(path), what, "Run again with --strip-gps (originals are kept in .mini/originals/).",
                    position=g if isinstance(g, tuple) else None)
        if path.is_file() and mc.other_location_metadata(path):
            add("error" if public else "warn", "exif", rel(path),
                "File carries a position this tool cannot remove (video location, XMP or PNG/WebP metadata); "
                + ("visitors" if public else "signed-in readers") + " can download it.",
                "Export it again without location (Photos: Options, untick Location) and replace the file.")
        if public and ms[0].kind == "image" and path.is_file():
            face_candidates.append(path)
    # media files that no published day uses (drafts, leftovers): readers can still fetch them by name
    checked = set(uses)
    for t in trips:
        mdir = t.path / "media"
        for path in sorted(mdir.rglob("*")) if mdir.is_dir() else []:
            if not path.is_file() or path in checked or path.name.startswith("."):
                continue
            ext = path.suffix.lower()
            g = mc.exif_gps(path) if ext in (".jpg", ".jpeg") else None
            if g or mc.other_location_metadata(path):
                add("warn", "exif", rel(path), "File used by no published day still holds a position; it is synced and "
                    "signed-in readers can fetch it by name.", "Remove the file, or --strip-gps / export it without location.")
    if faces:
        reviewed = {}
        rp = content / ".mini" / "privacy-reviewed.json"
        if rp.is_file():
            reviewed = mc.read_json(rp)
        todo = [p for p in face_candidates if reviewed.get(rel(p)) != mc.sha256(p)]
        counts = count_faces(todo)
        if any(v == -2 for v in counts.values()):
            add("warn", "faces", "photos", "swift is not installed, so faces were not counted; look at the public photos yourself.")
        for p in todo:
            n = counts.get(p, -1)
            if n > 0:
                add("look", "faces", rel(p), f"Public photo shows {n} face{'s' if n > 1 else ''}: check that nobody is a stranger "
                    "who could be recognised.", "If so, mark the photo guest, crop it, or pick another. Then --reviewed <path>.", faces=n)
    return found


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--content", required=True)
    ap.add_argument("--home", action="append", default=[], metavar="LAT,LON[,RADIUS_M]")
    ap.add_argument("--no-faces", action="store_true", help="skip the face count")
    ap.add_argument("--json", action="store_true")
    ap.add_argument("--strip-gps", action="store_true", help="blank the GPS block of every flagged JPEG (original kept)")
    ap.add_argument("--reviewed", action="append", default=[], metavar="PATH",
                    help="a person looked at this photo: do not list it again until it changes")
    a = ap.parse_args(argv)
    content = Path(a.content).resolve()
    if not (content / "trips").is_dir():
        print("no trips/ folder in", content, file=sys.stderr)
        sys.exit(2)

    if a.reviewed:
        rp = content / ".mini" / "privacy-reviewed.json"
        rp.parent.mkdir(exist_ok=True)
        data = mc.read_json(rp) if rp.is_file() else {}
        for r in a.reviewed:
            p = content / r
            data[r] = mc.sha256(p)
        rp.write_text(json.dumps(data, indent=2) + "\n", "utf-8")
        print(f"marked {len(a.reviewed)} photo(s) as looked at")

    found = check(content, homes(content, a.home), not a.no_faces)

    if a.strip_gps:
        for f in [f for f in found if f["kind"] == "exif"]:
            p = content / f["where"]
            keep = content / ".mini" / "originals" / f["where"]
            keep.parent.mkdir(parents=True, exist_ok=True)
            if not keep.exists():
                shutil.copy2(p, keep)
            if mc.strip_exif_gps(p):
                print(f"stripped GPS: {f['where']} (original in .mini/originals/)", file=sys.stderr if a.json else sys.stdout)
        found = check(content, homes(content, a.home), not a.no_faces)

    if a.json:
        print(json.dumps(found, indent=2, ensure_ascii=False))
    else:
        order = {"error": 0, "look": 1, "warn": 2, "info": 3}
        for f in sorted(found, key=lambda f: (order[f["level"]], f["where"])):
            print(f"{f['level'].upper():5} {f['kind']:12} {f['where']}\n      {f['what']}" + (f"\n      fix: {f['fix']}" if f.get("fix") else ""))
        n = sum(f["level"] == "error" for f in found)
        looks = sum(f["level"] == "look" for f in found)
        print(f"\n{n} to fix, {looks} photo(s) to look at, {sum(f['level'] == 'warn' for f in found)} warning(s).")
    sys.exit(1 if any(f["level"] in ("error", "look") for f in found) else 0)


if __name__ == "__main__":
    main()
