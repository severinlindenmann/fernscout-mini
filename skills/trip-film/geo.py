"""Land and water for the trip films: so a car, train or walk never crosses a lake or the sea, and a boat never
sails over land.

The map is Natural Earth 10m (land, minor islands, lakes; public domain), fetched once into a cache folder
(TRIP_FILM_GEO, else skills/trip-film/.geo). Three things use it:
  - water_route(a, b): a boat's way over water between two places (A* on a small water grid);
  - surface(coords, mode): the stretches of a leg where the vehicle must change (a ferry on a road trip -> boat,
    land on a boat trip -> car), as [from, to, vehicle] fractions of the leg's length;
  - problems(...): what is still wrong with a leg, in plain words (the `film.py check` step).
It needs shapely and pyshp; without them (or offline) the film is made as before, with a warning.
"""
from __future__ import annotations

import heapq
import io
import math
import os
import urllib.request
import zipfile
from pathlib import Path

HERE = Path(__file__).resolve().parent
CACHE = Path(os.environ.get("TRIP_FILM_GEO") or HERE / ".geo")
LAYERS = ("ne_10m_land", "ne_10m_minor_islands", "ne_10m_lakes")
URL = "https://naciscdn.org/naturalearth/10m/physical/{}.zip"
FERRY_KM = 1.5   # a stretch of water shorter than this on a road is a bridge or the coarse coastline, not a ferry
OFFSHORE_KM = .6  # ... and so is one that never gets this far from the shore


def km(a, b):
    """Distance in km between two [lng, lat] points."""
    R = math.pi / 180
    d = math.sin((b[1] - a[1]) * R / 2) ** 2 + math.cos(a[1] * R) * math.cos(b[1] * R) * math.sin((b[0] - a[0]) * R / 2) ** 2
    return 12742 * math.asin(math.sqrt(min(1, d)))


def fetch(cache: Path = CACHE) -> Path:
    cache.mkdir(parents=True, exist_ok=True)
    for name in LAYERS:
        if not (cache / f"{name}.shp").exists():
            req = urllib.request.Request(URL.format(name), headers={"User-Agent": "fernscout-mini trip-film"})
            with urllib.request.urlopen(req, timeout=120) as r:
                zipfile.ZipFile(io.BytesIO(r.read())).extractall(cache)
    return cache


class Map:
    """Land and lakes, with fast lookups (shapely 2)."""

    def __init__(self, cache: Path = CACHE):
        import shapefile  # pyshp
        from shapely.geometry import shape
        from shapely.strtree import STRtree
        cache = fetch(cache)
        read = lambda n: [shape(s.__geo_interface__) for s in shapefile.Reader(str(cache / n)).shapes()]
        self.land = read("ne_10m_land") + read("ne_10m_minor_islands")
        self.lakes = read("ne_10m_lakes")
        self.tl, self.tk = STRtree(self.land), STRtree(self.lakes)

    def _clip(self, box):
        from shapely.geometry import box as Box
        from shapely.ops import unary_union
        b = Box(*box)
        land = unary_union([self.land[i].intersection(b) for i in self.tl.query(b)] or [Box(0, 0, 0, 0)])
        lakes = unary_union([self.lakes[i].intersection(b) for i in self.tk.query(b)] or [Box(0, 0, 0, 0)])
        return land.difference(lakes)  # dry land only

    def wet(self, pts):
        """True for each [lng, lat] that is in the sea or a lake."""
        import numpy as np
        import shapely
        pts = np.asarray(pts, float)
        pad = .05
        dry = self._clip((pts[:, 0].min() - pad, pts[:, 1].min() - pad, pts[:, 0].max() + pad, pts[:, 1].max() + pad))
        return ~shapely.contains_xy(dry, pts[:, 0], pts[:, 1]), dry

    def shore_km(self, dry, p, wet: bool):
        """How far a point is from the shore, in km (on the water side when wet, inland when not)."""
        from shapely.geometry import Point
        q = Point(p)
        d = dry.boundary.distance(q) if wet else (dry.boundary.distance(q) if dry.covers(q) else 0)
        return d * 111 * max(.2, math.cos(math.radians(p[1]))) if d else 0

    def water_route(self, a, b, cells=360):
        """A boat's way over water from a to b ([lng, lat]), or None when they are not on the same water.
        Returns (coords, start_km, end_km): how far a and b lie from the water the route starts and ends on.
        When the small box around both has no way (round a cape), it looks again in a box three times as wide."""
        return self._water_route(a, b, cells, .35) or self._water_route(a, b, cells, 1.2)

    def _water_route(self, a, b, cells, grow):
        import numpy as np
        import shapely
        from scipy import ndimage
        span = max(abs(a[0] - b[0]), abs(a[1] - b[1]), .05)
        pad = span * grow + .03
        x0, x1 = min(a[0], b[0]) - pad, max(a[0], b[0]) + pad
        y0, y1 = min(a[1], b[1]) - pad, max(a[1], b[1]) + pad
        sx = (x1 - x0) / cells
        ny = max(8, int((y1 - y0) / sx))
        xs, ys = x0 + (np.arange(cells) + .5) * sx, y0 + (np.arange(ny) + .5) * sx
        gx, gy = np.meshgrid(xs, ys)
        dry = self._clip((x0, y0, x1, y1))
        water = ~shapely.contains_xy(dry, gx, gy)
        if water.sum() < 4:
            return None
        cos = max(.2, math.cos(math.radians((y0 + y1) / 2)))
        cell_km = sx * 111 * cos
        # snap each end to the nearest water cell
        dist, (iy, ix) = ndimage.distance_transform_edt(~water, return_indices=True)
        ends = []
        for p in (a, b):
            r, c = int(np.clip((p[1] - y0) / sx, 0, ny - 1)), int(np.clip((p[0] - x0) / sx, 0, cells - 1))
            ends.append(((int(iy[r, c]), int(ix[r, c])), dist[r, c] * cell_km))
        (s, s_km), (g, g_km) = ends
        # keep off the shore a little: cells next to land cost more
        shore = ndimage.distance_transform_edt(water)
        cost = 1 + 1.5 / (shore + .5)
        INF = float("inf")
        best = np.full(water.shape, INF)
        came = {}
        best[s] = 0
        h = lambda n: math.hypot(n[0] - g[0], n[1] - g[1])
        todo = [(h(s), s)]
        steps = [(-1, 0, 1), (1, 0, 1), (0, -1, 1), (0, 1, 1), (-1, -1, 1.414), (-1, 1, 1.414), (1, -1, 1.414), (1, 1, 1.414)]
        while todo:
            _, n = heapq.heappop(todo)
            if n == g:
                break
            for dy, dx, w in steps:
                m = (n[0] + dy, n[1] + dx)
                if not (0 <= m[0] < ny and 0 <= m[1] < cells) or not water[m]:
                    continue
                v = best[n] + w * cost[m]
                if v < best[m]:
                    best[m] = v
                    came[m] = n
                    heapq.heappush(todo, (v + h(m), m))
        if g not in came and g != s:
            return None
        path, n = [g], g
        while n != s:
            n = came[n]
            path.append(n)
        path.reverse()
        pts = [[x0 + (c + .5) * sx, y0 + (r + .5) * sx] for r, c in path]
        pts = smooth(simplify(pts, sx * 1.5), 3)
        return pts, s_km, g_km

    def stretches(self, coords, step_km=.25):
        """The leg sampled every ~250 m: [(fraction, km since start, wet)] and the dry land around it."""
        cum, samples = [0.0], []
        for p, q in zip(coords, coords[1:]):
            cum.append(cum[-1] + km(p, q))
        total = cum[-1] or 1e-9
        for i, (p, q) in enumerate(zip(coords, coords[1:])):
            n = max(1, int((cum[i + 1] - cum[i]) / step_km))
            for j in range(n):
                t = j / n
                samples.append(([p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t], cum[i] + (cum[i + 1] - cum[i]) * t))
        samples.append((coords[-1], total))
        wet, dry = self.wet([s[0] for s in samples])
        return [(k / total, k, bool(w), p) for (p, k), w in zip(samples, wet)], dry, total


def runs(flags):
    """[(start index, end index, value)] of equal neighbours."""
    out, i = [], 0
    while i < len(flags):
        j = i
        while j + 1 < len(flags) and flags[j + 1] == flags[i]:
            j += 1
        out.append((i, j, flags[i]))
        i = j + 1
    return out


def surface_of(samples, mode, offshore, gps=False):
    """The stretches where the vehicle changes. samples: [(fraction, km, wet)]; offshore(i0, i1, wet) -> the
    farthest that stretch gets from the shore in km. Kept apart from Map so it can be tested without shapely.
    A stretch counts when it is long and gets well away from the shore (a GPS track also hugs coasts and crosses
    bridges, so it needs more); the crossings next to it with only a little island between join it."""
    long_km, off_km = (4.0, 1.5) if gps else (FERRY_KM, OFFSHORE_KM)
    other = (lambda w: not w) if mode == "boat" else (lambda w: w)
    rs = [(i0, i1, w, samples[i1][1] - samples[i0][1]) for i0, i1, w in runs([s[2] for s in samples])]
    seed = [other(w) and along >= long_km and offshore(i0, i1, w) >= off_km for i0, i1, w, along in rs]
    keep = list(seed)
    for k in [k for k, x in enumerate(seed) if x]:
        for step in (1, -1):
            j = k
            while 0 <= j + 2 * step < len(rs) and rs[j + step][3] < 1.5 and rs[j + 2 * step][3] >= 1:
                keep[j + step] = keep[j + 2 * step] = True
                j += 2 * step
    out = []
    for k, (i0, i1, w, along) in enumerate(rs):
        if not keep[k]:
            continue
        f0, f1 = round(samples[i0][0], 4), round(samples[i1][0], 4)
        if out and f0 - out[-1][1] < .03:
            out[-1][1] = f1
        else:
            out.append([f0, f1, "boat" if mode != "boat" else "car"])
    return [x for x in out if x[1] - x[0] >= .02]  # shorter is a flicker on screen


def surface(m: Map, coords, mode, gps=False):
    samples, dry, _ = m.stretches(coords)

    def offshore(i0, i1, w):
        idx = range(i0, i1 + 1, max(1, (i1 - i0) // 24))
        return max(m.shore_km(dry, samples[i][3], w) for i in idx)
    return surface_of([s[:3] for s in samples], mode, offshore, gps)


def simplify(pts, tol):
    """Douglas-Peucker in degrees."""
    if len(pts) < 3:
        return pts
    a, b = pts[0], pts[-1]
    dx, dy = b[0] - a[0], b[1] - a[1]
    n = math.hypot(dx, dy) or 1e-12
    far, k = -1, 0
    for i, p in enumerate(pts[1:-1], 1):
        d = abs(dy * (p[0] - a[0]) - dx * (p[1] - a[1])) / n
        if d > far:
            far, k = d, i
    if far <= tol:
        return [a, b]
    return simplify(pts[:k + 1], tol)[:-1] + simplify(pts[k:], tol)


def smooth(pts, rounds=2):
    """Chaikin corner cutting: a soft line instead of grid steps (ends kept)."""
    for _ in range(rounds):
        if len(pts) < 3:
            return pts
        out = [pts[0]]
        for p, q in zip(pts, pts[1:]):
            out += [[.75 * p[0] + .25 * q[0], .75 * p[1] + .25 * q[1]], [.25 * p[0] + .75 * q[0], .25 * p[1] + .75 * q[1]]]
        out.append(pts[-1])
        pts = out
    return pts
