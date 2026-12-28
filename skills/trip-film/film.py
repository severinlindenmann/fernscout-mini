#!/usr/bin/env python3
# /// script
# requires-python = ">=3.10"
# dependencies = ["playwright", "imageio-ffmpeg", "numpy", "scipy", "shapely>=2", "pyshp",
#   "pyobjc-framework-Vision; sys_platform == 'darwin'", "opencv-python-headless==4.10.0.84; sys_platform != 'darwin'"]
# ///
"""trip-film: an animated map film of a trip (globe, route drawing, vehicles, photo cards, music and sounds).

    uv run skills/trip-film/film.py make  CONTENT TRIP OUT.mp4 [--look cartoon|satellite] [--portrait]   # all in one
    uv run skills/trip-film/film.py story CONTENT TRIP FILM_DIR [--roads]     # 1. trip -> FILM_DIR/story.json + photos
    uv run skills/trip-film/film.py render FILM_DIR OUT.mp4 [--look ...]      # 2. frames -> silent OUT.mp4 + OUT.cues.json
    uv run skills/trip-film/film.py sound OUT.mp4                             # 3. music and a sound per leg -> OUT.mp4
    uv run skills/trip-film/film.py stills FILM_DIR OUT_DIR --at 2,9,20       # a few frames to look at, in seconds
    uv run skills/trip-film/film.py audio                                     # fetch the music and clips (once)

`story` uses the standard library only; render and sound need playwright, imageio-ffmpeg, numpy and scipy (uv
installs them from the header above). The map tiles come from the internet while rendering (EOX/Esri imagery,
OpenFreeMap, AWS terrain), so a film needs a connection. The player is player/player.html; the story format is in
SKILL.md.
"""
from __future__ import annotations

import argparse
import datetime
import hashlib
import json
import math
import mimetypes
import os
import platform
import re
import shutil
import subprocess
import sys
import time
import urllib.parse
import urllib.request
import zoneinfo
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent / "lib"))
import mini_content as mc  # noqa: E402

PLAYER = HERE / "player"
SOURCES = HERE / "audio-sources.json"
AUDIO = Path(os.environ.get("TRIP_FILM_AUDIO") or HERE / ".audio")
LOOKS = {"cartoon": "style=toon", "satellite": "style=satellite&polish=1"}
MODES = {  # transportMode of a day (fernscout words) -> the film's vehicle
    "plane": "plane", "flight": "plane", "fly": "plane", "car": "car", "bus": "bus", "coach": "bus", "shuttle": "bus", "taxi": "taxi", "grab": "taxi", "uber": "taxi",
    "van": "car",
    "camper": "car", "motorbike": "moto", "motorcycle": "moto", "moto": "moto", "scooter": "moto", "train": "train",
    "tram": "train", "boat": "boat", "ferry": "boat", "ship": "boat", "sail": "boat", "walk": "foot", "foot": "foot",
    "on_foot": "foot", "hike": "foot", "bike": "foot", "bicycle": "foot", "ski": "ski", "skiing": "ski", "snowboard": "ski",
}
GROUND = ("car", "bus", "taxi", "moto", "train", "boat", "foot", "ski")
ROAD = ("car", "bus", "taxi", "moto", "train")  # follow the real road (no rail router: the road is close enough)


def km(a, b):
    """Distance in km between two [lng, lat] points."""
    return mc.distance_m((a[1], a[0]), (b[1], b[0])) / 1000


# ── 1. story ─────────────────────────────────────────────────────────────────

def photo_copy(src: Path, dst: Path, size=720) -> None:
    """A small copy of a photo for the card (720 px with sips on a Mac, else the file as it is)."""
    dst.parent.mkdir(parents=True, exist_ok=True)
    if shutil.which("sips"):
        r = subprocess.run(["sips", "-Z", str(size), "-s", "format", "jpeg", str(src), "--out", str(dst)], capture_output=True)
        if r.returncode == 0:
            return
    shutil.copyfile(src, dst)


def focus(path: Path) -> dict:
    """Where the photo's subject is, so a crop keeps it: {"focus": [x, y] (0-1 from the top left), "ratio": h/w}.
    Faces first (Apple Vision on a Mac, OpenCV elsewhere), then what draws the eye (Vision's attention), else the
    upper middle. Without either library only the ratio is known (from the JPEG header)."""
    out = {"focus": [.5, .4], "ratio": jpeg_ratio(path)}
    try:
        import Vision
        from Foundation import NSURL
    except ImportError:
        Vision = None
    found = 0
    if Vision:
        def boxes(req):
            h = Vision.VNImageRequestHandler.alloc().initWithURL_options_(NSURL.fileURLWithPath_(str(path)), None)
            h.performRequests_error_([req], None)
            return req.results() or []
        faces = [(b.origin.x, 1 - b.origin.y - b.size.height, b.size.width, b.size.height)
                 for b in (r.boundingBox() for r in boxes(Vision.VNDetectFaceRectanglesRequest.alloc().init()))]
        found = len(faces)
        if not faces:
            obs = boxes(Vision.VNGenerateAttentionBasedSaliencyImageRequest.alloc().init())
            faces = [(b.origin.x, 1 - b.origin.y - b.size.height, b.size.width, b.size.height)
                     for o in obs for b in (x.boundingBox() for x in (o.salientObjects() or []))]
    else:
        try:
            import cv2
            im = cv2.imread(str(path))
            h, w = im.shape[:2]
            k = 640 / max(h, w)
            g = cv2.cvtColor(cv2.resize(im, None, fx=k, fy=k), cv2.COLOR_BGR2GRAY)
            casc = cv2.CascadeClassifier(cv2.data.haarcascades + "haarcascade_frontalface_default.xml")
            faces = [(x / k / w, y / k / h, fw / k / w, fh / k / h) for x, y, fw, fh in casc.detectMultiScale(g, 1.1, 6, minSize=(24, 24))]
            found = len(faces)
        except Exception:
            faces = []
    if faces:
        big = max(f[2] for f in faces)
        faces = [f for f in faces if f[2] >= big * .4]  # the people in the photo, not a face far behind
        x0, y0 = min(f[0] for f in faces), min(f[1] for f in faces)
        x1, y1 = max(f[0] + f[2] for f in faces), max(f[1] + f[3] for f in faces)
        out["focus"] = [round((x0 + x1) / 2, 3), round((y0 + y1) / 2, 3)]
    if found:
        out["faces"] = found
    return out


def jpeg_ratio(path: Path) -> float:
    """Height / width of a JPEG from its header (1 when it cannot be read)."""
    try:
        data = path.read_bytes()
        i = 2
        while i < len(data) - 9:
            if data[i] != 0xFF:
                i += 1
                continue
            m, n = data[i + 1], int.from_bytes(data[i + 2:i + 4], "big")
            if m in (0xC0, 0xC1, 0xC2):
                h, w = int.from_bytes(data[i + 5:i + 7], "big"), int.from_bytes(data[i + 7:i + 9], "big")
                return round(h / w, 3) if w else 1.
            i += 2 + n
    except OSError:
        pass
    return 1.


def clip_copy(src: Path, dst: Path, seconds=6) -> bool:
    """A short, silent 720p H.264 copy of a video for a gallery (needs imageio-ffmpeg; False without it)."""
    try:
        import imageio_ffmpeg
    except ImportError:
        print(f"skipping clip {src.name}: no imageio-ffmpeg (run with uv run)")
        return False
    dst.parent.mkdir(parents=True, exist_ok=True)
    r = subprocess.run([imageio_ffmpeg.get_ffmpeg_exe(), "-y", "-loglevel", "error", "-i", str(src), "-t", str(seconds), "-an",
                        "-vf", "scale='min(1280,iw)':-2", "-c:v", "libx264", "-crf", "26", "-pix_fmt", "yuv420p",
                        "-movflags", "+faststart", str(dst)], capture_output=True)
    return r.returncode == 0


def spread(items: list, n: int) -> list:
    """Up to n items, evenly spread over the list (so a gallery covers the whole stay, not its first hour)."""
    if len(items) <= n:
        return items
    return [items[round(k * (len(items) - 1) / (n - 1))] for k in range(n)] if n > 1 else items[:1]


def caption(m) -> str:
    """The photo's caption from its day, unless it is a placeholder like "Bild 3"."""
    for x in m.entry.data.get("media") or []:
        if x.get("src") == m.src:
            c = mc.str_of(x, "caption") or ""
            return "" if re.fullmatch(r"(Bild|Photo|Foto|Image) ?\d*", c.strip()) else c.strip()
    return ""


def track_legs(trip_dir: Path) -> dict:
    """GPS track segments of a trip by day: {date: [[lng, lat], ...]} (the longest segment of the day)."""
    try:
        segs = mc.read_json(trip_dir / "track.json").get("segments") or []
    except (OSError, ValueError):
        return {}
    out = {}
    for s in segs:
        pts = [[p[1], p[0]] for p in s.get("points") or [] if isinstance(p, list) and len(p) >= 2]
        if len(pts) >= 2 and s.get("day") and len(pts) > len(out.get(s["day"], [])):
            out[s["day"]] = pts
    return out


def moment(e) -> float | None:
    """When a day entry happened, as a unix time (its date, time and timezone; noon when it has no time)."""
    d = e.data
    try:
        day = datetime.date.fromisoformat(d.get("date", ""))
        hh, mm = (int(x) for x in (mc.str_of(d, "time") or "12:00").split(":")[:2])
        tz = zoneinfo.ZoneInfo(mc.str_of(d, "timezone") or "UTC")
    except (ValueError, zoneinfo.ZoneInfoNotFoundError):
        return None
    return datetime.datetime(day.year, day.month, day.day, hh, mm, tzinfo=tz).timestamp()


def gps_log(content: Path, t0: float, t1: float) -> list:
    """The phone's GPS points [unix time, lat, lng] between two times, from gps/<YYYY-MM>.jsonl (UTC months)."""
    months, d = set(), datetime.datetime.fromtimestamp(t0, datetime.timezone.utc).replace(day=1)
    while d.timestamp() <= t1:
        months.add(d.strftime("%Y-%m"))
        d = (d + datetime.timedelta(days=32)).replace(day=1)
    pts = []
    for m in sorted(months):
        f = content / "gps" / f"{m}.jsonl"
        for line in f.read_text().splitlines() if f.is_file() else []:
            try:
                p = json.loads(line)
            except ValueError:
                continue
            if isinstance(p, list) and len(p) >= 3 and t0 <= p[0] <= t1:
                pts.append(p)
    return sorted(pts)


def gps_visits(log: list, groups: list, slack=12 * 3600, near_km=10.) -> list:
    """When the phone was really at each stop: the first GPS point at its closest approach to the stop, after the
    previous stop's visit and at most `slack` after the stop's last entry (an entry's time is when it was written,
    often hours later at the hotel). None where the log never came within near_km."""
    visits, after = [], -1.
    for g in groups:
        cand = [p for p in log if p[0] > after and (not g["t1"] or p[0] <= g["t1"] + slack)]
        if not cand:
            visits.append(None)
            continue
        dist = [km([p[2], p[1]], g["pos"]) for p in cand]
        best = min(dist)
        if best > near_km:
            visits.append(None)
            continue
        k = next(k for k, d in enumerate(dist) if d <= best + .5)  # the first time it came that close
        visits.append(cand[k][0])
        after = cand[k][0]
    return visits


def gps_departures(log: list, groups: list, visits: list) -> list:
    """When the phone last left each stop before reaching the next one (so a leg leaves out the drives around a
    place where it stayed several days)."""
    out = []
    for i, (g, v) in enumerate(zip(groups, visits)):
        nxt = next((x for x in visits[i + 1:] if x), None)
        if not v:
            out.append(None)
            continue
        near = [p for p in log if v <= p[0] < (nxt or float("inf"))]
        best = min((km([p[2], p[1]], g["pos"]) for p in near), default=0)
        out.append(max((p[0] for p in near if km([p[2], p[1]], g["pos"]) <= max(1.5, best + .5)), default=v))
    return out


def gps_leg(log: list, t0: float, t1: float, a: list, b: list):
    """The route from place a to place b: the GPS points between the two visits, with the places at both ends."""
    part = [[p[2], p[1]] for p in log if t0 <= p[0] <= t1]
    return [a] + part + [b] if len(part) >= 2 else None


def build_story(content: Path, trip_id: str, out: Path, *, everything=False, ground="car", plane_km=400.,
                merge_km=None, lang=None, subtitle=None, gallery=0, pool=False) -> dict:
    """The trip in the order it happened: every day entry is a moment (its time and place); moments in a row at the
    same place (within merge_km, or with the same place name) are one stop, and the day with most photos gives its card. A leg runs between two
    stops: a flight above plane_km, else the arriving entry's transportMode (or `ground`), along the phone's GPS
    log (gps/*.jsonl) from when the phone last left the one place to when it reached the other, else the day's track.json, else a
    curve. So a day with a drive out,
    a stop and a drive back shows: drive, photos, drive, photos. Only public, published days and photos unless
    `everything`. gallery=N adds up to N more photos or clips of the place to each stop (after the card).
    pool=True also lists every photo and clip of each stop with its focus (`pool`, for the studio to choose from)."""
    cfg, trips = mc.load(content)
    trip = next((t for t in trips if t.id == trip_id), None)
    if not trip:
        raise SystemExit(f"no trip {trip_id!r} in {content / 'trips'} (there are: {', '.join(t.id for t in trips)})")
    if not (trip.public or everything):
        raise SystemExit(f"{trip_id} is not public; add --everything to film it anyway (then share the film only with guests)")
    days = []
    for e in trip.entries:
        c = e.data.get("coordinates") or {}
        if ((e.public and e.published) or everything) and isinstance(c.get("lat"), (int, float)) and isinstance(c.get("lng"), (int, float)):
            days.append((moment(e) or 0, e.data.get("date", ""), e, [c["lng"], c["lat"]]))
    days.sort(key=lambda x: (x[1], x[0]))  # by date, then time (an entry without a time counts as noon)
    if not days:
        raise SystemExit(f"{trip_id}: no day with coordinates; a film needs at least two places")
    log = gps_log(content, days[0][0] - 86400, days[-1][0] + 86400) if days[0][0] else []
    if merge_km is None:
        merge_km = 2. if log else 15.  # with a GPS log a short hop is a real move; without one only towns count
    groups = []
    for t, _, e, pos in days:
        same_name = groups and (mc.str_of(e.data, "location") or "-") == (mc.str_of(groups[-1]["days"][-1].data, "location") or "")
        if groups and (km(groups[-1]["pos"], pos) < merge_km or (same_name and km(groups[-1]["pos"], pos) < 30)):
            groups[-1]["days"].append(e)
            groups[-1]["t1"] = t
        else:
            groups.append({"pos": pos, "days": [e], "t0": t, "t1": t})
    if len(groups) < 2:
        raise SystemExit(f"{trip_id}: {len(groups)} place(s) with coordinates; a film needs at least two")
    tracks = track_legs(trip.path)
    visits = gps_visits(log, groups) if log else [None] * len(groups)
    leaves = gps_departures(log, groups, visits) if log else visits
    photos = lambda e: [m for m in e.media if m.kind == "image" and m.path.is_file() and (m.public or everything)]
    stops, legs = [], []
    for i, g in enumerate(groups):
        e = max(g["days"], key=lambda d: len(photos(d)))
        pick = photos(e)
        rel = None
        if pick:
            rel = f"photos/s{i}.jpg"
            photo_copy(pick[0].path, out / rel)
        d = e.data
        stops.append({"name": mc.str_of(d, "location") or mc.str_of(d, "title") or "", "cc": mc.str_of(d, "countryCode"),
                      "date": g["days"][0].data.get("date", ""), "lat": g["pos"][1], "lng": g["pos"][0],
                      "title": mc.str_of(d, "title") or "", "photo": rel})
        if rel:
            stops[-1]["photoFocus"] = focus(out / rel)["focus"]
        if pool:  # every photo and clip of the stop, in a size for a print, with its focus
            items = []
            for j, m in enumerate(m for day in g["days"] for m in day.media if m.path.is_file() and (m.public or everything)
                                  and m.kind in ("image", "video")):
                rel_p = f"photos/s{i}-p{j}" + (".jpg" if m.kind == "image" else ".mp4")
                if m.kind == "image":
                    photo_copy(m.path, out / rel_p, 1280)
                elif not clip_copy(m.path, out / rel_p):
                    continue
                items.append({"src": rel_p, "kind": m.kind, "caption": caption(m), "date": m.entry.data.get("date", ""),
                              "card": bool(pick and m is pick[0]), **(focus(out / rel_p) if m.kind == "image" else {})})
            stops[-1]["pool"] = items
            stops[-1]["gallery"] = spread([x for x in items if not x["card"]], gallery) if gallery else []
        elif gallery:
            more = [m for day in g["days"] for m in day.media if m.path.is_file() and (m.public or everything)
                    and m.kind in ("image", "video") and not (pick and m is pick[0])]
            items = []
            for j, m in enumerate(spread(more, gallery)):
                rel_g = f"photos/s{i}-g{j}" + (".jpg" if m.kind == "image" else ".mp4")
                if m.kind == "image":
                    photo_copy(m.path, out / rel_g, 1280)
                elif not clip_copy(m.path, out / rel_g):
                    continue
                items.append({"src": rel_g, "caption": caption(m), **(focus(out / rel_g) if m.kind == "image" else {})})
            if items:
                stops[-1]["gallery"] = items
        if i:
            prev, first = groups[i - 1], g["days"][0].data
            hop = km(prev["pos"], g["pos"])
            mode = "plane" if hop > plane_km else MODES.get(str(first.get("transportMode") or "").lower(), ground)
            if mode == "plane" and hop <= plane_km and hop < 150:
                mode = ground  # a "plane" day that ends 100 km away was a day trip from the airport
            coords = None
            if mode != "plane":
                if leaves[i - 1] and visits[i]:
                    coords = gps_leg(log, leaves[i - 1], visits[i], prev["pos"], g["pos"])
                if not coords:
                    coords = tracks.get(first.get("date"))
                    if coords and (km(coords[0], prev["pos"]) > 50 or km(coords[-1], g["pos"]) > 50):
                        coords = None  # the day's track is not this leg
            legs.append({"mode": mode, "coords": coords})
    t = trip.data
    return {"title": mc.str_of(t, "title") or trip_id, "subtitle": subtitle if subtitle is not None else mc.str_of(t, "tagline") or "",
            "lang": lang or ("en" if str(cfg.get("language", "de")).startswith("en") else "de"), "stops": stops, "legs": legs}


def osrm(a, b, cache: Path):
    """Road geometry from the public OSRM demo server; only the two place coordinates leave this computer."""
    key = f"{a[0]:.4f},{a[1]:.4f};{b[0]:.4f},{b[1]:.4f}"
    f = cache / (key.replace(";", "_") + ".json")
    if not f.exists():
        url = f"https://router.project-osrm.org/route/v1/driving/{key}?overview=full&geometries=geojson"
        with urllib.request.urlopen(urllib.request.Request(url, headers={"User-Agent": "fernscout-mini trip-film"}), timeout=30) as r:
            f.write_bytes(r.read())
    data = json.loads(f.read_text())
    return data["routes"][0]["geometry"]["coordinates"] if data.get("routes") else None


def add_roads(story: dict, out: Path) -> dict:
    """Car, motorbike and train legs without a GPS track follow the real road (no rail router: the road is close
    enough for a film). Boats and walks keep the player's soft curve, planes the great circle."""
    cache = out / "routes"
    cache.mkdir(exist_ok=True)
    for i, leg in enumerate(story["legs"]):
        if leg.get("coords") or leg["mode"] not in ROAD:
            continue
        a, b = story["stops"][i], story["stops"][i + 1]
        try:
            leg["coords"] = osrm(a.get("at") or [a["lng"], a["lat"]], [b["lng"], b["lat"]], cache)
        except Exception as e:  # no route: the player draws its curve
            print(f"no road for leg {i + 1} ({leg['mode']}): {e}")
    return story


def curve(a, b, n=48, bend=.12):
    """The player's soft bend for a ground leg without a real way (same as curve() in player.html)."""
    m = [(a[0] + b[0]) / 2 - (b[1] - a[1]) * bend, (a[1] + b[1]) / 2 + (b[0] - a[0]) * bend]
    L = lambda x, y, t: x + (y - x) * t
    return [[L(L(a[0], m[0], t), L(m[0], b[0], t), t), L(L(a[1], m[1], t), L(m[1], b[1], t), t)] for t in (i / n for i in range(n + 1))]


def leg_ends(story: dict, i: int):
    a, b = story["stops"][i], story["stops"][i + 1]
    return a.get("at") or [a["lng"], a["lat"]], [b["lng"], b["lat"]]


def osrm_ferries(a, b, cache: Path):
    """Like osrm(), with the ferries on the way: (coords, [[from, to], ...] as fractions of the length) or None.
    The router knows a ferry from a bridge; the coarse coastline of a world map does not."""
    key = f"{a[0]:.4f},{a[1]:.4f};{b[0]:.4f},{b[1]:.4f}"
    f = cache / (key.replace(";", "_") + "_steps.json")
    if not f.exists():
        cache.mkdir(parents=True, exist_ok=True)
        url = f"https://router.project-osrm.org/route/v1/driving/{key}?overview=false&steps=true&geometries=geojson"
        with urllib.request.urlopen(urllib.request.Request(url, headers={"User-Agent": "fernscout-mini trip-film"}), timeout=30) as r:
            f.write_bytes(r.read())
    data = json.loads(f.read_text())
    if not data.get("routes"):
        return None
    coords, parts = [], []
    for leg in data["routes"][0]["legs"]:
        for st in leg["steps"]:
            g = st["geometry"]["coordinates"]
            if coords and g and coords[-1] == g[0]:
                g = g[1:]
            parts.append((len(coords), len(coords) + len(g), st.get("mode") == "ferry"))
            coords += g
    if len(coords) < 2:
        return None
    cum = [0.0]
    for p, q in zip(coords, coords[1:]):
        cum.append(cum[-1] + km(p, q))
    tot = cum[-1] or 1e-9
    ferries = []
    for i, j, ferry in parts:
        if ferry and j > i:
            f0, f1 = cum[max(i - 1, 0)] / tot, cum[j - 1] / tot
            if ferries and f0 - ferries[-1][1] < .01:
                ferries[-1][1] = f1
            else:
                ferries.append([f0, f1])
    return coords, [[round(x, 4), round(y, 4)] for x, y in ferries]


def fractions(parts):
    """[(coords, vehicle or None), ...] joined into one line, and the stretches with a vehicle as fractions."""
    coords, marks = [], []
    for c, v in parts:
        c = c[1:] if coords and c and c[0] == coords[-1] else c
        marks.append((len(coords), len(coords) + len(c), v))
        coords += c
    cum = [0.0]
    for p, q in zip(coords, coords[1:]):
        cum.append(cum[-1] + km(p, q))
    tot = cum[-1] or 1e-9
    out = [[round(cum[max(i - 1, 0)] / tot, 4), round(cum[j - 1] / tot, 4), v] for i, j, v in marks if v and j > i]
    return coords, [x for x in out if x[1] - x[0] >= .02]


def prepare_legs(story: dict, film_dir: Path, quiet=False) -> dict:
    """What the player draws, made right before a render (story.json itself stays as it is). Each ground leg gets a
    real way and its `surface`, the stretches where the vehicle changes ([from, to, vehicle] as fractions):
      - car, motorbike and train without a track follow the road (a train used to get a free curve that cut 386 km
        across the sea, PER-278); a ferry on that road is a boat;
      - a boat without a track sails over water (geo.water_route) and drives the bit to the water when a stop lies
        inland; two places on different water get the road (car) with its ferries;
      - a GPS track that crosses open water is a boat there (a long, offshore stretch, so no bridge or coastline);
      - a walk or ski leg keeps the soft curve.
    Offline or without the land/water map it works as before and says so."""
    story = json.loads(json.dumps(story))
    say = (lambda *_: None) if quiet else print
    cache = film_dir / "routes"
    try:
        import geo
        m = geo.Map()
    except Exception as e:  # no shapely/pyshp or offline
        say(f"no land/water map ({e}): boats sail the soft curve, ferries on GPS tracks are not found")
        m = None

    def road(a, b):
        try:
            return osrm_ferries(a, b, cache)
        except Exception as e:
            say(f"no road from {a} to {b}: {e}")
            return None
    for i, leg in enumerate(story["legs"]):
        mode = leg["mode"]
        if mode == "plane":
            continue
        A, B = leg_ends(story, i)
        here = f"leg {i + 1} {story['stops'][i]['name']} -> {story['stops'][i + 1]['name']} ({mode})"
        if leg.get("coords"):  # a GPS track (or a hand-drawn way)
            leg["way"] = "track"
            if m and mode != "boat":
                leg["surface"] = geo.surface(m, leg["coords"], mode, gps=True)
        elif mode in ROAD:
            r = road(A, B)
            if r:
                coords, fer = r
                leg["way"] = "road"
                parts = [(coords, None)]
                # the road ends at the shore but the stop is out on the water (a night on a boat in a bay): sail there
                for end, near, first in ((B, coords[-1], False), (A, coords[0], True)):
                    if m and km(end, near) > 1.5 and m.wet([end])[0][0]:
                        w = m.water_route(near, end) if not first else m.water_route(end, near)
                        if w:
                            parts.insert(0 if first else len(parts), ([end] + w[0] if first else w[0] + [end], "boat"))
                if len(parts) == 1:
                    leg["coords"], leg["surface"] = coords, [[f0, f1, "boat"] for f0, f1 in fer]
                else:  # the ferries move with the added water part
                    n0 = sum(km(p, q) for p, q in zip(parts[0][0], parts[0][0][1:])) if parts[0][1] else 0
                    leg["coords"], sur = fractions(parts)
                    tot = sum(km(p, q) for p, q in zip(leg["coords"], leg["coords"][1:])) or 1e-9
                    rk = sum(km(p, q) for p, q in zip(coords, coords[1:]))
                    sur += [[round((n0 + f0 * rk) / tot, 4), round((n0 + f1 * rk) / tot, 4), "boat"] for f0, f1 in fer]
                    leg["surface"] = sorted(sur)
        elif mode == "boat" and m:
            w = m.water_route(A, B)
            way = w and sum(km(p, q) for p, q in zip(w[0], w[0][1:]))
            # mostly by road with a bit of water on the way (two lakes, or a place far inland): the road is the way
            land_km = (w[1] if w and w[1] > 5 else 0) + (w[2] if w and w[2] > 5 else 0)
            if w and way <= 4 * km(A, B) + 8 and land_km < way:
                pts, s_km, g_km = w
                # a stop up to 2.6 km from the water of the coarse world map is a harbour in a fjord the map lacks:
                # the boat goes straight there; farther inland it drives to the water first
                head = (road(A, pts[0]) or ([A, pts[0]], []))[0] if s_km > 2.6 else [A]
                tail = (road(pts[-1], B) or ([pts[-1], B], []))[0] if g_km > 2.6 else [B]
                leg["way"] = "water"
                leg["coords"], leg["surface"] = fractions([(head, "car" if s_km > 2.6 else None), (pts, None),
                                                           (tail, "car" if g_km > 2.6 else None)])
            else:
                r = road(A, B)
                if r:  # not on the same water (two lakes): by road, with any ferry on it
                    leg["coords"], fer = r
                    leg["way"] = "road"
                    cuts = [0.0] + [x for f in fer for x in f] + [1.0]
                    leg["surface"] = [[cuts[k], cuts[k + 1], "car"] for k in range(0, len(cuts), 2) if cuts[k + 1] - cuts[k] >= .02]
                    say(f"{here}: no way over water, it drives (and takes any ferry)")
        for f0, f1, v in leg.get("surface") or []:
            say(f"{here}: {v} from {f0:.0%} to {f1:.0%} of the way")
    return story


def leg_problems(story: dict, m) -> tuple[list[str], list[str]]:
    """After prepare_legs: (problems, hints). A problem is a land vehicle on open water or a boat far over land
    with no change of vehicle there, or a plane for a short hop. A hint is a day whose title names another vehicle
    (often a day trip at the stop, so a person looks at it)."""
    import geo
    words = {"boat": r"boot|schiff|fähre|faehre|raddampfer|regatta|segel|kreuzfahrt|cruise|ferry|kajak|kanu|paddle|ship|boat|sail",
             "train": r"\bzug\b|bahn\b|train|shinkansen", "ski": r"\bski|piste|snowboard|langlauf", "foot": r"wander|hike|trek|zu fuss|walk",
             "bus": r"\bbus\b|\bbusse?\b|shuttle", "taxi": r"\btaxi|\bgrab\b|\buber\b"}
    probs, hints = [], []
    for i, leg in enumerate(story["legs"]):
        a, b = story["stops"][i], story["stops"][i + 1]
        name = f"leg {i + 1} {a['name']} -> {b['name']} ({leg['mode']})"
        A, B = leg_ends(story, i)
        if leg["mode"] == "plane":
            if km(A, B) < 80:
                probs.append(f"{name}: a flight of {km(A, B):.0f} km")
        else:
            if leg.get("way") == "road":
                continue  # the router knows bridges and ferries better than the coarse coastline
            samples, dry, total = m.stretches(leg.get("coords") or curve(A, B))
            ch = leg.get("surface") or []
            at = lambda f: next((v for f0, f1, v in ch if f0 - .01 <= f <= f1 + .01), leg["mode"])
            for i0, i1, w in geo.runs([x[2] for x in samples]):
                along = samples[i1][1] - samples[i0][1]
                mid = (samples[i0][0] + samples[i1][0]) / 2
                if along < 4 or w == (at(mid) == "boat"):
                    continue
                idx = range(i0, i1 + 1, max(1, (i1 - i0) // 24))
                if max(m.shore_km(dry, samples[k][3], w) for k in idx) < 1.5:
                    continue  # a bridge, a coast road or the coarse coastline
                probs.append(f"{name}: {along:.0f} km over {'water' if w else 'land'} at {mid:.0%} of the way")
        text = f"{b.get('title', '')}".lower()
        for v, rx in words.items():
            if re.search(rx, text) and v != leg["mode"] and not any(x[2] == v for x in leg.get("surface") or []):
                hints.append(f"{name}: the day \"{b.get('title')}\" sounds like {v}")
    return probs, hints


def cmd_check(a) -> None:
    import geo
    m = geo.Map()
    bad = 0
    for d in a.film_dirs:
        d = Path(d)
        if not (d / "story.json").is_file():
            continue
        story = prepare_legs(json.loads((d / "story.json").read_text()), d, quiet=True)
        probs, hints = leg_problems(story, m)
        bad += len(probs)
        for p in probs:
            print(f"{d.name}: PROBLEM {p}")
        for p in hints if a.hints else []:
            print(f"{d.name}: hint {p}")
        if a.surface:
            for i, leg in enumerate(story["legs"]):
                for f0, f1, v in leg.get("surface") or []:
                    print(f"{d.name}: leg {i + 1} ({leg['mode']}) is a {v} from {f0:.0%} to {f1:.0%}")
    print(f"{bad} problems" if bad else "every vehicle is on its ground")
    if bad and a.strict:
        raise SystemExit(1)


def check_story(story: dict, film_dir: Path) -> list[str]:
    """Problems that would break the player, in plain words (empty when fine)."""
    bad = []
    stops, legs = story.get("stops") or [], story.get("legs") or []
    if len(stops) < 2:
        bad.append("a film needs at least two stops")
    if len(legs) != len(stops) - 1:
        bad.append(f"{len(stops)} stops need {max(len(stops) - 1, 0)} legs, there are {len(legs)}")
    for i, s in enumerate(stops):
        if not all(isinstance(s.get(k), (int, float)) for k in ("lat", "lng")):
            bad.append(f"stop {i + 1} ({s.get('name')}) has no lat/lng")
        if not str(s.get("date", "")).count("-") == 2:
            bad.append(f"stop {i + 1} ({s.get('name')}) has no date (YYYY-MM-DD)")
        if s.get("photo") and not (film_dir / s["photo"]).is_file():
            bad.append(f"stop {i + 1} ({s.get('name')}): photo {s['photo']} is missing")
    for i, leg in enumerate(legs):
        if leg.get("mode") not in ("plane",) + GROUND:
            bad.append(f"leg {i + 1}: mode {leg.get('mode')!r} is not plane, {', '.join(GROUND)}")
    return bad


def describe(story: dict) -> str:
    lines = [f"{story['title']} - {story.get('subtitle', '')}"]
    for i, s in enumerate(story["stops"]):
        if i:
            leg = story["legs"][i - 1]
            a = story["stops"][i - 1]
            d = km([a["lng"], a["lat"]], [s["lng"], s["lat"]])
            lines.append(f"     {leg['mode']:<5} {d:6.0f} km{'  (road/track)' if leg.get('coords') else ''}")
        lines.append(f"  {i + 1:>2}. {s['date']}  {s['name']} ({s.get('cc') or '-'})  {'photo' if s.get('photo') else 'no photo'}{' +' + str(len(s['gallery'])) if s.get('gallery') else ''}  {s.get('title', '')}")
    return "\n".join(lines)


def cmd_story(a) -> Path:
    out = Path(a.film_dir)
    out.mkdir(parents=True, exist_ok=True)
    story = build_story(Path(a.content), a.trip, out, everything=a.everything, ground=a.ground, plane_km=a.plane_km, merge_km=a.merge_km,
                        lang=a.lang, subtitle=a.subtitle, gallery=getattr(a, "gallery", None) or 0)
    if a.roads:
        add_roads(story, out)
    (out / "story.json").write_text(json.dumps(story, ensure_ascii=False, indent=1))
    print(describe(story))
    print(f"-> {out / 'story.json'}  (fix names, modes or a missed airport there, then render)")
    return out


# ── 2. render ────────────────────────────────────────────────────────────────

def chrome() -> str | None:
    """A Chromium for the renderer: TRIP_FILM_CHROME, else the newest one Playwright downloaded, else Playwright's own."""
    if os.environ.get("TRIP_FILM_CHROME"):
        return os.environ["TRIP_FILM_CHROME"]
    cache = Path.home() / ("Library/Caches/ms-playwright" if platform.system() == "Darwin" else ".cache/ms-playwright")
    found = sorted(cache.glob("chromium-*/chrome-mac*/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing")) + \
        sorted(cache.glob("chromium-*/chrome-linux*/chrome"))
    return str(found[-1]) if found else None


def auto_zoom(story: dict) -> float:
    """How close the camera goes at a stop: closer for a trip of short hops, further for country hopping."""
    st = story["stops"]
    hops = sorted(km([a["lng"], a["lat"]], [b["lng"], b["lat"]]) for a, b, leg in zip(st, st[1:], story["legs"]) if leg["mode"] != "plane")
    mid = hops[len(hops) // 2] if hops else 1000
    return 11.0 if mid < 60 else 10.0 if mid < 250 else 8.6


def url_path(part: str) -> str:
    """A file path from the path part of a URL: without the query, percent-decoded (a photo named hội_an.jpg is asked
    for as h%E1%BB%99i_an.jpg; looked up undecoded it was a 404 and the card showed an empty frame, PER-141)."""
    return urllib.parse.unquote(part.split("?")[0].split("#")[0])


class Player:
    """player.html with a story folder in a headless Chromium; seek(t) draws the frame at t seconds."""

    def __init__(self, film_dir: Path, look: str, size: str, zoom: float | None, scale: float, ui: float | None = None):
        from playwright.sync_api import sync_playwright
        self.film_dir = film_dir
        story = json.loads((film_dir / "story.json").read_text())
        bad = check_story(story, film_dir)
        if bad:
            raise SystemExit("story.json: " + "; ".join(bad))
        story = prepare_legs(story, film_dir)
        self.story_bytes = json.dumps(story, ensure_ascii=False).encode()
        w, h = map(int, size.split("x"))
        # ui: how much bigger text, pills and cards are drawn; the page is laid out at size/ui and taken at ui x the
        # pixels, so the film keeps its size and the map stays sharp. Phones show films small: 1.5 on 9:16, 1.25 on 16:9.
        ui = ui or (1.5 if h > w else 1.25)
        w, h = round(w / ui), round(h / ui)
        scale *= ui
        self.pw = sync_playwright().start()
        args = ["--use-mock-keychain", "--password-store=basic", "--enable-gpu", "--ignore-gpu-blocklist"]
        if platform.system() == "Darwin":
            args.append("--use-angle=metal")
        self.browser = self.pw.chromium.launch(executable_path=chrome(), args=args)
        self.page = self.browser.new_page(viewport={"width": w, "height": h}, device_scale_factor=scale)
        self.page.on("console", lambda m: m.type == "error" and print("page:", m.text[:200]))
        self.page.on("requestfailed", lambda r: "ABORTED" not in (r.failure or "") and print("failed:", r.url[:90], r.failure))
        self.page.route("http://film.local/**", self.serve)
        zoom = zoom or auto_zoom(story)
        self.page.goto(f"http://film.local/player.html?{LOOKS[look]}&zoom={zoom}")
        self.info = self.page.evaluate("window.ready")
        self.info["zoom"] = zoom

    def serve(self, route):
        path = url_path(route.request.url.split("film.local/", 1)[1])
        if path == "story.json":
            return route.fulfill(body=self.story_bytes, content_type="application/json")
        f = (PLAYER / path) if (PLAYER / path).is_file() and path != "story.json" else self.film_dir / path
        if ".." in path or not f.is_file():
            return route.fulfill(status=404)
        route.fulfill(body=f.read_bytes(), content_type=mimetypes.guess_type(f.name)[0] or "application/octet-stream")

    def cues(self) -> dict:
        return self.page.evaluate("window.cues()")

    def frame(self, t: float, **kw) -> bytes:
        self.page.evaluate(f"window.seek({t})")
        return self.page.screenshot(**kw)

    def close(self):
        self.browser.close()
        self.pw.stop()


def size_of(a) -> str:
    if a.size:
        return a.size
    return "1080x1920" if a.portrait else "1920x1080"


def cmd_render(a) -> Path:
    import imageio_ffmpeg
    out = Path(a.out)
    out.parent.mkdir(parents=True, exist_ok=True)
    p = Player(Path(a.film_dir), a.look, size_of(a), a.zoom, a.scale, a.ui)
    cues = p.cues()
    out.with_suffix(".cues.json").write_text(json.dumps(cues, indent=1))
    n = int(p.info["duration"] * a.fps)
    print(f"{a.look}, {p.info['width']}x{p.info['height']} x{a.scale}, {p.info['duration']:.1f} s = {n} frames, zoom {p.info['zoom']}", flush=True)
    ff = subprocess.Popen([imageio_ffmpeg.get_ffmpeg_exe(), "-y", "-loglevel", "error", "-f", "image2pipe", "-framerate", str(a.fps),
                           "-i", "-", "-c:v", "libx264", "-preset", "slow", "-crf", str(a.crf), "-pix_fmt", "yuv420p",
                           "-movflags", "+faststart", str(out)], stdin=subprocess.PIPE)
    start = time.time()
    for i in range(n):
        ff.stdin.write(p.frame(i / a.fps, type="jpeg", quality=93))
        if i % 30 == 0:
            print(f"frame {i}/{n}  {time.time() - start:.0f} s", flush=True)
    ff.stdin.close()
    ff.wait()
    p.close()
    print(f"wrote {out} ({out.stat().st_size / 1e6:.1f} MB, {time.time() - start:.0f} s to render)")
    return out


def cmd_stills(a) -> None:
    out = Path(a.out_dir)
    out.mkdir(parents=True, exist_ok=True)
    p = Player(Path(a.film_dir), a.look, size_of(a), a.zoom, 1, a.ui)
    print(f"film is {p.info['duration']:.1f} s long")
    for t in [float(x) for x in a.at.split(",")]:
        f = out / f"{a.look}-{t:05.1f}s.jpg"
        f.write_bytes(p.frame(t, type="jpeg", quality=88))
        print("wrote", f)
    p.close()


def cmd_web(a) -> Path:
    """A copy for the web: H.264 at a quality where the picture stays the same to the eye (VMAF about 95, PER-278).
    A moving map is full of fine lines; a fixed low bitrate (2.2 Mbit/s gave VMAF 71) turns roads and text to mush."""
    import imageio_ffmpeg
    src = Path(a.film)
    out = Path(a.out) if a.out else src.with_name(src.stem + "-web.mp4")
    tune = a.tune or ("animation" if "cartoon" in src.name or a.cartoon else "film")
    subprocess.run([imageio_ffmpeg.get_ffmpeg_exe(), "-y", "-loglevel", "error", "-i", str(src), "-c:v", "libx264", "-preset", "slow",
                    "-tune", tune, "-crf", str(a.crf), "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "128k", "-movflags", "+faststart",
                    str(out)], check=True)
    print(f"wrote {out} ({out.stat().st_size / 1e6:.1f} MB, crf {a.crf}, tune {tune})")
    return out


# ── 3. sound ─────────────────────────────────────────────────────────────────

def cmd_audio(_=None) -> Path:
    """Download the music and sound clips of audio-sources.json into the audio folder (checked by their sha256)."""
    AUDIO.mkdir(parents=True, exist_ok=True)
    for name, src in json.loads(SOURCES.read_text())["files"].items():
        f = AUDIO / name
        if f.is_file() and hashlib.sha256(f.read_bytes()).hexdigest() == src["sha256"]:
            continue
        print("fetching", name, "...", flush=True)
        req = urllib.request.Request(src["url"], headers={"User-Agent": "fernscout-mini trip-film"})
        with urllib.request.urlopen(req, timeout=120) as r:
            data = r.read()
        if hashlib.sha256(data).hexdigest() != src["sha256"]:
            raise SystemExit(f"{name}: the download from {src['url']} is not the expected file (sha256 differs)")
        f.write_bytes(data)
    return AUDIO


def cmd_sound(a) -> Path:
    import imageio_ffmpeg
    import numpy as np
    from scipy.signal import butter, sosfilt, sosfilt_zi

    film = Path(a.film)
    cues = json.loads(Path(a.cues or film.with_suffix(".cues.json")).read_text())
    cmd_audio()
    SR, FF = 48000, imageio_ffmpeg.get_ffmpeg_exe()
    rng = np.random.default_rng(7)
    toon = cues["style"] == "toon"
    music_file = a.music or ("music-Carefree.mp3" if toon else "music-Inspired.mp3")
    N = int((cues["duration"] + .5) * SR)
    mix = np.zeros((N, 2), np.float32)

    def load(name, start=0., dur=None):
        path = name if os.sep in str(name) else AUDIO / name
        cmd = [FF, "-loglevel", "error", "-ss", str(start)] + (["-t", str(dur)] if dur else []) + \
              ["-i", str(path), "-ac", "2", "-ar", str(SR), "-f", "f32le", "-"]
        return np.frombuffer(subprocess.run(cmd, capture_output=True, check=True).stdout, np.float32).reshape(-1, 2).copy()

    def norm(x, db):  # bring a clip to a loudness (RMS in dB)
        return x * (10 ** (db / 20) / (np.sqrt(np.mean(x ** 2)) + 1e-9))

    def fade(x, fin=.05, fout=.3):
        n = len(x)
        i, o = min(n, int(fin * SR)), min(n, int(fout * SR))
        env = np.ones(n, np.float32)
        if i:
            env[:i] = np.linspace(0, 1, i)
        if o:
            env[n - o:] = np.minimum(env[n - o:], np.linspace(1, 0, o))
        return x * env[:, None]

    def put(x, t, gain=1.):
        s = int(t * SR)
        if s < 0:
            x, s = x[-s:], 0
        e = min(N, s + len(x))
        if e > s:
            mix[s:e] += x[:e - s] * gain

    def sweep_noise(dur, f0, f1, env, color=1.):  # noise through a low-pass whose cutoff glides from f0 to f1
        n = int(dur * SR)
        x = rng.standard_normal(n).astype(np.float32)
        if color:
            x = np.cumsum(x) * .02 * color + x * (1 - color * .7)  # a bit darker than white noise
        out, block, zi = np.zeros(n, np.float32), 480, None
        for b in range(0, n, block):
            sos = butter(2, min(f0 + (f1 - f0) * (b / n), SR / 2 - 100), fs=SR, output="sos")
            if zi is None:
                zi = sosfilt_zi(sos) * 0
            out[b:b + block], zi = sosfilt(sos, x[b:b + block], zi=zi)
        out *= env(np.linspace(0, 1, n)).astype(np.float32)
        return np.stack([out, np.roll(out, 90)], 1)  # a little width

    def takeoff(dur):
        x = sweep_noise(dur, 250, 2600, lambda u: np.minimum(u / .18, 1) * (1 - .55 * u))
        t = np.arange(len(x)) / SR
        whine = np.sin(2 * np.pi * (700 * t + 500 * t ** 2 / dur)) * .06 * np.minimum(t / .3, 1) * (1 - t / dur)
        return norm(x, -20) + whine[:, None].astype(np.float32)

    def landing(dur):
        x = norm(sweep_noise(dur, 2200, 300, lambda u: np.sin(np.pi * np.minimum(u * 1.2, 1)) ** .7), -22)
        t = np.arange(int(.25 * SR)) / SR  # the wheels touch down
        x[len(x) - len(t):] += (np.sin(2 * np.pi * 70 * t) * np.exp(-t * 22) * .25).astype(np.float32)[:, None]
        return x

    def water(dur):
        x = sweep_noise(dur, 700, 700, lambda u: .6 + .4 * np.sin(2 * np.pi * u * dur * .45) ** 2, color=.6)
        return fade(norm(x, -27), .4, .6)

    def pop(soft=False):
        t = np.arange(int(.12 * SR)) / SR
        if soft:  # satellite: a soft camera-like tick
            x = rng.standard_normal(len(t)) * np.exp(-t * 90) * .5 + np.sin(2 * np.pi * 1800 * t) * np.exp(-t * 60) * .2
        else:  # cartoon: a bubbly rising pop
            x = np.sin(2 * np.pi * (420 * t + 2600 * t ** 2)) * np.exp(-t * 30)
        return np.stack([x, x], 1).astype(np.float32) * (.18 if soft else .32)

    # the clips (audio-sources.json); start points picked from their loudness curves
    vespa_run, vespa_rev = norm(load("vespa.ogg", 4, 12), -24), norm(load("vespa.ogg", 33, 1.3), -21)
    car_run = norm(load("car.opus", 7, 14), -25)
    train_run = norm(load("train.ogg", 17, 14), -24)
    horn = norm(load("horn.ogg", 3.2, 2.6), -24)
    chime = norm(load("chime.ogg"), -23)

    def run(clip, dur):  # an engine loop as long as the leg (clips are 12-14 s; longer legs repeat them)
        n = int(dur * SR)
        return np.tile(clip, (n // len(clip) + 1, 1))[:n]

    duck = np.ones(N, np.float32)  # the music steps back a little while something moves
    for e in cues["events"]:
        t0, dur = e["t0"], e["dur"]
        if e["kind"] == "intro":
            put(norm(sweep_noise(dur * .6, 300, 1800, lambda u: np.sin(np.pi * u) ** 2), -27), t0 + dur * .4)  # the dive
        elif e["kind"] == "stop" and e.get("photo"):
            put(pop(soft=not toon), t0 + (e.get("card") or dur) * .1)
            for j in range(e.get("gallery") or 0):  # a softer pop for every gallery print
                put(pop(soft=True), t0 + e["card"] + .15 + j * e["gallery_step"] + .1, .8)
        elif e["kind"] == "leg":
            s, n = int(t0 * SR), int(dur * SR)
            duck[s:s + n] = np.minimum(duck[s:s + n], .72)
            m = e["mode"]
            if m == "plane":
                put(chime, t0 - 1.0, .9)
                put(takeoff(min(2.4, dur * .75)), t0)
                put(landing(1.5), t0 + dur - 1.35)
            elif m == "moto":
                put(vespa_rev, t0 - .1, .9)
                put(fade(run(vespa_run, dur + .3), .3, .5), t0 + .3)
            elif m in ("car", "bus", "taxi", "foot"):
                put(fade(run(car_run, dur + .3), .25, .5), t0)
            elif m == "train":
                put(fade(run(train_run, dur + .3), .35, .6), t0)
            elif m == "boat":
                put(fade(horn, .05, 1.2), t0 - .5)
                put(water(dur + .3), t0)
        elif e["kind"] == "outro" and toon:
            for i in range(cues.get("bubbles", 0)):
                put(pop(), t0 + dur * (.35 + i * .03) + .05, .7)

    # music under everything: fades in and out, ducked during legs (smoothed so it breathes, not jumps)
    plan = music_plan(cues, json.loads(Path(a.story).read_text()), Path(getattr(a, "music_dir", None) or AUDIO)) if getattr(a, "story", None) else []
    if any(f for _, _, f in plan):
        music = region_music(plan, music_file, N, SR, load, norm, fade)
        print("music by region: " + ", ".join(f"{Path(f).stem if f else 'main'} {t0:.0f}s" for t0, _, f in plan))
    else:
        music = norm(load(music_file, 0, cues["duration"] + .5), -21)[:N]
    music = fade(music, 1.5, 3.5)
    k = int(.4 * SR)
    duck = np.convolve(duck, np.ones(k) / k, mode="same").astype(np.float32)
    mix[:len(music)] += music * duck[:len(music), None]
    mix = np.tanh(mix * 1.1) / 1.1  # soft limit, no clipping

    out = Path(a.out) if a.out else film
    tmp = out.with_name(out.stem + ".sound-tmp.mp4")
    subprocess.run([FF, "-y", "-loglevel", "error", "-i", str(film), "-f", "f32le", "-ar", str(SR), "-ac", "2", "-i", "-",
                    "-map", "0:v", "-map", "1:a", "-c:v", "copy", "-af", "loudnorm=I=-16:TP=-1.5:LRA=11", "-c:a", "aac",
                    "-b:a", "192k", "-ar", str(SR), "-shortest", "-movflags", "+faststart", str(tmp)],
                   input=mix.astype(np.float32).tobytes(), check=True)
    tmp.replace(out)
    legs = sum(e["kind"] == "leg" for e in cues["events"])
    print(f"wrote {out} with sound: music {Path(music_file).name}, {legs} legs")
    return out


def cmd_studio(a) -> None:
    """The film studio for one trip: a proposal to adjust in the browser, then Generate (see studio.py)."""
    import studio
    film_dir = Path(a.film_dir)
    saved = film_dir / "studio.json"
    if saved.is_file() and not a.fresh:
        state = json.loads(saved.read_text())
        print(f"going on with {saved} (--fresh starts from a new proposal)")
    else:
        film_dir.mkdir(parents=True, exist_ok=True)
        print("making the proposal (photos, faces, routes) ...", flush=True)
        story = build_story(Path(a.content), a.trip, film_dir, everything=a.everything, ground=a.ground, plane_km=a.plane_km,
                            merge_km=a.merge_km, lang=a.lang, subtitle=a.subtitle, gallery=a.gallery, pool=True)
        if a.roads:
            add_roads(story, film_dir)
        state = studio.proposal(story, gallery=a.gallery)
        print(describe(studio.compose(state)))
    studio.serve(film_dir, state, port=a.port, link_host=a.link_host)


REGIONS = HERE / "music-regions.json"


def music_region(stop: dict) -> str | None:
    """The music region of a stop: its own "music", else by country (Hawaii is its own region)."""
    if stop.get("music"):
        return stop["music"]
    cc = (stop.get("cc") or "").upper()
    if cc == "US" and stop.get("lng", 0) < -150:
        cc = "US-HI"
    return next((r for r, v in json.loads(REGIONS.read_text())["regions"].items() if cc in v["cc"]), None)


def music_plan(cues: dict, story: dict, music_dir: Path) -> list:
    """[(t0, t1, music file or None)] over the film: a region holds from its first stop, and the change happens in the
    middle of the leg that goes there (the crossfade runs under the vehicle, not under a photo card)."""
    ev, stops = cues["events"], story["stops"]
    st = [e for e in ev if e["kind"] == "stop"]
    if len(st) != len(stops):
        print(f"music by region skipped: {len(st)} stops in the cues, {len(stops)} in the story")
        return []
    legs = [e for e in ev if e["kind"] == "leg"]
    def file(s):
        r = music_region(s)
        f = music_dir / f"music-{r}.mp3" if r else None
        return str(f) if f and f.is_file() else None
    plan, cur, t0 = [], file(stops[0]), 0.
    for i in range(1, len(stops)):
        f = file(stops[i])
        if f != cur:
            cut = legs[i - 1]["t0"] + legs[i - 1]["dur"] / 2
            plan.append((t0, cut, cur))
            cur, t0 = f, cut
    plan.append((t0, cues["duration"] + .5, cur))
    return plan


def trim_quiet(x, SR, db=-40.):
    """Cut the quiet lead-in and tail off a piece (generated music often has a second or two), so a loop has no gap."""
    import numpy as np
    w = int(.05 * SR)
    lvl = np.sqrt(np.convolve((x ** 2).mean(1), np.ones(w) / w, mode="same"))
    loud = np.flatnonzero(lvl > 10 ** (db / 20))
    return x[loud[0]:loud[-1] + 1] if len(loud) else x


def loop(clip, n, SR, xf=1.2):
    """n samples of a piece played again and again, each repeat crossfading into the next over xf seconds."""
    import numpy as np
    k = min(int(xf * SR), len(clip) // 3)
    out = np.zeros((n + len(clip), 2), np.float32)
    ramp = np.linspace(0, 1, k, dtype=np.float32)[:, None]
    body = clip.copy()
    body[:k] *= ramp
    body[-k:] *= ramp[::-1]
    pos, step = 0, len(clip) - k
    while pos < n:
        out[pos:pos + len(clip)] += body if pos else np.concatenate([clip[:k], body[k:]])
        pos += step
    return out[:n]


def region_music(plan, main, N, SR, load, norm, fade, xf=2.5):
    """One music track from the plan: each piece loops for its stretch and crossfades into the next (xf seconds).
    A region that comes back starts again from the top, so each country opens with its theme."""
    import numpy as np
    out = np.zeros((N, 2), np.float32)
    for k, (t0, t1, f) in enumerate(plan):
        clip = norm(trim_quiet(load(f or main), SR), -21)
        a, b = max(0, int((t0 - xf / 2) * SR)), min(N, int((t1 + xf / 2) * SR))
        x = loop(clip, b - a, SR)
        x = fade(x, xf if k else .01, xf if k < len(plan) - 1 else .01)
        out[a:b] += x
    return out


def credits(music_file: str | None = None) -> str:
    """The lines to put under a shared film (the music and clips are CC BY / CC BY-SA)."""
    files = json.loads(SOURCES.read_text())["files"]
    return "\n".join(f"{v['credit']}" for k, v in files.items() if not k.startswith("music-") or k == music_file)


# ── make ─────────────────────────────────────────────────────────────────────

def cmd_make(a) -> None:
    out = Path(a.out)
    film_dir = Path(a.film_dir) if a.film_dir else out.with_suffix("")
    a.film_dir = str(film_dir)
    cmd_story(a)
    a.film = str(out)
    cmd_render(a)
    a.cues = None
    a.out = None
    a.story = str(film_dir / "story.json")  # music by country when music-<region>.mp3 pieces are there
    cmd_sound(a)
    print("\nCredits for the description when you share it:\n" + credits(a.music or ("music-Carefree.mp3" if a.look == "cartoon" else "music-Inspired.mp3")))


def main(argv=None):
    ap = argparse.ArgumentParser(prog="film.py", description=__doc__.split("\n\n")[0])
    sub = ap.add_subparsers(dest="cmd", required=True)

    def story_args(p):
        p.add_argument("content", help="the content folder (config.json, trips/)")
        p.add_argument("trip", help="trip id (the folder name under trips/)")
        p.add_argument("--roads", action="store_true", help="car, motorbike and train legs follow the road (asks the public OSRM server)")
        p.add_argument("--everything", action="store_true", help="also guest-only and draft days and photos (the film is then not for the public)")
        p.add_argument("--ground", default="car", help="vehicle for a leg whose day names none (car, bus, taxi, moto, train, boat, foot)")
        p.add_argument("--plane-km", type=float, default=400, help="a hop longer than this is a flight (default 400)")
        p.add_argument("--merge-km", type=float, help="entries in a row closer than this are one stop (default 2 with a GPS log, else 15)")
        p.add_argument("--lang", choices=["de", "en"], help="words in the film (default: the content's language, else de)")
        p.add_argument("--subtitle", help="line under the title (default: the trip's tagline)")
        p.add_argument("--gallery", type=int, help="up to N more photos or clips per stop, shown after the card (studio: 5)")

    def render_args(p):
        p.add_argument("--look", choices=list(LOOKS), default="cartoon", help="cartoon (bright toon globe) or satellite (polished)")
        p.add_argument("--portrait", action="store_true", help="9:16 (1080x1920) instead of 16:9 (1920x1080)")
        p.add_argument("--size", help="viewport WxH (overrides --portrait), e.g. 1280x720 for a quick try")
        p.add_argument("--zoom", type=float, help="camera zoom at a stop (default from the hop lengths: 8.6 to 11)")
        p.add_argument("--ui", type=float, help="text and card size factor (default 1.5 for 9:16, 1.25 for 16:9; 1 = as before)")

    p = sub.add_parser("story", help="trip -> FILM_DIR/story.json and photos")
    story_args(p)
    p.add_argument("film_dir")
    p.set_defaults(fn=cmd_story)

    p = sub.add_parser("render", help="FILM_DIR -> silent MP4 and its .cues.json")
    p.add_argument("film_dir")
    p.add_argument("out")
    render_args(p)
    p.add_argument("--scale", type=float, default=1, help="device pixel ratio (1 = viewport size)")
    p.add_argument("--fps", type=int, default=30)
    p.add_argument("--crf", type=int, default=20, help="x264 quality (lower = bigger and sharper)")
    p.set_defaults(fn=cmd_render)

    p = sub.add_parser("check", help="look for a car on the water, a boat on land or a day that names another vehicle")
    p.add_argument("film_dirs", nargs="+")
    p.add_argument("--surface", action="store_true", help="also list where a vehicle changes (ferry, the drive to a harbour)")
    p.add_argument("--hints", action="store_true", help="also list days whose title names another vehicle")
    p.add_argument("--strict", action="store_true", help="exit 1 when a problem is found")
    p.set_defaults(fn=cmd_check)

    p = sub.add_parser("stills", help="a few frames as JPEG to check a story before the long render")
    p.add_argument("film_dir")
    p.add_argument("out_dir")
    p.add_argument("--at", default="2,6,12", help="seconds, comma separated")
    render_args(p)
    p.set_defaults(fn=cmd_stills)

    p = sub.add_parser("sound", help="add music and a sound for every leg to a rendered film")
    p.add_argument("film")
    p.add_argument("--cues", help="default: FILM with .cues.json")
    p.add_argument("--out", help="default: replace FILM")
    p.add_argument("--music", help="music file name in the audio folder or a path (default: Carefree for cartoon, Inspired for satellite)")
    p.add_argument("--story", help="story.json of the film: music by country (music-regions.json) with crossfades")
    p.add_argument("--music-dir", help="where the music-<region>.mp3 pieces are (default: the audio folder)")
    p.set_defaults(fn=cmd_sound)

    p = sub.add_parser("web", help="a smaller copy for the web that looks the same (H.264, VMAF about 95)")
    p.add_argument("film")
    p.add_argument("--out", help="default: FILM-web.mp4")
    p.add_argument("--crf", type=int, default=25, help="25 keeps VMAF about 95 on moving maps; higher is smaller and softer")
    p.add_argument("--tune", choices=["animation", "film"], help="default: animation for cartoon films, film for satellite")
    p.add_argument("--cartoon", action="store_true", help="use the animation tune even when the name has no 'cartoon'")
    p.set_defaults(fn=cmd_web)

    p = sub.add_parser("make", help="story, render and sound in one step")
    story_args(p)
    p.add_argument("out", help="the film, e.g. films/algarve-2026-cartoon.mp4")
    render_args(p)
    p.add_argument("--film-dir", help="where story.json and photos go (default: OUT without .mp4)")
    p.add_argument("--scale", type=float, default=1)
    p.add_argument("--fps", type=int, default=30)
    p.add_argument("--crf", type=int, default=20)
    p.add_argument("--music")
    p.set_defaults(fn=cmd_make)

    p = sub.add_parser("studio", help="a private page to choose look, format, stops and photos, then make the film")
    story_args(p)
    p.add_argument("film_dir")
    p.add_argument("--port", type=int, default=8798)
    p.add_argument("--link-host", default="127.0.0.1", help="host name in the printed link (e.g. battlebox.nb.severin.io)")
    p.add_argument("--fresh", action="store_true", help="a new proposal even when the folder has a studio.json")
    p.set_defaults(fn=cmd_studio, gallery=5)

    p = sub.add_parser("audio", help="fetch the music and sound clips (done by sound when needed)")
    p.set_defaults(fn=cmd_audio)

    a = ap.parse_args(argv)
    a.fn(a)


if __name__ == "__main__":
    main()
