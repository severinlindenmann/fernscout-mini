"""Shared helpers for the fernscout-mini skills: read a content folder the way the server does.

Standard library only. The visibility rule is the server's (server/src/content.rs `vis_of`): something is public
only when its parent is public AND it says nothing or "public" ("trip" on days and media means "like the parent");
any other word counts as guest. A day without "status" is published on mini (fernscout treats it as a draft).
"""
from __future__ import annotations

import hashlib
import json
import math
import struct
from dataclasses import dataclass, field
from pathlib import Path

SYNC_ROOTS = ("trips", "gps", "weather", "figures")
SYNC_FILES = ("config.json", "guests.json")
IMAGE = {"jpg", "jpeg", "png", "webp"}
VIDEO = {"mp4", "mov", "m4v", "webm"}


def read_json(p: Path):
    return json.loads(Path(p).read_text("utf-8"))


def str_of(d: dict, k: str):
    """The server's str_of: a non-string value counts as missing."""
    v = d.get(k) if isinstance(d, dict) else None
    return v if isinstance(v, str) else None


def vis_of(item, parent_public: bool) -> bool:
    if not isinstance(item, str):
        item = None
    if item == "trip":
        item = None
    return parent_public and item in (None, "public")


@dataclass
class Media:
    src: str              # "/media/<trip>/<day>/<file>"
    path: Path            # file on disk
    kind: str             # image | video | other
    public: bool
    said: str | None      # the visibility word written on it
    entry: "Entry"


@dataclass
class Entry:
    trip: str
    slug: str
    path: Path
    data: dict
    public: bool
    published: bool
    media: list[Media] = field(default_factory=list)


@dataclass
class Trip:
    id: str
    path: Path
    data: dict
    public: bool
    entries: list[Entry] = field(default_factory=list)


def load(content: Path) -> tuple[dict, list[Trip]]:
    content = Path(content)
    try:
        cfg = read_json(content / "config.json")
    except (OSError, ValueError):
        cfg = {}
    default = cfg.get("visibility", "guest")
    trips = []
    tdir = content / "trips"
    for d in sorted(tdir.iterdir()) if tdir.is_dir() else []:
        tj = d / "trip.json"
        if not tj.is_file():
            continue
        try:
            t = read_json(tj)
        except ValueError:
            continue
        tv = str_of(t, "visibility")
        trip_public = tv == "public" or (tv is None and default == "public")
        trip = Trip(d.name, d, t, trip_public)
        for ep in sorted((d / "entries").glob("*.json")) if (d / "entries").is_dir() else []:
            try:
                e = read_json(ep)
            except ValueError:
                continue
            published = (str_of(e, "status") or "published") == "published"
            day_public = vis_of(str_of(e, "visibility"), trip_public)
            entry = Entry(d.name, ep.stem, ep, e, day_public, published)
            for m in e.get("media") or []:
                src = m.get("src") or ""
                rel = src[len("/media/"):] if src.startswith("/media/") else None
                parts = rel.split("/") if rel else []
                if len(parts) != 3:
                    continue
                local = content / "trips" / parts[0] / "media" / parts[1] / parts[2]
                ext = local.suffix.lower().lstrip(".")
                kind = "image" if ext in IMAGE else "video" if ext in VIDEO else "other"
                entry.media.append(Media(src, local, kind, vis_of(str_of(m, "visibility"), day_public),
                                         str_of(m, "visibility"), entry))
            trip.entries.append(entry)
        trips.append(trip)
    return cfg, trips


def sync_files(content: Path) -> list[Path]:
    """Every file `mini sync` would send (relative paths), the same roots the server accepts."""
    content = Path(content)
    out = []
    for name in SYNC_FILES:
        if (content / name).is_file():
            out.append(Path(name))
    for root in SYNC_ROOTS:
        r = content / root
        if r.is_dir():
            for p in sorted(r.rglob("*")):
                if p.is_file() and not any(part.startswith(".") for part in p.relative_to(content).parts):
                    out.append(p.relative_to(content))
    return out


def sha256(p: Path) -> str:
    h = hashlib.sha256()
    with open(p, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def distance_m(a: tuple[float, float], b: tuple[float, float]) -> float:
    lat1, lon1, lat2, lon2 = map(math.radians, (a[0], a[1], b[0], b[1]))
    h = math.sin((lat2 - lat1) / 2) ** 2 + math.cos(lat1) * math.cos(lat2) * math.sin((lon2 - lon1) / 2) ** 2
    return 2 * 6371000 * math.asin(math.sqrt(h))


# ── EXIF (JPEG only): find and remove the GPS block without any library ─────
def _jpeg_exif(data: bytes):
    """(offset of the TIFF header, its length) of the Exif APP1 segment, or None."""
    if data[:2] != b"\xff\xd8":
        return None
    i = 2
    while i + 4 <= len(data) and data[i] == 0xFF:
        marker = data[i + 1]
        if marker in (0xD9, 0xDA):
            return None
        seglen = struct.unpack(">H", data[i + 2:i + 4])[0]
        if marker == 0xE1 and data[i + 4:i + 10] == b"Exif\x00\x00":
            return i + 10, seglen - 8
        i += 2 + seglen
    return None


_TYPE_SIZE = {1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 7: 1, 9: 4, 10: 8, 11: 4, 12: 8}


def _ifd(data: bytes, base: int, off: int, endian: str):
    n = struct.unpack(endian + "H", data[base + off:base + off + 2])[0]
    for k in range(n):
        e = base + off + 2 + 12 * k
        tag, typ, count = struct.unpack(endian + "HHI", data[e:e + 8])
        yield e, tag, typ, count


def _value_span(data, base, e, typ, count, endian):
    size = _TYPE_SIZE.get(typ, 1) * count
    if size <= 4:
        return e + 8, size
    return base + struct.unpack(endian + "I", data[e + 8:e + 12])[0], size


def exif_gps(path: Path):
    """(lat, lon) from a JPEG's EXIF, True when a GPS block exists but has no usable position, else None."""
    try:
        data = Path(path).read_bytes()
        found = _jpeg_exif(data)
        if not found:
            return None
        base, _ = found
        endian = "<" if data[base:base + 2] == b"II" else ">"
        ifd0 = struct.unpack(endian + "I", data[base + 4:base + 8])[0]
        gps_off = None
        for e, tag, typ, count in _ifd(data, base, ifd0, endian):
            if tag == 0x8825:
                gps_off = struct.unpack(endian + "I", data[e + 8:e + 12])[0]
        if gps_off is None:
            return None
        vals = {}
        for e, tag, typ, count in _ifd(data, base, gps_off, endian):
            start, size = _value_span(data, base, e, typ, count, endian)
            raw = data[start:start + size]
            if typ == 5:
                nums = struct.unpack(endian + "I" * (2 * count), raw)
                vals[tag] = [nums[j] / nums[j + 1] if nums[j + 1] else 0.0 for j in range(0, len(nums), 2)]
            elif typ == 2:
                vals[tag] = raw.rstrip(b"\x00").decode("ascii", "replace")
        if isinstance(vals.get(2), list) and isinstance(vals.get(4), list) and len(vals[2]) == 3 and len(vals[4]) == 3:
            lat = vals[2][0] + vals[2][1] / 60 + vals[2][2] / 3600
            lon = vals[4][0] + vals[4][1] / 60 + vals[4][2] / 3600
            if vals.get(1) == "S":
                lat = -lat
            if vals.get(3) == "W":
                lon = -lon
            if lat or lon:
                return (round(lat, 6), round(lon, 6))
        return True if vals else None
    except OSError:
        return None
    except (struct.error, IndexError, ValueError, TypeError, ZeroDivisionError):
        return True  # an Exif block we cannot read: treat it as holding a position (fail closed)


def strip_exif_gps(path: Path) -> bool:
    """Blank the GPS block of a JPEG in place (values zeroed, entry count 0). Orientation and the rest stay.
    Returns True when something was removed; False when there was nothing or the block could not be read
    safely (then the file is left as it was and the privacy check keeps flagging it)."""
    try:
        return _strip_exif_gps(path)
    except (struct.error, IndexError, ValueError, TypeError):
        return False


def _strip_exif_gps(path: Path) -> bool:
    data = bytearray(Path(path).read_bytes())
    found = _jpeg_exif(bytes(data))
    if not found:
        return False
    base, tiff_len = found
    end = base + tiff_len
    endian = "<" if data[base:base + 2] == b"II" else ">"
    ifd0 = struct.unpack(endian + "I", data[base + 4:base + 8])[0]
    gps_off = None
    for e, tag, typ, count in _ifd(bytes(data), base, ifd0, endian):
        if tag == 0x8825:
            gps_off = struct.unpack(endian + "I", data[e + 8:e + 12])[0]
    if gps_off is None:
        return False
    entries = list(_ifd(bytes(data), base, gps_off, endian))
    spans = [(e, *_value_span(bytes(data), base, e, typ, count, endian)) for e, tag, typ, count in entries]
    if base + gps_off + 2 > end or any(e + 12 > end or start < base or start + size > end for e, start, size in spans):
        raise ValueError("GPS block points outside the Exif segment")
    for e, start, size in spans:
        data[start:start + size] = b"\x00" * size
        data[e:e + 12] = b"\x00" * 12
    data[base + gps_off:base + gps_off + 2] = struct.pack(endian + "H", 0)
    tmp = Path(str(path) + ".tmp")
    tmp.write_bytes(bytes(data))
    tmp.replace(path)
    return bool(entries)


def add_exif_gps(path: Path, lat: float, lon: float) -> None:
    """Test helper: give a JPEG a minimal EXIF block with a GPS position (replaces any APP1 Exif)."""
    data = Path(path).read_bytes()

    def rat3(v):
        v = abs(v)
        d = int(v); m = int((v - d) * 60); s = round(((v - d) * 60 - m) * 60 * 1000)
        return struct.pack("<6I", d, 1, m, 1, s, 1000)

    # TIFF: header(8) IFD0(2+12+4=18) GPS IFD at 26: 2+4*12+4=54 -> data at 80
    tiff = bytearray(b"II*\x00" + struct.pack("<I", 8))
    tiff += struct.pack("<H", 1) + struct.pack("<HHII", 0x8825, 4, 1, 26) + struct.pack("<I", 0)
    data_off = 26 + 2 + 4 * 12 + 4
    gps = struct.pack("<H", 4)
    gps += struct.pack("<HHI", 1, 2, 2) + (b"S\x00" if lat < 0 else b"N\x00") + b"\x00\x00"
    gps += struct.pack("<HHII", 2, 5, 3, data_off)
    gps += struct.pack("<HHI", 3, 2, 2) + (b"W\x00" if lon < 0 else b"E\x00") + b"\x00\x00"
    gps += struct.pack("<HHII", 4, 5, 3, data_off + 24)
    gps += struct.pack("<I", 0)
    tiff += gps + rat3(lat) + rat3(lon)
    app1 = b"\xff\xe1" + struct.pack(">H", len(tiff) + 8) + b"Exif\x00\x00" + bytes(tiff)
    # drop an existing Exif APP1
    found = _jpeg_exif(data)
    if found:
        seg_start = found[0] - 10
        seglen = struct.unpack(">H", data[seg_start + 2:seg_start + 4])[0]
        data = data[:seg_start] + data[seg_start + 2 + seglen:]
    Path(path).write_bytes(data[:2] + app1 + data[2:])


def exif_datetime(path: Path):
    """("YYYY-MM-DD", "HH:MM", "+02:00" or None) from DateTimeOriginal / OffsetTimeOriginal of a JPEG, or None."""
    try:
        data = Path(path).read_bytes()
        found = _jpeg_exif(data)
        if not found:
            return None
        base, _ = found
        endian = "<" if data[base:base + 2] == b"II" else ">"
        ifd0 = struct.unpack(endian + "I", data[base + 4:base + 8])[0]
        exif_off, dt0 = None, None

        def ascii_at(e, typ, count):
            start, size = _value_span(data, base, e, typ, count, endian)
            return data[start:start + size].rstrip(b"\x00").decode("ascii", "replace")
        for e, tag, typ, count in _ifd(data, base, ifd0, endian):
            if tag == 0x8769:
                exif_off = struct.unpack(endian + "I", data[e + 8:e + 12])[0]
            elif tag == 0x0132 and typ == 2:
                dt0 = ascii_at(e, typ, count)
        dt, off = None, None
        if exif_off is not None:
            for e, tag, typ, count in _ifd(data, base, exif_off, endian):
                if tag == 0x9003 and typ == 2:
                    dt = ascii_at(e, typ, count)
                elif tag == 0x9011 and typ == 2:
                    off = ascii_at(e, typ, count)
        dt = dt or dt0
        if not dt or len(dt) < 16:
            return None
        return dt[:10].replace(":", "-"), dt[11:16], off or None
    except (OSError, struct.error, IndexError, ValueError):
        return None


_TRANSLIT = [("äÄ", "ae"), ("öÖ", "oe"), ("üÜ", "ue"), ("æÆ", "ae"), ("œŒ", "oe"), ("þÞ", "th"), ("ß", "ss"),
             ("đĐðÐ", "d"), ("øØ", "o"), ("łŁ", "l")]


def slugify(text: str) -> str:
    """fernscout lib/slug.ts: German umlauts spelled out, accents dropped, max 60, fallback "entry"."""
    import re
    import unicodedata
    out = unicodedata.normalize("NFC", text)
    for chars, rep in _TRANSLIT:
        for ch in chars:
            out = out.replace(ch, rep)
    out = unicodedata.normalize("NFD", out.lower())
    out = re.sub("[̀-ͯ]", "", out)
    out = re.sub(r"[^a-z0-9]+", "-", out).strip("-")[:60].rstrip("-")
    return out or "entry"


# ── sending a token safely ──────────────────────────────────────────────────
class _NoRedirect(__import__("urllib.request").request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):  # never carry a token to another address
        return None


def token_opener():
    """An opener for requests that carry a token: it does not follow redirects."""
    import urllib.request
    return urllib.request.build_opener(_NoRedirect)


def check_token_url(url: str) -> None:
    """A token goes only over https, or plain http to this computer (preview, local tests)."""
    import urllib.parse
    u = urllib.parse.urlsplit(url)
    if u.scheme == "https" or (u.scheme == "http" and u.hostname in ("127.0.0.1", "localhost", "::1")):
        return
    raise SystemExit(f"refusing to send a token to {u.scheme}://{u.hostname}: use the https address")


def safe_rel(content: Path, rel: str, roots=SYNC_ROOTS + SYNC_FILES) -> Path | None:
    """The file a server-given path names inside the content folder, or None when the path could leave it
    (absolute, '..', empty or hidden parts, backslash, colon) or is outside the sync roots."""
    from pathlib import PurePosixPath
    if not rel or "\\" in rel or ":" in rel or "\x00" in rel or rel.startswith("/"):
        return None
    parts = PurePosixPath(rel).parts
    if any(p in ("", ".", "..") or p.startswith(".") for p in parts) or parts[0] not in roots:
        return None
    base = Path(content).resolve()
    dest = (base / rel).resolve()
    return dest if dest.is_relative_to(base) else None


# Location metadata this tool cannot strip: QuickTime/MP4 location atoms, XMP GPS, EXIF chunks in PNG/WebP.
_LOCATION_MARKERS = (b"\xa9xyz", b"com.apple.quicktime.location", b"GPSLatitude", b"GPSLongitude")


def other_location_metadata(path: Path) -> bool:
    """True when a photo or video carries a position somewhere other than a JPEG's EXIF GPS block
    (video location atoms, XMP, PNG eXIf / WebP EXIF chunks). Only a re-export without location removes it."""
    try:
        data = Path(path).read_bytes()
    except OSError:
        return False
    ext = Path(path).suffix.lower()
    if ext in (".jpg", ".jpeg"):
        found = _jpeg_exif(data)
        if found:  # leave out the EXIF segment itself: exif_gps covers it
            seg_start = found[0] - 10
            seglen = struct.unpack(">H", data[seg_start + 2:seg_start + 4])[0]
            data = data[:seg_start] + data[seg_start + 2 + seglen:]
        head = data[:min(len(data), 1 << 20)]  # XMP sits in the header segments
        return any(m in head for m in _LOCATION_MARKERS[2:])
    if ext == ".png" and b"eXIf" in data:
        return True
    if ext == ".webp" and b"EXIF" in data[:1 << 20]:
        return True
    return any(m in data for m in _LOCATION_MARKERS)
