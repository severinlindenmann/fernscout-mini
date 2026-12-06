import fs from "node:fs";
import path from "node:path";
import sharp from "sharp";
import { dataDir } from "../app/dataDir.ts";
import { mapClipMm, type MappedPoint } from "./plan.ts";
import { routeMapFrame } from "./routeMap.ts";
import type { MapStyle } from "./options.ts";
import type { BookSpec, RectMm } from "./spec.ts";

/**
 * The shadow-only relief layer under a photobook's route map — B2217.
 *
 * No API key: AWS's "Terrarium" elevation tiles
 * (https://github.com/tilezen/joerd) are public and keyless, which is what
 * makes this something a self-hoster can turn on at all. Every network call
 * this file makes is the one `fetchTile` wraps, timed out and cached to disk
 * under `dataDir()` — never `content/`, so a relief tile is never in a
 * journal's own export or backup — and every failure (a timeout, a 404, a
 * malformed PNG, a route that crosses the antimeridian) returns `null` rather
 * than throwing: the caller draws the map exactly as it did before this file
 * existed. The capability gate itself lives in `lib/capabilities.ts`
 * (`mapRelief`) and is checked by the caller, not here — this module does not
 * know what a journal or a username is, the same separation `weatherFetch.ts`
 * keeps from `lib/weather.ts`.
 *
 * The maths: `routeMapFrame` (`routeMap.ts`) is the *exact* fit the vector
 * map itself draws with, so a pixel's own lat/lng is asked of the same
 * projection the coastline was projected through, not a second copy of it.
 * Terrarium's elevation decode, the Horn hillshade and the shadow-only
 * formula are all the ticket's own — see `viz/relief-composite-v2.ts` and
 * `relief/relief_equirect.py` in the research session's scratchpad, which
 * this ports from Python/GDAL to plain TypeScript arithmetic plus `sharp` for
 * nothing but PNG decode/encode.
 */

const TILE_URL = (z: number, x: number, y: number) =>
  `https://s3.amazonaws.com/elevation-tiles-prod/terrarium/${z}/${x}/${y}.png`;

const FETCH_TIMEOUT_MS = 8_000;

/**
 * B2217's own instruction: cap the number of tiles a page may fetch. Wins
 * over the source-resolution target below when the two disagree — a
 * coarser relief is a better failure than fetching without bound.
 *
 * Reopened 2026-09-24. 16 (chosen before `frameLatLngBounds` existed, on
 * the too-narrow stops-only box) was demoting a real book's frame from a
 * source resolution the zoom search itself asked for down to z9 — about
 * 500 source px across a page printed at ~2400, visibly soft at 100%.
 * 64 is the number that let the same frame reach the zoom `pickZoomAndRange`
 * actually wants (see `TARGET_RESOLUTION_FRACTION` below) rather than the
 * cap overriding it every time.
 */
const MAX_TILES = 64;

/** The zoom search never goes above this — Terrarium's own coverage runs out
 * well past what a single route-map frame could ever need. */
const MAX_ZOOM = 13;

/** Terrarium tiles are 256 px squares at every zoom. */
const TILE_PX = 256;

/** How many tiles `loadMosaic` fetches at once — B2217's reopening. Serial
 * fetching of up to `MAX_TILES` tiles, even from cache-warm disk, was the
 * dominant cost of a relief fetch; a small concurrency pool (not "all at
 * once", which would hammer AWS's own bucket harder than one page needs to)
 * cuts it by roughly this factor. `FETCH_TIMEOUT_MS` is unchanged and still
 * applies per tile. */
const TILE_FETCH_CONCURRENCY = 6;

/**
 * The mask's own resolution — B2217's "at least print resolution (300 dpi
 * at the page size)", read literally, for both axes of `clip` rather than
 * one fixed long edge. First shipped as a flat 720 px cap, which is ~90dpi
 * on a ~200mm page; a real PDF evidence render at that resolution embedded
 * as a JPEG SMask printed with visible horizontal banding poppler's own
 * resampling made worse by upscaling roughly 1.7×. `reliefDataUri` (the
 * browser's own, much smaller need) downsamples from this, so one fetch and
 * one hillshade computation still feeds both renderers — B2217's own
 * "compute once" rule, just with the resizing pushed to the cheap step
 * rather than the expensive one.
 */
const PRINT_DPI = 300;
/** A ceiling on `PRINT_DPI`'s own arithmetic — ponytail: a plain cap rather
 * than a real memory/time budget, so an oversized book trim cannot turn one
 * route page into a multi-hundred-megapixel raster. No shipped trim
 * (`paid/photobook/lib/photobook/spec.ts`'s `BOOK_SIZES`) comes close to it. */
const MAX_OUTPUT_PX = 3600;

const AZIMUTH_DEG = 315;
const ALTITUDE_DEG = 45;
/** How much a fully-shadowed slope darkens paper — B2217's own number. */
const K = 0.45;

const ZENITH_RAD = ((90 - ALTITUDE_DEG) * Math.PI) / 180;
const AZIMUTH_RAD = (() => {
  let az = 360 - AZIMUTH_DEG + 90;
  if (az >= 360) az -= 360;
  return (az * Math.PI) / 180;
})();
/** The Horn hillshade of perfectly flat ground at this azimuth/altitude —
 * slope 0 leaves only `cos(zenith)`. B2217's keeper: shadow mapping must
 * leave flat ground at exactly the mask's own "untouched" value. */
export const FLAT_HILLSHADE = 255 * Math.cos(ZENITH_RAD);

export type ReliefMask = {
  width: number;
  height: number;
  /** Row-major, one byte per pixel. 255 = untouched paper (flat or
   * sun-facing ground); lower values are how much a shadowed slope darkens
   * it. Never anything but 0-255. */
  mask: Uint8Array;
  /** The trim-relative mm box (y-up) this raster exactly covers — the
   * page's own map `clip`, so the caller can place it with no further
   * arithmetic. */
  clip: RectMm;
  /** The real ground this raster covers, in lat/lng — B2260. The same box
   * `frameLatLngBounds` computed to know which tiles to fetch, carried back
   * out so a caller (`build.ts`'s relief pre-pass) can say which of the
   * colophon's regional elevation credits this frame actually earned,
   * without asking this module to know what a colophon is. */
  bounds: { minLat: number; maxLat: number; minLng: number; maxLng: number };
};

// ---------------------------------------------------------------------------
// Slippy-tile / Web Mercator arithmetic
// ---------------------------------------------------------------------------

function tilePx(lat: number, lng: number, z: number): { x: number; y: number } {
  const n = 2 ** z;
  const x = ((lng + 180) / 360) * n * TILE_PX;
  const latRad = (lat * Math.PI) / 180;
  const y = ((1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2) * n * TILE_PX;
  return { x, y };
}

/** Global pixel row → latitude, radians — the inverse of `tilePx`'s own y. */
function rowLatRad(globalY: number, z: number): number {
  const n = 2 ** z;
  const yFrac = globalY / (TILE_PX * n);
  return Math.atan(Math.sinh(Math.PI * (1 - 2 * yFrac)));
}

/** The Web Mercator sphere's own radius, metres — the same one `tilePx`'s
 * projection assumes. Named rather than folded into `WEB_MERCATOR_C0` below,
 * so that constant reads as an actual derivation instead of a copied magic
 * number (and never accidentally collides with `test/depersonalised.test.ts`'s
 * phone-shaped-literal guard the way the folded digit string once did). */
const WEB_MERCATOR_RADIUS_M = 6_378_137;

/** Ground metres per pixel at zoom 0 (one 256 px tile spans the whole
 * equator) — the constant every "metres per pixel" formula for this
 * projection is built from. */
const WEB_MERCATOR_C0 = (2 * Math.PI * WEB_MERCATOR_RADIUS_M) / TILE_PX;

/** Metres per pixel at a given latitude and zoom — Web Mercator's own
 * distortion, read off per mosaic row rather than assumed constant, per the
 * ticket's own instruction. */
function metersPerPixel(latRad: number, z: number): number {
  return (WEB_MERCATOR_C0 * Math.cos(latRad)) / 2 ** z;
}

type TileRange = { z: number; x0: number; x1: number; y0: number; y1: number };

/**
 * The smallest zoom that gets the frame's bounding box to at least
 * `minPx` pixels across, capped by `MAX_TILES` — B2217: "the zoom is chosen
 * so the frame gets at least print resolution", but never at the cost of
 * fetching more than the ticket's own tile cap.
 *
 * The cap is meant as a backstop, not the everyday answer — B2217, reopened
 * again 2026-09-24. When it *does* bind, that is worth knowing about (a
 * softer relief than the target asked for), so this logs once, with the
 * zoom it wanted against the zoom it settled for and why.
 */
function pickZoomAndRange(
  minLat: number,
  maxLat: number,
  minLng: number,
  maxLng: number,
  minPx: number,
): TileRange | null {
  if (!(maxLat > minLat) || !(maxLng > minLng) || maxLng - minLng > 180) return null;
  let z = 2;
  for (let candidate = 2; candidate <= MAX_ZOOM; candidate += 1) {
    const a = tilePx(maxLat, minLng, candidate);
    const b = tilePx(minLat, maxLng, candidate);
    z = candidate;
    if (Math.abs(b.x - a.x) >= minPx && Math.abs(b.y - a.y) >= minPx) break;
  }
  const wantedZ = z;
  for (; z >= 2; z -= 1) {
    const n = 2 ** z;
    const a = tilePx(maxLat, minLng, z);
    const b = tilePx(minLat, maxLng, z);
    const x0 = Math.max(0, Math.floor(a.x / TILE_PX));
    const x1 = Math.min(n - 1, Math.floor(b.x / TILE_PX));
    const y0 = Math.max(0, Math.floor(a.y / TILE_PX));
    const y1 = Math.min(n - 1, Math.floor(b.y / TILE_PX));
    const count = (x1 - x0 + 1) * (y1 - y0 + 1);
    if (count <= MAX_TILES || z === 2) {
      if (z < wantedZ) {
        console.warn(
          `photobook: relief zoom capped from z${wantedZ} to z${z} (${count} tiles, ` +
            `${MAX_TILES}-tile cap) — the frame is wide enough that the target resolution ` +
            `would have needed more tiles than the cap allows.`,
        );
      }
      return { z, x0, x1, y0, y1 };
    }
  }
  return null;
}

// ---------------------------------------------------------------------------
// Fetch + cache
// ---------------------------------------------------------------------------

function tileCachePath(z: number, x: number, y: number): string {
  return path.join(dataDir(), "relief", "tiles", String(z), String(x), `${y}.png`);
}

/** One tile, from disk if it is already there, from the network and then to
 * disk if not. `null` for anything that goes wrong — a caller that gets
 * `null` back treats the whole relief fetch as failed rather than drawing a
 * mosaic with a hole in it. */
async function fetchTile(z: number, x: number, y: number): Promise<Buffer | null> {
  const cachePath = tileCachePath(z, x, y);
  try {
    return await fs.promises.readFile(cachePath);
  } catch {
    // Not cached yet — fall through to the network.
  }
  try {
    const response = await fetch(TILE_URL(z, x, y), { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
    if (!response.ok) return null;
    const buf = Buffer.from(await response.arrayBuffer());
    await fs.promises.mkdir(path.dirname(cachePath), { recursive: true }).catch(() => undefined);
    await fs.promises.writeFile(cachePath, buf).catch(() => undefined);
    return buf;
  } catch {
    return null;
  }
}

type Mosaic = { z: number; x0: number; y0: number; width: number; height: number; dem: Float32Array };

/** Every tile in `range`, decoded (terrarium's own
 * `elevation = R*256 + G + B/256 - 32768`) and written into one DEM array —
 * B2217. Any single tile failing to fetch or decode fails the whole mosaic;
 * a relief raster with a hole in it is worse than no relief raster. */
/**
 * Runs `fn` over `items` with at most `limit` in flight at once — a plain
 * worker-pool, not a queue library: `MAX_TILES` tops out at 64 and this
 * needs no fairness or cancellation beyond "don't fetch them all at once".
 */
async function mapWithConcurrency<T, R>(items: readonly T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let next = 0;
  const worker = async () => {
    for (;;) {
      const i = next;
      next += 1;
      if (i >= items.length) return;
      results[i] = await fn(items[i]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

async function loadMosaic(range: TileRange): Promise<Mosaic | null> {
  const { z, x0, x1, y0, y1 } = range;
  const width = (x1 - x0 + 1) * TILE_PX;
  const height = (y1 - y0 + 1) * TILE_PX;
  const dem = new Float32Array(width * height);
  const tiles: { tx: number; ty: number }[] = [];
  for (let ty = y0; ty <= y1; ty += 1) {
    for (let tx = x0; tx <= x1; tx += 1) tiles.push({ tx, ty });
  }

  // `TILE_FETCH_CONCURRENCY` in flight, not all `MAX_TILES` at once —
  // B2217, reopened again 2026-09-24: serial fetching, even tile-cache-warm,
  // was the dominant cost of a relief fetch once the tile cap rose. Each
  // worker still writes into the shared `dem` array, but every tile owns a
  // disjoint rectangle of it, so concurrent writers never race.
  const ok = await mapWithConcurrency(tiles, TILE_FETCH_CONCURRENCY, async ({ tx, ty }) => {
    const buf = await fetchTile(z, tx, ty);
    if (!buf) return false;
    const decoded = await sharp(buf)
      .raw()
      .toBuffer({ resolveWithObject: true })
      .catch(() => null);
    if (!decoded) return false;
    const { data, info } = decoded;
    if (info.width !== TILE_PX || info.height !== TILE_PX) return false;
    const channels = info.channels;
    const ox = (tx - x0) * TILE_PX;
    const oy = (ty - y0) * TILE_PX;
    for (let py = 0; py < TILE_PX; py += 1) {
      for (let px = 0; px < TILE_PX; px += 1) {
        const idx = (py * TILE_PX + px) * channels;
        const r = data[idx];
        const g = data[idx + 1];
        const b = data[idx + 2];
        const elevation = r * 256 + g + b / 256 - 32768;
        dem[(oy + py) * width + (ox + px)] = elevation;
      }
    }
    return true;
  });
  if (ok.some((succeeded) => !succeeded)) return null;
  return { z, x0, y0, width, height, dem };
}

// ---------------------------------------------------------------------------
// Horn hillshade
// ---------------------------------------------------------------------------

/**
 * ESRI's own Horn hillshade formula — the 3×3-kernel slope/aspect, not a
 * plain central-difference gradient, per the ticket's "Horn hillshade,
 * azimuth 315°, altitude 45°".
 */
function hornHillshade(dzdx: number, dzdy: number): number {
  const slopeRad = Math.atan(Math.sqrt(dzdx * dzdx + dzdy * dzdy));
  let aspectRad: number;
  if (dzdx !== 0) {
    aspectRad = Math.atan2(dzdy, -dzdx);
    if (aspectRad < 0) aspectRad += 2 * Math.PI;
  } else {
    aspectRad = dzdy > 0 ? Math.PI / 2 : dzdy < 0 ? (3 * Math.PI) / 2 : 0;
  }
  const hs =
    255 *
    (Math.cos(ZENITH_RAD) * Math.cos(slopeRad) +
      Math.sin(ZENITH_RAD) * Math.sin(slopeRad) * Math.cos(AZIMUTH_RAD - aspectRad));
  return Math.max(0, hs);
}

/** Hillshade over the whole mosaic, one Horn kernel per pixel, cellsize read
 * per row from that row's own latitude (B2217: "compute pixel spacing in
 * metres per tile row from latitude") — edges clamp to the nearest real
 * pixel rather than reading past the mosaic. */
function hillshadeMosaic(mosaic: Mosaic): Float32Array {
  const { width, height, dem, z, y0 } = mosaic;
  const out = new Float32Array(width * height);
  const at = (x: number, y: number) => dem[Math.min(height - 1, Math.max(0, y)) * width + Math.min(width - 1, Math.max(0, x))];
  for (let y = 0; y < height; y += 1) {
    const latRad = rowLatRad(y0 * TILE_PX + y, z);
    const cellsize = Math.max(metersPerPixel(latRad, z), 1e-6);
    for (let x = 0; x < width; x += 1) {
      const z1 = at(x - 1, y - 1);
      const z2 = at(x, y - 1);
      const z3 = at(x + 1, y - 1);
      const z4 = at(x - 1, y);
      const z6 = at(x + 1, y);
      const z7 = at(x - 1, y + 1);
      const z8 = at(x, y + 1);
      const z9 = at(x + 1, y + 1);
      const dzdx = (z3 + 2 * z6 + z9 - (z1 + 2 * z4 + z7)) / (8 * cellsize);
      const dzdy = (z7 + 2 * z8 + z9 - (z1 + 2 * z2 + z3)) / (8 * cellsize);
      out[y * width + x] = hornHillshade(dzdx, dzdy);
    }
  }
  return out;
}

function sampleBilinear(field: Float32Array, width: number, height: number, x: number, y: number): number | null {
  if (x < 0 || y < 0 || x > width - 1 || y > height - 1) return null;
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  const x1 = Math.min(width - 1, x0 + 1);
  const y1 = Math.min(height - 1, y0 + 1);
  const tx = x - x0;
  const ty = y - y0;
  const v = (px: number, py: number) => field[py * width + px];
  const top = v(x0, y0) * (1 - tx) + v(x1, y0) * tx;
  const bottom = v(x0, y1) * (1 - tx) + v(x1, y1) * tx;
  return top * (1 - ty) + bottom * ty;
}

/** The ticket's own shadow-only formula: paper stays untouched (255) at or
 * above `FLAT_HILLSHADE`, and darkens by up to `k` below it. Exported for the
 * keeper that pins flat ground to exactly 255. */
export function shadowMask(hillshade: number): number {
  if (hillshade >= FLAT_HILLSHADE) return 255;
  const out = 1 - (K * (FLAT_HILLSHADE - hillshade)) / FLAT_HILLSHADE;
  return Math.max(0, Math.min(255, Math.round(out * 255)));
}

// ---------------------------------------------------------------------------
// The public entry point
// ---------------------------------------------------------------------------

/** Sampled per edge (so 4× this many samples in all) when inverse-projecting
 * the frame's own box back to lat/lng — enough that a curved projection's
 * edge (never a straight line in lat/lng once inverted) is well approximated
 * by the samples' own min/max, without the cost of a per-output-pixel scan
 * just to find a bounding box. */
const FRAME_EDGE_SAMPLES = 33;

/**
 * The real ground the page's own box shows, in lat/lng — B2217, reopened
 * 2026-09-24. `fetchRouteRelief` used to build its tile-fetch box from the
 * *stops'* own lat/lng bounding box, padded by a flat 30%. That is not the
 * frame: `fitGeoProjection` fits the stops into `clip` by the *constraining*
 * axis (`Math.min(box.width / paddedW, box.height / paddedH)`), so a route
 * that is narrow in one direction on a square page shows far more ground
 * along that axis than the stops' own span suggests — the real book's
 * Susten Pass–Grimsel Pass–Domodossola–Andermatt page is a nearly
 * north–south line on a square page, and the relief covered only the
 * vertical band its stops' longitudes spanned, with a hard edge where the
 * fetched tiles ran out and the Eiger/Jungfrau to the west and Lago
 * Maggiore to the east sampled nothing.
 *
 * So this asks the box itself, not the stops: every output pixel is already
 * inverse-projected through `fit.invert` in `fetchRouteRelief` below, and
 * this samples the same way along the box's four edges (the projection is
 * not rectangular in lat/lng, so a straight mm edge is a curve once
 * inverted — corners alone would miss ground a curved edge bulges into).
 * `null` only when every sample falls behind the projection's own horizon,
 * which `fetchRouteRelief` already treats as "no frame".
 */
export function frameLatLngBounds(
  clip: RectMm,
  offsetXMm: number,
  fit: { invert: (mmX: number, mmY: number) => [number, number] | null },
): { minLat: number; maxLat: number; minLng: number; maxLng: number } | null {
  const lats: number[] = [];
  const lngs: number[] = [];
  const sample = (mmX: number, mmY: number) => {
    const inv = fit.invert(mmX + offsetXMm, mmY);
    if (inv) {
      lats.push(inv[0]);
      lngs.push(inv[1]);
    }
  };
  for (let i = 0; i < FRAME_EDGE_SAMPLES; i += 1) {
    const t = i / (FRAME_EDGE_SAMPLES - 1);
    sample(clip.x + t * clip.width, clip.y);
    sample(clip.x + t * clip.width, clip.y + clip.height);
    sample(clip.x, clip.y + t * clip.height);
    sample(clip.x + clip.width, clip.y + t * clip.height);
  }
  if (lats.length === 0) return null;
  return {
    minLat: Math.min(...lats),
    maxLat: Math.max(...lats),
    minLng: Math.min(...lngs),
    maxLng: Math.max(...lngs),
  };
}

/**
 * One route page's relief raster, or `null`.
 *
 * `null` covers every case that must leave the map exactly as it printed
 * before this ticket: `enabled` is false (the capability is off, or the
 * caller decided not to ask), the route has no frame, the frame crosses the
 * antimeridian, a tile 404s or times out, or the decoded PNG is not the tile
 * shape expected. Nothing here throws.
 */
export async function fetchRouteRelief(
  spec: BookSpec,
  points: MappedPoint[],
  half: "left" | "right" | "full",
  mapStyle: MapStyle,
  titleBand: { topMm: number } | undefined,
  enabled: boolean,
): Promise<ReliefMask | null> {
  if (!enabled) return null;
  const frame = routeMapFrame(spec, points, half, mapStyle, titleBand);
  if (!frame) return null;
  const { fit, offsetXMm } = frame;
  const baseClip = mapClipMm(spec, half);
  const clip = titleBand
    ? { ...baseClip, y: titleBand.topMm, height: baseClip.y + baseClip.height - titleBand.topMm }
    : baseClip;
  if (clip.width <= 0 || clip.height <= 0) return null;

  // The box's own ground, not the stops' — `frameLatLngBounds`'s own comment
  // has the whole reasoning. A small margin on top of that (5%, at least a
  // tenth of a degree) rather than none: the edge samples are 33 per side,
  // not infinite, and a curved projection's true extent can bulge a little
  // past its own sampled points between them.
  const bounds = frameLatLngBounds(clip, offsetXMm, fit);
  if (!bounds) return null;
  const marginLat = Math.max((bounds.maxLat - bounds.minLat) * 0.05, 0.1);
  const marginLng = Math.max((bounds.maxLng - bounds.minLng) * 0.05, 0.1);
  const minLat = bounds.minLat - marginLat;
  const maxLat = bounds.maxLat + marginLat;
  const minLng = bounds.minLng - marginLng;
  const maxLng = bounds.maxLng + marginLng;

  // At least `TARGET_RESOLUTION_FRACTION` of the print pixel width across
  // the frame — coordinator review 2026-09-24. The full `PRINT_DPI` figure
  // (what this asked for until now) is what `width`/`height` below actually
  // render at; asking the *source* for the same number is why a soft
  // fallback (see `pickZoomAndRange`'s own `MAX_TILES`) always ends up
  // binding on anything but a compact frame. Half of print resolution — a
  // bilinear-sampled shadow mask, not fine line work — still reads sharp at
  // 100%, and a shipped-example frame that needed z9 at the old MAX_TILES=16
  // reaches z10–11 at this target with the raised cap.
  const TARGET_RESOLUTION_FRACTION = 0.5;
  const targetPxAcross = (Math.max(clip.width, clip.height) / 25.4) * PRINT_DPI * TARGET_RESOLUTION_FRACTION;
  const range = pickZoomAndRange(minLat, maxLat, minLng, maxLng, targetPxAcross);
  if (!range) return null;

  const mosaic = await loadMosaic(range);
  if (!mosaic) return null;
  const hillshade = hillshadeMosaic(mosaic);

  // Both axes at `PRINT_DPI`, independently — `clip` is not always square
  // (a spread's half-page route map, a title page's band-shortened one), and
  // a single long-edge figure would leave the short axis softer than print.
  const width = Math.min(MAX_OUTPUT_PX, Math.max(1, Math.round((clip.width / 25.4) * PRINT_DPI)));
  const height = Math.min(MAX_OUTPUT_PX, Math.max(1, Math.round((clip.height / 25.4) * PRINT_DPI)));
  const mask = new Uint8Array(width * height);
  const n = 2 ** mosaic.z;

  for (let py = 0; py < height; py += 1) {
    // trim-relative mm, y upwards — the same convention every other shape in
    // this folder is written in. Row 0 of the raster is the top of the box.
    const mmY = clip.y + clip.height - ((py + 0.5) / height) * clip.height;
    for (let px = 0; px < width; px += 1) {
      const mmX = clip.x + ((px + 0.5) / width) * clip.width;
      let value = 255;
      const inv = fit.invert(mmX + offsetXMm, mmY);
      if (inv) {
        const [lat, lng] = inv;
        const latRad = (lat * Math.PI) / 180;
        const gx = ((lng + 180) / 360) * n * TILE_PX;
        const gy = ((1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2) * n * TILE_PX;
        const localX = gx - mosaic.x0 * TILE_PX;
        const localY = gy - mosaic.y0 * TILE_PX;
        const sampled = sampleBilinear(hillshade, mosaic.width, mosaic.height, localX, localY);
        value = sampled === null ? 255 : shadowMask(sampled);
      }
      mask[py * width + px] = value;
    }
  }

  return { width, height, mask, clip, bounds };
}

// ---------------------------------------------------------------------------
// Encoding — each renderer's own shape, from the same mask
// ---------------------------------------------------------------------------

/**
 * A browser screen's own need — nowhere near `PRINT_DPI` — so the mask this
 * function actually encodes is downsampled to this on its longer edge first.
 * ~900 px is comfortably sharper than any book page renders at in the
 * composer (`PREVIEW_WIDTH` in `paid/photobook/routes/[user]/photobook/preview/route.ts` is
 * 828 for a whole *photograph*), so nothing about the preview looks blurrier
 * for this than the fetch and hillshade were still computed at print detail.
 */
const PREVIEW_LONG_EDGE_PX = 900;

/**
 * The mask as an RGBA PNG data URI — solid black, alpha carrying the shadow —
 * for `preview.ts`'s `<image>`. A browser composites alpha natively, so
 * "flat ground stays paper colour" needs nothing cleverer than `alpha = 0`
 * where `mask` is 255. Downsampled to `PREVIEW_LONG_EDGE_PX` first: the mask
 * itself is fetched and computed at `PRINT_DPI`, and a browser tab has no
 * use for that many pixels of an alpha channel.
 */
export async function reliefDataUri(relief: ReliefMask): Promise<string> {
  const { width, height, mask } = relief;
  const rgba = Buffer.alloc(width * height * 4);
  for (let i = 0; i < mask.length; i += 1) {
    const alpha = 255 - mask[i];
    rgba[i * 4] = 0;
    rgba[i * 4 + 1] = 0;
    rgba[i * 4 + 2] = 0;
    rgba[i * 4 + 3] = alpha;
  }
  let image = sharp(rgba, { raw: { width, height, channels: 4 } });
  const longEdge = Math.max(width, height);
  if (longEdge > PREVIEW_LONG_EDGE_PX) {
    const scale = PREVIEW_LONG_EDGE_PX / longEdge;
    image = image.resize(Math.max(1, Math.round(width * scale)), Math.max(1, Math.round(height * scale)));
  }
  const png = await image.png().toBuffer();
  return `data:image/png;base64,${png.toString("base64")}`;
}

/**
 * The mask at print resolution, split into what `render.ts`'s minimal PDF
 * writer needs — B2217, reopened. `alpha` is **raw** grayscale bytes, one
 * per pixel, deflated by `paid/printOrder/lib/postcard/pdf.ts` at write time rather than
 * JPEG-encoded here: see `JpegImage.smask`'s own comment for why a second
 * JPEG is what produced the striping this reopening fixes. `base` stays a
 * tiny solid-colour JPEG — a flat fill has no detail for DCT to lose, and
 * `PdfBuilder`'s `cm` matrix stretches it to the page regardless of its own
 * pixel size, so it costs nothing to leave small.
 */
export async function reliefPdfPlanes(
  relief: ReliefMask,
): Promise<{ baseJpeg: Uint8Array; alpha: Uint8Array; width: number; height: number }> {
  const { width, height, mask } = relief;
  const alpha = Buffer.alloc(width * height);
  for (let i = 0; i < mask.length; i += 1) alpha[i] = 255 - mask[i];
  const baseJpeg = await sharp({ create: { width: 8, height: 8, channels: 3, background: { r: 0, g: 0, b: 0 } } })
    .jpeg({ quality: 90 })
    .toBuffer();
  return { baseJpeg, alpha, width, height };
}
