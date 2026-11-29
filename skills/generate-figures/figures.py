#!/usr/bin/env python3
"""generate-figures: the traveller figures of a fernscout-mini content folder.

A port of fernscout's figure library (lib/figures.ts, lib/figures/creator.ts,
lib/travellers/vocabulary.ts, lib/travellers/presets.ts and the figureDoc schema
in lib/api/v2/schemas/figures.ts). It writes the same files fernscout.ch writes:

  figures/<id>.json           one figure, fixed key order, two-space indent
  trips/<trip>/trip.json      "figures": {"mode": "off" | "journal" | "custom", "figures": [...]}
  config.json                 "figures": {"mode": "off" | "set", "figures": [...]}

Standard library only. Run `figures.py --help` for the commands.
"""
from __future__ import annotations

import argparse
import json
import os
import re
import sys
import unicodedata
from pathlib import Path

# ── vocabulary (lib/travellers/vocabulary.ts) ────────────────────────────────
SKIN = {"light": "#f8ddc4", "light-medium": "#eec39a", "medium": "#d9a273",
        "medium-deep": "#b77b4d", "deep": "#8b5630", "rich": "#5e3720"}
HAIR = {"black": "#1c1a1a", "dark-brown": "#3b2a1c", "brown": "#6b4423", "auburn": "#8c3a1e",
        "red": "#c0562a", "blond": "#d9a441", "grey": "#9aa3ad", "white": "#e8e4de"}
EYES = {"brown": "#6b4423", "dark-brown": "#3b2a1c", "hazel": "#8a6b2f", "green": "#4a7c50",
        "blue": "#3f7fa8", "grey": "#7d8a95"}
CLOTH = {"sky": "#3fa9c4", "coral": "#f06a8a", "yellow": "#f0bd2e", "green": "#3aa76d",
         "blue": "#2f6fed", "slate": "#37475f", "plum": "#7d5ba6", "sand": "#cfa878",
         "teal": "#159a9a", "rust": "#c2653a", "cream": "#f3e6cd"}
HAIR_STYLES = ["buzz", "short", "tousled", "long", "curly", "coils", "braids", "bun",
               "ponytail", "bald", "headscarf"]
ACCESSORIES = ["glasses", "sunglasses", "hat", "cap", "beanie", "scarf", "camera", "stick"]
OUTFITS = ["trousers", "shorts", "skirt", "dress", "robe"]
BUILDS = ["slight", "average", "broad"]
AGES = ["child", "teen", "adult", "elder"]
MAX_FIGURES = 10
HEX_RE = re.compile(r"^#(?:[0-9a-f]{3}|[0-9a-f]{6})$", re.I)

# ── starting points (lib/travellers/presets.ts) ─────────────────────────────
# A preset resolves the moment it is chosen and its name is never written to a file.
STARTING_POINTS = [
    ("east-asian", {"skin": "light-medium", "hair": "black", "hairStyle": "long", "eyes": "dark-brown", "shirt": "coral"}),
    ("south-asian", {"skin": "medium-deep", "hair": "black", "hairStyle": "braids", "eyes": "dark-brown", "shirt": "teal"}),
    ("southeast-asian", {"skin": "medium", "hair": "black", "hairStyle": "bun", "eyes": "dark-brown", "shirt": "yellow"}),
    ("west-african", {"skin": "deep", "hair": "black", "hairStyle": "coils", "eyes": "dark-brown", "shirt": "green"}),
    ("east-african", {"skin": "rich", "hair": "black", "hairStyle": "buzz", "eyes": "dark-brown", "shirt": "sky"}),
    ("north-african", {"skin": "medium-deep", "hair": "black", "hairStyle": "headscarf", "eyes": "brown", "shirt": "plum"}),
    ("european", {"skin": "light", "hair": "blond", "hairStyle": "short", "eyes": "blue", "shirt": "blue"}),
    ("mediterranean", {"skin": "light-medium", "hair": "dark-brown", "hairStyle": "curly", "eyes": "hazel", "shirt": "rust"}),
    ("middle-eastern", {"skin": "medium", "hair": "black", "hairStyle": "tousled", "eyes": "dark-brown", "shirt": "slate"}),
    ("latin-american", {"skin": "medium", "hair": "dark-brown", "hairStyle": "ponytail", "eyes": "brown", "shirt": "coral"}),
    ("pacific", {"skin": "medium-deep", "hair": "black", "hairStyle": "long", "eyes": "dark-brown", "shirt": "teal"}),
    ("indigenous-american", {"skin": "medium", "hair": "black", "hairStyle": "braids", "eyes": "dark-brown", "shirt": "sand"}),
]

# figureToJson's key order (lib/figures.ts): a rewrite of an unchanged figure is never a diff.
KEY_ORDER = ["id", "name", "person", "hairStyle", "outfit", "build", "age", "skin", "hair",
             "eyes", "shirt", "pants", "pack", "headscarf", "accessories"]
APPEARANCE = KEY_ORDER[3:]
ID_RE = re.compile(r"^[a-z0-9][a-z0-9-]*$")
EMAIL_RE = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")


class Refused(Exception):
    pass


def resolve_preset(name: str) -> dict | None:
    for n, fig in STARTING_POINTS:
        if n == name:
            return dict(fig)
    return None


def apply_preset(current: dict, preset_name: str) -> dict:
    """applyPreset: the preset's five fields over what is already chosen; unknown name = unchanged."""
    preset = resolve_preset(preset_name)
    return current if preset is None else {**current, **preset}


def derive_figure_id(name: str, existing: list[str] | tuple = ()) -> str:
    """deriveFigureId (lib/figures/creator.ts): lowercase words joined by hyphens, -2, -3 on a clash."""
    base = unicodedata.normalize("NFKD", name)
    base = re.sub("[̀-ͯ]", "", base).lower()
    base = re.sub(r"[^a-z0-9]+", "-", base).strip("-") or "figure"
    fid = base if ID_RE.fullmatch(base) else "figure"
    if fid not in existing:
        return fid
    n = 2
    while f"{fid}-{n}" in existing:
        n += 1
    return f"{fid}-{n}"


def problems(doc: dict) -> list[str]:
    """The figureDoc schema check (strict object), plus the colour tables the presets route offers."""
    out = []
    for k in doc:
        if k not in KEY_ORDER:
            out.append(f'unknown field "{k}"')
    if not isinstance(doc.get("id"), str) or not ID_RE.fullmatch(doc["id"]):
        out.append("id must be lowercase words joined by hyphens")
    if "name" in doc and (not isinstance(doc["name"], str) or not doc["name"].strip()):
        out.append("name must not be empty")
    if "person" in doc and (not isinstance(doc["person"], str) or not EMAIL_RE.match(doc["person"])):
        out.append("person must be an e-mail address")
    for field, allowed in (("hairStyle", HAIR_STYLES), ("outfit", OUTFITS), ("build", BUILDS), ("age", AGES)):
        if field in doc and doc[field] not in allowed:
            out.append(f"{field} must be one of {', '.join(allowed)}")
    tables = {"skin": SKIN, "hair": HAIR, "eyes": EYES, "shirt": CLOTH, "pants": CLOTH,
              "pack": {**CLOTH, "none": ""}, "headscarf": CLOTH}
    for field, table in tables.items():
        if field not in doc:
            continue
        v = doc[field]
        if not isinstance(v, str) or not v.strip():
            out.append(f"{field} must be a colour word or a #hex code")
        elif v not in table and not HEX_RE.match(v):
            out.append(f'{field} "{v}" is not one of {", ".join(table)} and not a #hex code')
    if "accessories" in doc:
        acc = doc["accessories"]
        if not isinstance(acc, list) or any(a not in ACCESSORIES for a in acc):
            out.append(f"accessories must be a list of {', '.join(ACCESSORIES)}")
    return out


def figure_to_json(doc: dict) -> str:
    """figureToJson: fixed key order, absent keys left out, two-space indent, trailing newline."""
    data = {k: doc[k] for k in KEY_ORDER if k in doc and doc[k] is not None}
    for k in ("name", "skin", "hair", "eyes", "shirt", "pants", "pack", "headscarf"):
        if isinstance(data.get(k), str):
            data[k] = data[k].strip()  # zod .trim()
    return json.dumps(data, indent=2, ensure_ascii=False) + "\n"


# ── folder access ───────────────────────────────────────────────────────────
def figures_dir(content: Path) -> Path:
    return content / "figures"


def figure_path(content: Path, fid: str) -> Path:
    return figures_dir(content) / f"{os.path.basename(fid)}.json"


def list_figure_docs(content: Path) -> list[dict]:
    d = figures_dir(content)
    docs = []
    for p in sorted(d.glob("*.json")) if d.is_dir() else []:
        try:
            docs.append(json.loads(p.read_text("utf-8")))
        except (OSError, ValueError):
            continue
    return sorted(docs, key=lambda x: str(x.get("id", "")))


def read_json(p: Path):
    return json.loads(p.read_text("utf-8"))


def json_indent(text: str) -> int:
    m = re.search(r"\n( +)\"", text)
    return len(m.group(1)) if m else 2


def write_json_like(p: Path, data, original_text: str | None) -> None:
    """Rewrite a content file keeping its own indent (fernscout writes 2, older copies 1)."""
    indent = json_indent(original_text) if original_text else 2
    p.write_text(json.dumps(data, indent=indent, ensure_ascii=False) + "\n", "utf-8")


def trip_ids(content: Path) -> list[str]:
    t = content / "trips"
    return sorted(x.name for x in t.iterdir() if (x / "trip.json").is_file()) if t.is_dir() else []


def figure_references(content: Path, fid: str) -> dict:
    def names(v) -> bool:
        return isinstance(v, dict) and isinstance(v.get("figures"), list) and fid in v["figures"]
    try:
        journal = names(read_json(content / "config.json").get("figures"))
    except (OSError, ValueError, AttributeError):
        journal = False
    trips = []
    for tid in trip_ids(content):
        try:
            if names(read_json(content / "trips" / tid / "trip.json").get("figures")):
                trips.append(tid)
        except (OSError, ValueError, AttributeError):
            continue
    return {"journal": journal, "trips": trips}


def trip_rows(content: Path) -> list[dict]:
    """figureTripRows: every trip with its figures answer."""
    rows = []
    for tid in trip_ids(content):
        try:
            t = read_json(content / "trips" / tid / "trip.json")
        except (OSError, ValueError):
            t = {}
        field = t.get("figures")
        declined = (t.get("declined") or {}).get("figures")
        row = {"id": tid, "title": t.get("title"), "people": [p.get("name") for p in t.get("people") or []]}
        if declined or not field:
            row.update(answer="declined", figures=[], declinedReason=declined)
        elif field.get("mode") == "custom":
            row.update(answer="custom", figures=field.get("figures", []))
        else:
            row.update(answer=field.get("mode"), figures=[])
        rows.append(row)
    return rows


def write_figure(content: Path, doc: dict, replace: bool, dry_run: bool) -> str:
    errs = problems(doc)
    if errs:
        raise Refused(f"figure {doc.get('id')!r} is not usable: " + "; ".join(errs))
    p = figure_path(content, doc["id"])
    text = figure_to_json(doc)
    existed = p.exists()
    if existed:
        if p.read_text("utf-8") == text:
            return "unchanged"
        if not replace:
            raise Refused(f'a figure "{doc["id"]}" is already there; pass --replace to overwrite it')
    if not dry_run:
        p.parent.mkdir(parents=True, exist_ok=True)
        tmp = p.with_suffix(".json.tmp")
        tmp.write_text(text, "utf-8")
        tmp.replace(p)
    return "replaced" if existed else "created"


def set_trip_figures(content: Path, tid: str, mode: str, ids: list[str], dry_run: bool) -> dict:
    p = content / "trips" / tid / "trip.json"
    raw = p.read_text("utf-8")
    t = json.loads(raw)
    if mode == "custom":
        if not 1 <= len(ids) <= MAX_FIGURES:
            raise Refused(f"a custom set has 1 to {MAX_FIGURES} figures")
        missing = [i for i in ids if not figure_path(content, i).exists()]
        if missing and not dry_run:
            raise Refused("no figure file for: " + ", ".join(missing))
        field = {"mode": "custom", "figures": ids}
    elif mode in ("off", "journal"):
        field = {"mode": mode}
    else:
        raise Refused("trip mode is off, journal or custom")
    t["figures"] = field
    if isinstance(t.get("declined"), dict) and "figures" in t["declined"]:
        del t["declined"]["figures"]
        if not t["declined"]:
            del t["declined"]
    if not dry_run:
        write_json_like(p, t, raw)
    return field


def set_journal_figures(content: Path, mode: str, ids: list[str], dry_run: bool) -> dict:
    p = content / "config.json"
    raw = p.read_text("utf-8")
    c = json.loads(raw)
    if mode == "set":
        if not 1 <= len(ids) <= MAX_FIGURES:
            raise Refused(f"a set has 1 to {MAX_FIGURES} figures")
        field = {"mode": "set", "figures": ids}
    elif mode == "off":
        field = {"mode": "off"}
    else:
        raise Refused("journal mode is off or set")
    c["figures"] = field
    if not dry_run:
        write_json_like(p, c, raw)
    return field


def doc_from_spec(spec: dict, trip: dict | None, used: list[str]) -> dict:
    """One spec entry -> a figure doc. A spec names a person of the trip (by e-mail or name), a `name`,
    an optional `preset` and any appearance fields; the preset is resolved and thrown away."""
    spec = dict(spec)
    preset = spec.pop("preset", None)
    look: dict = {}
    if preset:
        if resolve_preset(preset) is None:
            raise Refused(f'unknown preset "{preset}"')
        look = apply_preset(look, preset)
    for k in APPEARANCE:
        if k in spec:
            look[k] = spec.pop(k)
    person = spec.pop("person", None)
    who = spec.pop("for", None)
    if who and trip:
        for p in trip.get("people") or []:
            if who in (p.get("email"), p.get("name"), p.get("nickname")):
                person = person or p.get("email")
                spec.setdefault("name", p.get("nickname") or (p.get("name") or "").split(" ")[0])
    name = spec.pop("name", None)
    if trip and spec.pop("tripName", True) and name and "—" not in name:
        # the studio's per-trip naming: "Anna — Sommer 2026"
        name = f"{name} — {trip.get('title')}"
    fid = spec.pop("id", None) or derive_figure_id(name or "figure", used)
    if spec:
        raise Refused("unknown spec fields: " + ", ".join(spec))
    doc = {"id": fid, **({"name": name} if name else {}), **({"person": person} if person else {}), **look}
    return doc


# ── commands ────────────────────────────────────────────────────────────────
def cmd_vocab(a):
    print(json.dumps({
        "maxFigures": MAX_FIGURES, "skin": list(SKIN), "hair": list(HAIR), "eyes": list(EYES),
        "cloth": list(CLOTH), "pack": [*CLOTH, "none"], "hairStyle": HAIR_STYLES, "outfit": OUTFITS,
        "build": BUILDS, "age": AGES, "accessories": ACCESSORIES,
        "presets": {n: f for n, f in STARTING_POINTS},
        "hex": 'Any colour field also takes a hex code, e.g. "#8b5630".',
    }, indent=2))


def cmd_list(a):
    c = Path(a.content)
    docs = list_figure_docs(c)
    out = {"figures": [{**d, "referencedBy": figure_references(c, d.get("id", ""))} for d in docs],
           "trips": trip_rows(c)}
    try:
        out["journal"] = read_json(c / "config.json").get("figures")
    except (OSError, ValueError):
        out["journal"] = None
    print(json.dumps(out, indent=2, ensure_ascii=False))


def cmd_new(a):
    c = Path(a.content)
    trip = read_json(c / "trips" / a.trip / "trip.json") if a.trip else None
    spec = {k: v for k, v in (s.split("=", 1) for s in a.set)}
    if "accessories" in spec:
        spec["accessories"] = [x for x in spec["accessories"].split(",") if x]
    for k in ("id", "name", "person", "preset"):
        if getattr(a, k):
            spec[k] = getattr(a, k)
    if a.for_:
        spec["for"] = a.for_
    if not a.trip_name:
        spec["tripName"] = False
    used = [d.get("id") for d in list_figure_docs(c)] if not a.replace else []
    doc = doc_from_spec(spec, trip, used)
    state = write_figure(c, doc, a.replace, a.dry_run)
    print(f"{state}: figures/{doc['id']}.json" + (" (dry run)" if a.dry_run else ""))
    print(figure_to_json(doc), end="")


def cmd_build_trip(a):
    """Build every figure of a trip from a spec file, then point trip.json (and optionally config.json) at them."""
    c = Path(a.content)
    trip = read_json(c / "trips" / a.trip / "trip.json")
    specs = json.loads(Path(a.spec).read_text("utf-8"))
    if isinstance(specs, dict):
        specs = specs.get("figures", [])
    if not 1 <= len(specs) <= MAX_FIGURES:
        raise Refused(f"a trip has 1 to {MAX_FIGURES} figures")
    used = [d.get("id") for d in list_figure_docs(c)] if not a.replace else []
    docs = []
    for s in specs:
        d = doc_from_spec(s, trip, used + [x["id"] for x in docs])
        docs.append(d)
    for d in docs:
        errs = problems(d)
        if errs:
            raise Refused(f"figure {d['id']!r}: " + "; ".join(errs))
    for d in docs:
        state = write_figure(c, d, a.replace, a.dry_run)
        print(f"{state}: figures/{d['id']}.json")
    ids = [d["id"] for d in docs]
    print("trip.json figures:", json.dumps(set_trip_figures(c, a.trip, "custom", ids, a.dry_run), ensure_ascii=False))
    if a.journal:
        print("config.json figures:", json.dumps(set_journal_figures(c, "set", ids, a.dry_run), ensure_ascii=False))
    if a.dry_run:
        print("dry run: nothing written")


def cmd_trip(a):
    c = Path(a.content)
    ids = [x for x in (a.figures or "").split(",") if x]
    print(json.dumps(set_trip_figures(c, a.trip, a.mode, ids, a.dry_run), ensure_ascii=False))


def cmd_journal(a):
    c = Path(a.content)
    ids = [x for x in (a.figures or "").split(",") if x]
    print(json.dumps(set_journal_figures(c, a.mode, ids, a.dry_run), ensure_ascii=False))


def cmd_check(a):
    c = Path(a.content)
    bad = 0
    for p in sorted(figures_dir(c).glob("*.json")) if figures_dir(c).is_dir() else []:
        try:
            doc = read_json(p)
        except ValueError as e:
            print(f"BAD  {p.name}: not JSON ({e})"); bad += 1; continue
        errs = problems(doc)
        if doc.get("id") != p.stem:
            errs.append(f'id "{doc.get("id")}" does not match the file name')
        if not errs and p.read_text("utf-8") != figure_to_json(doc):
            errs.append("not in fernscout's key order / format (run `figures.py format`)")
        print(("BAD  " if errs else "ok   ") + p.name + (": " + "; ".join(errs) if errs else ""))
        bad += bool(errs)
    known = {p.stem for p in figures_dir(c).glob("*.json")} if figures_dir(c).is_dir() else set()
    for row in trip_rows(c):
        missing = [f for f in row["figures"] if f not in known]
        if missing:
            print(f"BAD  trip {row['id']}: names figures with no file: {', '.join(missing)}"); bad += 1
    try:
        jf = read_json(c / "config.json").get("figures") or {}
        missing = [f for f in jf.get("figures", []) if f not in known]
        if missing:
            print(f"BAD  config.json: names figures with no file: {', '.join(missing)}"); bad += 1
    except (OSError, ValueError):
        pass
    sys.exit(1 if bad else 0)


def cmd_format(a):
    c = Path(a.content)
    for p in sorted(figures_dir(c).glob("*.json")):
        doc = read_json(p)
        if problems(doc):
            print(f"skip {p.name}: not valid"); continue
        text = figure_to_json(doc)
        if p.read_text("utf-8") != text:
            p.write_text(text, "utf-8"); print(f"formatted {p.name}")


def cmd_delete(a):
    c = Path(a.content)
    p = figure_path(c, a.id)
    if not p.exists():
        raise Refused(f'no figure "{a.id}"')
    refs = figure_references(c, a.id)
    if refs["journal"] or refs["trips"]:
        raise Refused(f'"{a.id}" is still used by ' + ", ".join((["config.json"] if refs["journal"] else []) + refs["trips"]))
    p.unlink()
    print(f"deleted figures/{a.id}.json")


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="cmd", required=True)
    sub.add_parser("vocab", help="the words, colours and starting points a figure can use").set_defaults(fn=cmd_vocab)

    def with_content(p):
        p.add_argument("--content", required=True, help="the content folder (has config.json and trips/)")
        return p

    with_content(sub.add_parser("list", help="figures, who uses them, every trip's answer")).set_defaults(fn=cmd_list)
    with_content(sub.add_parser("check", help="validate figures/ and the references to it")).set_defaults(fn=cmd_check)
    with_content(sub.add_parser("format", help="rewrite figures/*.json in fernscout's key order")).set_defaults(fn=cmd_format)

    p = with_content(sub.add_parser("new", help="write one figure"))
    p.add_argument("--trip", help="trip id: names the figure '<name> — <trip title>' and finds --for")
    p.add_argument("--for", dest="for_", help="a person of the trip (e-mail, name or nickname)")
    p.add_argument("--name"); p.add_argument("--id"); p.add_argument("--person"); p.add_argument("--preset")
    p.add_argument("--no-trip-name", dest="trip_name", action="store_false", help="keep --name as it is")
    p.add_argument("--set", action="append", default=[], metavar="FIELD=VALUE",
                   help="appearance field, e.g. --set hair=brown --set accessories=glasses,hat")
    p.add_argument("--replace", action="store_true"); p.add_argument("--dry-run", action="store_true")
    p.set_defaults(fn=cmd_new)

    p = with_content(sub.add_parser("build-trip", help="write all figures of a trip from a spec file and use them"))
    p.add_argument("trip"); p.add_argument("--spec", required=True, help="JSON list of figure specs")
    p.add_argument("--journal", action="store_true", help="also make them the journal default in config.json")
    p.add_argument("--replace", action="store_true"); p.add_argument("--dry-run", action="store_true")
    p.set_defaults(fn=cmd_build_trip)

    p = with_content(sub.add_parser("trip", help="set a trip's figures answer"))
    p.add_argument("trip"); p.add_argument("--mode", required=True, choices=["off", "journal", "custom"])
    p.add_argument("--figures", help="comma list of ids, in walking order"); p.add_argument("--dry-run", action="store_true")
    p.set_defaults(fn=cmd_trip)

    p = with_content(sub.add_parser("journal", help="set the journal's default figures"))
    p.add_argument("--mode", required=True, choices=["off", "set"])
    p.add_argument("--figures"); p.add_argument("--dry-run", action="store_true")
    p.set_defaults(fn=cmd_journal)

    p = with_content(sub.add_parser("delete", help="delete a figure nobody uses"))
    p.add_argument("id"); p.set_defaults(fn=cmd_delete)

    a = ap.parse_args(argv)
    try:
        a.fn(a)
    except Refused as e:
        print(f"refused: {e}", file=sys.stderr)
        sys.exit(2)


if __name__ == "__main__":
    main()
