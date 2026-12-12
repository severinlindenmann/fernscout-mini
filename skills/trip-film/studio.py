"""The film studio: a small private page to choose look, format, stops, photos and their focus, then make the film.

Started by `film.py studio`. It serves studio/index.html and the film folder on 127.0.0.1 behind a random key in
the path, keeps the choices in <film-dir>/studio.json, and on Generate runs `film.py render` and `film.py sound`
in the background, reading their progress for the bar and the time left. Standard library only (film.py's own
environment brings the rest).
"""
from __future__ import annotations

import json
import mimetypes
import re
import secrets
import subprocess
import sys
import threading
import time
import urllib.parse
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

HERE = Path(__file__).resolve().parent
PAGE = HERE / "studio"
SECONDS_PER_FRAME = .6  # a first guess for the time left, until the render has measured its own pace


def proposal(story: dict, *, gallery: int) -> dict:
    """The studio's starting point from a story built with pool=True: every stop in, a card photo with people on it
    where there is one, the gallery spread over the stay, cartoon at 16:9 (the owner's favourite so far)."""
    photos = [p for s in story["stops"] for p in s.get("pool", []) if p.get("kind") == "image"]
    faces = sum(1 for p in photos if p.get("faces"))
    for s in story["stops"]:
        s["include"] = True
        pool = s.get("pool", [])
        card = next((p for p in pool if p.get("faces")), None) or next((p for p in pool if p.get("card")), None) or (pool[0] if pool else None)
        s["card"] = card["src"] if card else None
        rest = [p["src"] for p in pool if p is not card]
        n = len(s.get("gallery", []))
        s["gallery"] = [rest[round(k * (len(rest) - 1) / (n - 1))] for k in range(n)] if n > 1 and len(rest) > n else rest[:n]
    n = len(story["stops"])
    return {"story": story, "look": "cartoon", "format": "landscape", "gallery": gallery,
            "why": f"Cartoon im Querformat 16:9, alle {n} Stopps in der Reihenfolge, wie es passiert ist, bis {gallery} "
                   f"Fotos pro Stopp, über den Aufenthalt verteilt. Als Kartenbild wenn möglich ein Foto mit Menschen. "
                   f"Auf {faces} von {len(photos)} Fotos wurden Gesichter erkannt und der Ausschnitt darauf gesetzt, "
                   f"bei den anderen auf das, was ins Auge fällt."}


def compose(state: dict) -> dict:
    """The story.json the player needs, from the studio's choices: left-out stops are skipped (their legs join into
    one), the chosen card and gallery with the focus points as set."""
    src = state["story"]
    stops, legs = [], []
    pending = None  # legs since the last kept stop
    for i, s in enumerate(src["stops"]):
        leg = src["legs"][i - 1] if i else None
        if leg:
            pending = leg if pending is None else join(pending, leg)
        if not s.get("include", True):
            continue
        pool = {p["src"]: p for p in s.get("pool", [])}
        out = {k: v for k, v in s.items() if k not in ("pool", "include", "card", "gallery", "photo", "photoFocus")}
        card = pool.get(s.get("card"))
        out["photo"] = card["src"] if card else None
        if card and card.get("focus"):
            out["photoFocus"] = card["focus"]
        out["gallery"] = [{"src": p["src"], "caption": p.get("caption", ""), **({"focus": p["focus"]} if p.get("focus") else {}),
                           **({"ratio": p["ratio"]} if p.get("ratio") else {})}
                          for p in (pool.get(x) for x in s.get("gallery", [])) if p]
        if stops:
            legs.append(pending)
        stops.append(out)
        pending = None
    story = {k: v for k, v in src.items() if k not in ("stops", "legs")}
    story.update({"stops": stops, "legs": legs})
    return story


def join(a: dict, b: dict) -> dict:
    """Two legs as one (a stop between them was left out): one line when both have one, the plane if either flew."""
    mode = "plane" if "plane" in (a["mode"], b["mode"]) else a["mode"]
    coords = (a.get("coords") or []) + (b.get("coords") or []) if a.get("coords") and b.get("coords") else None
    return {"mode": mode, "coords": None if mode == "plane" else coords}


class Job:
    """One film being made: render, then sound; progress and time left from the render's output."""

    def __init__(self, film_dir: Path, look: str, portrait: bool):
        self.film_dir, self.look, self.portrait = film_dir, look, portrait
        stamp = time.strftime("%Y%m%d-%H%M%S")
        self.out = film_dir / "films" / f"film-{look}-{'9x16' if portrait else '16x9'}-{stamp}.mp4"
        self.phase, self.frame, self.total, self.error = "start", 0, 0, ""
        self.started, self.render_started, self.lines = time.time(), None, []
        threading.Thread(target=self.run, daemon=True).start()

    def run(self):
        self.out.parent.mkdir(exist_ok=True)
        film = [sys.executable, str(HERE / "film.py")]
        try:
            self.phase = "render"
            self.step(film + ["render", str(self.film_dir), str(self.out), "--look", self.look] + (["--portrait"] if self.portrait else []))
            self.phase = "sound"
            self.step(film + ["sound", str(self.out)])
            self.phase = "done"
        except RuntimeError as e:
            self.phase, self.error = "error", str(e)

    def step(self, cmd):
        p = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, bufsize=1)
        for line in p.stdout:
            self.lines = (self.lines + [line.rstrip()])[-20:]
            m = re.search(r"= (\d+) frames", line)
            if m:
                self.total, self.render_started = int(m.group(1)), time.time()
            m = re.match(r"frame (\d+)/(\d+)", line)
            if m:
                self.frame, self.total = int(m.group(1)), int(m.group(2))
        if p.wait():
            raise RuntimeError("\n".join(self.lines[-6:]))

    def status(self) -> dict:
        now = time.time()
        pace = (now - self.render_started) / self.frame if self.render_started and self.frame >= 30 else SECONDS_PER_FRAME
        left = None
        if self.phase in ("start", "render") and self.total:
            left = (self.total - self.frame) * pace + 20  # + the sound, about 20 s
        elif self.phase == "sound":
            left = 20
        return {"phase": self.phase, "frame": self.frame, "total": self.total, "elapsed": round(now - self.started),
                "left": round(left) if left is not None else None, "pace": round(pace, 2), "error": self.error,
                "film": self.out.relative_to(self.film_dir).as_posix() if self.phase == "done" else None}


def serve(film_dir: Path, state: dict, *, port: int, link_host: str) -> None:
    key = secrets.token_urlsafe(12)
    lock, job = threading.Lock(), {"now": None}
    save = lambda: (film_dir / "studio.json").write_text(json.dumps(state, ensure_ascii=False, indent=1))
    save()

    class H(BaseHTTPRequestHandler):
        def log_message(self, *a):
            pass

        def send(self, code, body=b"", kind="application/json", extra=None):
            self.send_response(code)
            self.send_header("Content-Type", kind)
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "no-store")
            for k, v in (extra or {}).items():
                self.send_header(k, v)
            self.end_headers()
            if self.command != "HEAD":
                self.wfile.write(body)

        def path_in(self):
            p = urllib.parse.unquote(self.path.split("?")[0])  # photos with accents in their names (PER-141)
            if not p.startswith(f"/{key}/"):
                return None
            return p[len(key) + 2:]

        def do_GET(self):
            p = self.path_in()
            if p is None:
                return self.send(404, b"not found", "text/plain")
            if p == "":
                return self.send(200, (PAGE / "index.html").read_bytes(), "text/html; charset=utf-8")
            if p == "api/state":
                return self.send(200, json.dumps(state, ensure_ascii=False).encode())
            if p == "api/status":
                j = job["now"]
                return self.send(200, json.dumps(j.status() if j else {"phase": "idle"}).encode())
            base, rel = (PAGE, p[2:]) if p.startswith("s/") else (film_dir, p[2:]) if p.startswith("f/") else (None, "")
            f = (base / rel).resolve() if base else None
            if not f or not f.is_file() or base.resolve() not in f.parents:
                return self.send(404, b"not found", "text/plain")
            self.file(f)

        do_HEAD = do_GET

        def file(self, f: Path):  # with Range, so Safari plays the film
            size, kind = f.stat().st_size, mimetypes.guess_type(f.name)[0] or "application/octet-stream"
            m = re.match(r"bytes=(\d*)-(\d*)", self.headers.get("Range", ""))
            if not m:
                return self.send(200, f.read_bytes(), kind, {"Accept-Ranges": "bytes"})
            a = int(m.group(1)) if m.group(1) else max(0, size - int(m.group(2)))
            b = int(m.group(2)) if m.group(1) and m.group(2) else size - 1
            b = min(b, size - 1)
            with f.open("rb") as fh:
                fh.seek(a)
                body = fh.read(b - a + 1)
            self.send(206, body, kind, {"Accept-Ranges": "bytes", "Content-Range": f"bytes {a}-{b}/{size}"})

        def do_POST(self):
            p = self.path_in()
            body = self.rfile.read(int(self.headers.get("Content-Length") or 0))
            if p == "api/state":
                with lock:
                    new = json.loads(body)
                    for k in ("look", "format", "gallery", "story"):
                        if k in new:
                            state[k] = new[k]
                    save()
                return self.send(200, b'{"ok": true}')
            if p == "api/generate":
                with lock:
                    if job["now"] and job["now"].phase in ("start", "render", "sound"):
                        return self.send(409, b'{"error": "a film is being made"}')
                    story = compose(state)
                    if len(story["stops"]) < 2:
                        return self.send(400, b'{"error": "at least two stops"}')
                    (film_dir / "story.json").write_text(json.dumps(story, ensure_ascii=False, indent=1))
                    job["now"] = Job(film_dir, state["look"], state["format"] == "portrait")
                return self.send(200, b'{"ok": true}')
            self.send(404, b"not found", "text/plain")

    srv = ThreadingHTTPServer(("127.0.0.1", port), H)
    print(f"film studio: http://{link_host}:{port}/{key}/  (private link; Ctrl-C stops it)", flush=True)
    srv.serve_forever()
