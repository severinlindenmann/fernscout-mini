#!/usr/bin/env python3
"""mini-new-day: write one day entry of a fernscout-mini trip, in the fernscout.ch content format.

  facts   what the folder and the photos already know about a date (GPS log, weather log, photo times and places)
  create  write trips/<trip>/entries/<date>-<slug>.json and copy the photos into media/<date>-<slug>/
  check   validate the day files of a trip (fields, words from fernscout's lists, photos on disk, translations)

The words (title, text, translations, captions, place, costs) come from a JSON file you write (--from), never from
this tool: it only adds facts it can measure. A new day is a draft unless --publish is given.
Standard library only; HEIC photos are converted with macOS `sips`.
"""
from __future__ import annotations

import argparse
import datetime as dt
import hashlib
import json
import re
import shutil
import statistics
import subprocess
import sys
import urllib.parse
import urllib.request
from pathlib import Path
from zoneinfo import ZoneInfo

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "lib"))
import mini_content as mc  # noqa: E402

# fernscout lib/validate/entry.ts and lib/costFormat.ts
TRANSPORT_MODES = ["flight", "train", "bus", "motorbike", "bicycle", "boat", "car", "taxi", "walk", "metro", "tram", "ferry"]
COST_CATEGORIES = ["preparation", "flights", "accommodation", "food", "transport", "activities", "other"]
DATE_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")
TIME_RE = re.compile(r"^([01]\d|2[0-3]):[0-5]\d$")
# key order of a day file, as fernscout writes them
KEY_ORDER = ["title", "date", "time", "timezone", "location", "country", "countryCode", "coordinates", "content",
             "media", "transportMode", "transportFrom", "transportTo", "translations", "weather", "costs", "tags",
             "status", "visibility", "declined"]
OPTIONAL = ["time", "timezone", "location", "country", "countryCode", "coordinates", "media", "transportMode",
            "weather", "costs", "tags", "visibility"]
DECLINE_TEXT = {
    "time": "no time was recorded for this day", "timezone": "no time zone was recorded for this day",
    "location": "no place was recorded for this day", "country": "no country was recorded for this day",
    "countryCode": "no country code was recorded for this day",
    "coordinates": "no position was recorded for this day", "media": "there are no photos from this day",
    "transportMode": "no way of travelling was recorded for this day",
    "weather": "no weather was recorded for this day", "costs": "no costs were recorded for this day",
    "tags": "no tags were recorded for this day", "visibility": "this day is as open as the trip it belongs to",
}
PHOTO_EXT = {".jpg", ".jpeg", ".png", ".webp", ".heic", ".heif"}
VIDEO_EXT = {".mp4", ".mov", ".m4v", ".webm"}


class Refused(Exception):
    pass


def jsonl(paths):
    for p in paths:
        try:
            for line in Path(p).read_text("utf-8").splitlines():
                line = line.strip()
                if line:
                    try:
                        yield json.loads(line)
                    except ValueError:
                        continue
        except OSError:
            continue


def trip_timezone(content: Path, trip: str, cfg: dict, date: str) -> tuple[str | None, str | None]:
    """The time zone of the trip's day nearest to `date` (a guess on trips across zones), and where it came from."""
    best = None
    for e in (content / "trips" / trip / "entries").glob("*.json"):
        try:
            d = mc.read_json(e)
        except ValueError:
            continue
        tz, dd = d.get("timezone"), d.get("date")
        if isinstance(tz, str) and isinstance(dd, str) and DATE_RE.match(dd):
            gap = abs((dt.date.fromisoformat(dd) - dt.date.fromisoformat(date)).days)
            if best is None or gap < best[0]:
                best = (gap, tz, e.stem)
    if best:
        return best[1], f"day {best[2]}"
    return (cfg.get("timezone"), "config.json") if cfg.get("timezone") else (None, None)


def day_bounds(date: str, tz: str | None) -> tuple[float, float]:
    z = ZoneInfo(tz) if tz else dt.timezone.utc
    start = dt.datetime.fromisoformat(date).replace(tzinfo=z)
    return start.timestamp(), (start + dt.timedelta(days=1)).timestamp()


def gps_points(content: Path, date: str, tz: str | None) -> list[list]:
    a, b = day_bounds(date, tz)
    pts = []
    for row in jsonl(sorted((content / "gps").glob("*.jsonl"))):
        t = row[0] if isinstance(row, list) else row.get("t")
        if isinstance(t, (int, float)) and a <= t < b:
            pts.append(row if isinstance(row, list) else [t, row.get("lat"), row.get("lon"), row.get("mode")])
    return sorted(pts, key=lambda r: r[0])


def weather_from_log(content: Path, date: str, tz: str | None) -> dict | None:
    a, b = day_bounds(date, tz)
    rows = [r for r in jsonl(sorted((content / "weather").glob("*.jsonl")))
            if isinstance(r, dict) and isinstance(r.get("t"), (int, float)) and a <= r["t"] < b]
    temps = [r["temp"] for r in rows if isinstance(r.get("temp"), (int, float))]
    if not temps:
        return None
    codes = [r["code"] for r in rows if isinstance(r.get("code"), int)]
    winds = [r["wind"] for r in rows if isinstance(r.get("wind"), (int, float))]
    w = {"code": statistics.mode(codes) if codes else None, "tempMax": max(temps), "tempMin": min(temps),
         "windMax": max(winds) if winds else None, "source": "mini-weather-log"}
    return {k: v for k, v in w.items() if v is not None}


def weather_fetch(lat: float, lng: float, date: str) -> dict | None:
    """fernscout lib/weatherFetch.ts: open-meteo forecast for the last 7 days, the archive for older ones."""
    age = (dt.datetime.now(dt.timezone.utc) - dt.datetime.fromisoformat(date + "T12:00:00+00:00")).total_seconds() / 86400
    if age < 0:
        return None
    base = "https://api.open-meteo.com/v1/forecast" if age <= 7 else "https://archive-api.open-meteo.com/v1/archive"
    q = urllib.parse.urlencode({"latitude": lat, "longitude": lng, "start_date": date, "end_date": date,
                                "daily": "weather_code,temperature_2m_max,temperature_2m_min,precipitation_sum,wind_speed_10m_max",
                                "timezone": "auto"})
    try:
        with urllib.request.urlopen(f"{base}?{q}", timeout=8) as r:
            daily = json.load(r).get("daily") or {}
    except (OSError, ValueError):
        return None
    if (daily.get("time") or [None])[0] != date:
        return None
    at = lambda k: (daily.get(k) or [None])[0]  # noqa: E731
    w = {"code": at("weather_code"), "tempMax": at("temperature_2m_max"), "tempMin": at("temperature_2m_min"),
         "precipitation": at("precipitation_sum"), "windMax": at("wind_speed_10m_max")}
    if all(v is None for v in w.values()):
        return None
    w = {k: v for k, v in w.items() if v is not None}
    w.update(source="open-meteo", recordedAt=dt.datetime.now(dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.000Z"))
    return w


def photo_facts(photos: list[Path]) -> list[dict]:
    out = []
    for p in photos:
        f = {"file": str(p), "name": p.name}
        if p.suffix.lower() in (".jpg", ".jpeg"):
            d = mc.exif_datetime(p)
            if d:
                f.update(date=d[0], time=d[1], offset=d[2])
            g = mc.exif_gps(p)
            if isinstance(g, tuple):
                f["position"] = g
        out.append(f)
    return out


def gather(content: Path, trip: str, date: str, photos: list[Path]) -> dict:
    cfg = mc.read_json(content / "config.json") if (content / "config.json").is_file() else {}
    tz, tz_from = trip_timezone(content, trip, cfg, date)
    pts = gps_points(content, date, tz)
    pf = photo_facts(photos)
    facts: dict = {"date": date, "timezone": tz, "timezoneFrom": tz_from, "locales": cfg.get("locales") or cfg.get("languages") or ["de"],
                   "photos": pf, "gpsPoints": len(pts)}
    positions = [tuple(p["position"]) for p in pf if "position" in p]
    # about 100 m: a day pin names a place, not a doorstep (the privacy check still looks for home)
    if positions:
        facts["coordinates"] = {"lat": round(statistics.median(x[0] for x in positions), 3),
                                "lng": round(statistics.median(x[1] for x in positions), 3), "from": "photos"}
    if pts:
        # only a hint (often the lodging or home): never written into the day on its own
        facts["gpsLastPoint"] = {"lat": round(pts[-1][1], 3), "lng": round(pts[-1][2], 3)}
    if pts:
        facts["gpsFirst"] = dt.datetime.fromtimestamp(pts[0][0], ZoneInfo(tz) if tz else dt.timezone.utc).strftime("%H:%M")
        facts["gpsLast"] = dt.datetime.fromtimestamp(pts[-1][0], ZoneInfo(tz) if tz else dt.timezone.utc).strftime("%H:%M")
        modes = [p[3] for p in pts if len(p) > 3 and p[3]]
        if modes:
            facts["gpsModes"] = sorted(set(modes))
    times = sorted(p["time"] for p in pf if p.get("date") == date and p.get("time"))
    if times:
        facts["time"] = times[0]
    w = weather_from_log(content, date, tz)
    if w:
        facts["weatherLog"] = w
    return facts


def file_indent(trip_dir: Path) -> int:
    for e in sorted((trip_dir / "entries").glob("*.json")):
        m = re.search(r"\n( +)\"", e.read_text("utf-8"))
        if m:
            return len(m.group(1))
    return 2


def copy_photo(src: Path, dest_dir: Path) -> tuple[str, str | None]:
    """Copy one photo or video into the day's media folder: HEIC -> JPEG, GPS blanked. Returns (file name, warning)."""
    ext = src.suffix.lower()
    dest_dir.mkdir(parents=True, exist_ok=True)
    digest = hashlib.md5(src.read_bytes()).hexdigest()
    warn = None
    if ext in (".heic", ".heif"):
        out = dest_dir / f"{digest}.jpg"
        r = subprocess.run(["sips", "-s", "format", "jpeg", str(src), "--out", str(out)], capture_output=True, text=True)
        if r.returncode != 0:
            raise Refused(f"could not convert {src.name}: {r.stderr.strip()}")
    else:
        out = dest_dir / f"{digest}{'.jpg' if ext == '.jpeg' else ext}"
        shutil.copy2(src, out)
        if mc.other_location_metadata(out):
            warn = (f"{src.name}: carries a position in its metadata that this tool cannot remove; "
                    "export it again without location")
    if out.suffix == ".jpg":
        mc.strip_exif_gps(out)
    return out.name, warn


def ordered(entry: dict) -> dict:
    return {**{k: entry[k] for k in KEY_ORDER if k in entry}, **{k: v for k, v in entry.items() if k not in KEY_ORDER}}


def problems(entry: dict, content: Path, trip: str, locales: list[str]) -> list[str]:
    out = []
    for k in ("title", "date", "content"):
        if not isinstance(entry.get(k), str) or (k != "content" and not entry[k].strip()):
            out.append(f"{k} is missing")
    if entry.get("date") and not DATE_RE.match(str(entry["date"])):
        out.append("date must be YYYY-MM-DD")
    if entry.get("time") and not TIME_RE.match(str(entry["time"])):
        out.append("time must be HH:MM")
    if len(entry.get("title") or "") > 200:
        out.append("title is longer than 200 characters")
    if entry.get("transportMode") and entry["transportMode"] not in TRANSPORT_MODES:
        out.append(f"transportMode must be one of {', '.join(TRANSPORT_MODES)}")
    for c in entry.get("costs") or []:
        if not isinstance(c.get("amount"), (int, float)):
            out.append("every cost needs an amount (a number)")
        if c.get("category") and c["category"] not in COST_CATEGORIES:
            out.append(f"cost category must be one of {', '.join(COST_CATEGORIES)}")
    if entry.get("timezone"):
        try:
            ZoneInfo(entry["timezone"])
        except Exception:  # noqa: BLE001
            out.append(f"timezone {entry['timezone']!r} is not a known time zone")
    co = entry.get("coordinates")
    if co is not None and not (isinstance(co, dict) and isinstance(co.get("lat"), (int, float)) and isinstance(co.get("lng"), (int, float))):
        out.append('coordinates must be {"lat": .., "lng": ..}')
    for m in entry.get("media") or []:
        src = m.get("src", "")
        parts = src[len("/media/"):].split("/") if src.startswith("/media/") else []
        if len(parts) != 3 or parts[0] != trip:
            out.append(f"media src {src!r} must be /media/{trip}/<day>/<file>")
        elif not (content / "trips" / trip / "media" / parts[1] / parts[2]).is_file():
            out.append(f"photo missing on disk: {src}")
    tr = entry.get("translations") or {}
    first = locales[0] if locales else None
    for loc in locales:
        if loc != first and not (isinstance(tr.get(loc), dict) and tr[loc].get("title") and "content" in tr[loc]):
            out.append(f"no {loc} translation (title and content)")
    if entry.get("status") not in ("published", "draft"):
        out.append('status must be "published" or "draft" (mini publishes a day without one)')
    declined = entry.get("declined") or {}
    for k in OPTIONAL:
        if k not in entry and k not in declined:
            out.append(f"note: {k} is neither set nor declined (fernscout.ch wants one or the other)")
    return out


def cmd_facts(a):
    content = Path(a.content)
    print(json.dumps(gather(content, a.trip, a.date, [Path(p) for p in a.photos]), indent=2, ensure_ascii=False))


def cmd_create(a):
    content = Path(a.content)
    tdir = content / "trips" / a.trip
    if not (tdir / "trip.json").is_file():
        raise Refused(f"no trip {a.trip!r} in {content}")
    if not DATE_RE.match(a.date):
        raise Refused("date must be YYYY-MM-DD")
    given = mc.read_json(Path(a.from_)) if a.from_ else {}
    captions = given.pop("captions", {})
    photo_vis = given.pop("photoVisibility", {})
    if a.title:
        given["title"] = a.title
    if not given.get("title"):
        raise Refused("a day needs a title (--title or in --from)")
    photos = [Path(p) for p in a.photos]
    for p in photos:
        if not p.is_file():
            raise Refused(f"no such photo: {p}")
        if p.suffix.lower() not in PHOTO_EXT | VIDEO_EXT:
            raise Refused(f"not a photo or video: {p.name}")
    facts = gather(content, a.trip, a.date, photos)
    day_id = f"{a.date}-{mc.slugify(given['title'])}"
    path = tdir / "entries" / f"{day_id}.json"
    if path.exists() and not a.replace:
        raise Refused(f"{path.relative_to(content)} is already there; pass --replace to write over it")

    entry = {"date": a.date, **given}
    if "time" not in entry and facts.get("time"):
        entry["time"] = facts["time"]
    if "timezone" not in entry and facts.get("timezone"):
        entry["timezone"] = facts["timezone"]
        warnings_tz = f"time zone {facts['timezone']} taken from {facts['timezoneFrom']}: check it on trips across zones"
    else:
        warnings_tz = None
    if "coordinates" not in entry and facts.get("coordinates"):
        entry["coordinates"] = {"lat": facts["coordinates"]["lat"], "lng": facts["coordinates"]["lng"]}
    if "weather" not in entry:
        w = None
        if a.weather == "log":
            w = facts.get("weatherLog")
        elif a.weather == "fetch" and entry.get("coordinates"):
            w = weather_fetch(entry["coordinates"]["lat"], entry["coordinates"]["lng"], a.date)
        if w:
            entry["weather"] = w
    entry.setdefault("content", "")
    entry["status"] = "published" if a.publish else "draft"

    warnings = [warnings_tz] if warnings_tz else []
    if photos and not a.dry_run:
        media = list(entry.get("media") or [])
        for p in photos:
            name, warn = copy_photo(p, tdir / "media" / day_id)
            if warn:
                warnings.append(warn)
            item = {"src": f"/media/{a.trip}/{day_id}/{name}",
                    "type": "video" if p.suffix.lower() in VIDEO_EXT else "image"}
            if captions.get(p.name):
                item["caption"] = captions[p.name]
            if photo_vis.get(p.name):
                item["visibility"] = photo_vis[p.name]
            media.append(item)
        entry["media"] = media
    elif photos:
        entry["media"] = [{"src": f"/media/{a.trip}/{day_id}/<copied {p.name}>", "type": "image"} for p in photos]

    declined = dict(entry.get("declined") or {})
    for k in OPTIONAL:
        if k not in entry and k not in declined:
            declined[k] = DECLINE_TEXT[k]
    for k in list(declined):
        if k in entry:
            del declined[k]
    if declined:
        entry["declined"] = declined
    entry = ordered(entry)

    errs = [e for e in problems(entry, content, a.trip, facts["locales"]) if a.dry_run is False or "photo missing" not in e]
    text = json.dumps(entry, indent=file_indent(tdir), ensure_ascii=False) + "\n"
    if a.dry_run:
        print(text, end="")
    else:
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(text, "utf-8")
        print(f"wrote {path.relative_to(content)} ({entry['status']}, {len(entry.get('media') or [])} photos)")
    for w in warnings:
        print("warning:", w)
    for e in errs:
        print(e if e.startswith("note:") else f"to fill: {e}")


def cmd_check(a):
    content = Path(a.content)
    cfg = mc.read_json(content / "config.json") if (content / "config.json").is_file() else {}
    locales = cfg.get("locales") or cfg.get("languages") or ["de"]
    files = sorted((content / "trips" / a.trip / "entries").glob("*.json"))
    if a.entry:
        files = [f for f in files if f.stem == a.entry or f.name == a.entry]
    bad = 0
    for f in files:
        try:
            errs = problems(mc.read_json(f), content, a.trip, locales)
        except ValueError as e:
            errs = [f"not JSON: {e}"]
        hard = [e for e in errs if not e.startswith("note:")]
        print(("BAD  " if hard else "ok   ") + f.name + ("".join(f"\n     - {e}" for e in errs)))
        bad += bool(hard)
    sys.exit(1 if bad else 0)


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="cmd", required=True)
    for name, fn in (("facts", cmd_facts), ("create", cmd_create)):
        p = sub.add_parser(name)
        p.add_argument("--content", required=True); p.add_argument("--trip", required=True)
        p.add_argument("--date", required=True); p.add_argument("--photos", nargs="*", default=[])
        p.set_defaults(fn=fn)
        if name == "create":
            p.add_argument("--from", dest="from_", help="JSON with the words: title, content, translations, location, "
                           "country, countryCode, costs, transportMode, tags, visibility, captions {file name: text}")
            p.add_argument("--title")
            p.add_argument("--weather", choices=["log", "fetch", "none"], default="log",
                           help="log = from weather/*.jsonl (default), fetch = ask open-meteo (sends the day's position)")
            p.add_argument("--publish", action="store_true", help='write "status": "published" (only when the owner said so)')
            p.add_argument("--replace", action="store_true"); p.add_argument("--dry-run", action="store_true")
    p = sub.add_parser("check")
    p.add_argument("--content", required=True); p.add_argument("--trip", required=True); p.add_argument("--entry")
    p.set_defaults(fn=cmd_check)
    a = ap.parse_args(argv)
    try:
        a.fn(a)
    except Refused as e:
        print(f"refused: {e}", file=sys.stderr)
        sys.exit(2)


if __name__ == "__main__":
    main()
