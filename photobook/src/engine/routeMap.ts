/**
 * The close-up route map, as geometry — B1896.
 *
 * `charts.ts` says it at the top and this file is the same principle applied
 * to the one page it had not reached: **compute once, render twice.** The
 * "closeup" family ("closeup", "numbered", "chapters", "countries") used to
 * exist only inside `render.ts`, drawn straight into PDF operators, so the
 * composer's preview had nothing to draw from and drew the old plate-carrée
 * map instead — for every style, under a button that charges money. The owner
 * changed the map and the page did not move.
 *
 * So the whole of the arithmetic happens here, in millimetres from the trim
 * corner with y upwards, and comes out as the same `ChartShape` list both
 * renderers already walk. `render.ts` chooses ink and pushes operators;
 * `preview.ts` writes the identical marks as SVG. If the map is wrong it is
 * wrong in both, which is how it gets noticed before anything is printed.
 *
 * Not pure the way `charts.ts` is — it reads the baked world outline and the
 * Natural Earth basemap, both through the same loaders `render.ts` used — but
 * it writes no PDF and knows nothing about a page.
 */

import { contentBoxMm, mm, type BookSpec, type PageSide, type RectMm } from "./spec.ts";
import { measure } from "./text.ts";
import {
  chooseGeoProjection,
  excludeLongLegs,
  fitGeoProjection,
  mapClipMm,
  routeLabelPlacementsV2,
  typeScale,
  visitedCountries,
  MAP_SPACE,
  type CoverPlan,
  type GeoFit,
  type MappedPoint,
  type RouteLabelPlacementV2,
} from "./plan.ts";
import type { MapStyle } from "./options.ts";
import { countryPaths, landPaths } from "./worldland.ts";
import { basemapForRoute, peaksNear } from "../app/basemap.ts";
import { distanceKm, paddedFrameBox, placesInBox } from "../app/ingest/geo.ts";
import type { ChartShape, Tone } from "./charts.ts";

/** PDF points to millimetres. Stroke weights and the type scale are in
 * points; every box in this folder is in millimetres. */
const ptToMm = (points: number): number => points / mm(1);

/** How many towns and peaks `mapPlaces`/`mapTerrain` hand to the label
 * placer, largest/tallest first, once the on-page filter has already run —
 * B2049, B2211. Generous, the same way `lib/basemap.ts`'s own `MAX_TOWNS`
 * is: a crowded page runs out of room long before it runs out of
 * candidates, so this caps what reaches the placer, not what is queried. */
const MAX_DETAIL_TOWNS = 40;
const MAX_DETAIL_PEAKS = 20;
/** The candidate ceiling handed to the data query itself — generous enough
 * that ranking by population/height and truncating to `MAX_DETAIL_TOWNS`/
 * `MAX_DETAIL_PEAKS` never has to happen before the on-page filter runs
 * (B2211): truncating first threw away every candidate that was actually
 * visible in favour of bigger, further-off ones the padded query box still
 * reached. */
const QUERY_CANDIDATE_CEILING = 1000;

/**
 * Case- and diacritic-insensitive, for comparing a town candidate's name
 * against a stop's own — coordinator review 2026-09-24. GeoNames and a
 * journal's own spelling of the same place do not always agree on accents
 * or capitalisation ("Pokhara" against the record's own casing), and a
 * mismatch there is not a different place, so the comparison has to ignore
 * both.
 */
const normalizeName = (s: string): string =>
  s
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase();

/**
 * How close a town's own dot may sit to a stop's before the two are read as
 * the same place — coordinator review 2026-09-24. Roughly a stop's own dot
 * plus a town's, the same judgement the name check makes structurally: two
 * marks this close together are one place labelled twice, whatever the two
 * records happen to call it.
 */
const STOP_DUPLICATE_MM = 3;

/**
 * One page's map.
 *
 * Split because the printed page clips it: everything in `inside` is drawn
 * through `clip` (the land runs off the edge of the paper and is meant to),
 * and everything in `outside` — the caption, the numbered style's margin
 * list — is page furniture that sits on top of the trim.
 */
export type RouteMapShapes = { clip: RectMm; inside: ChartShape[]; outside: ChartShape[] };

/** A projected outline plus the box it lands in, so an off-page shape can be
 * dropped before either renderer is asked to draw it. */
type Projected = { d: string; minX: number; minY: number; maxX: number; maxY: number };

/**
 * The frame `routeMapShapes` fits the map into — extracted rather than
 * inlined twice, so `paid/photobook/lib/photobook/relief.ts` samples the *exact* registration
 * the vector map draws with rather than a second, independently-derived copy
 * of this arithmetic that could quietly drift from it (B2217).
 *
 * `null` only when `framePoints` comes back empty, the same case
 * `routeMapShapes` itself returns an empty page for.
 */
type RouteMapFrame = {
  framePoints: { lat: number; lng: number }[];
  fit: GeoFit;
  /** Subtracted from `fit.project`'s own x, added back before `fit.invert` —
   * the "right" half of a spread is fitted against the *whole* spread's box
   * and then shifted onto this page's own millimetres. */
  offsetXMm: number;
};

export function routeMapFrame(
  spec: BookSpec,
  points: MappedPoint[],
  half: "left" | "right" | "full",
  mapStyle: MapStyle,
  titleBand?: { topMm: number },
): RouteMapFrame | null {
  const framed = mapStyle === "countries" ? undefined : excludeLongLegs(points);
  const framePoints = framed ?? countryFrameLatLng(points);
  if (framePoints.length === 0) return null;
  const spreadWidthMm = half === "full" ? spec.size.trimWidthMm : spec.size.trimWidthMm * 2;
  const spreadBox = titleBand
    ? { x: 0, y: titleBand.topMm, width: spreadWidthMm, height: spec.size.trimHeightMm - titleBand.topMm }
    : { x: 0, y: 0, width: spreadWidthMm, height: spec.size.trimHeightMm };
  const offsetXMm = half === "right" ? spec.size.trimWidthMm : 0;
  const fit = fitGeoProjection(chooseGeoProjection(framePoints), framePoints, spreadBox);
  return { framePoints, fit, offsetXMm };
}

/**
 * `"M x,y L x,y Z"` in map space to the same syntax in trim-relative
 * millimetres. The syntax is kept rather than converted because both
 * renderers already parse it — `toPdfPath` in `worldland.ts` and `svgPath` in
 * `preview.ts` — so a path crosses this boundary as a string and each side
 * applies only its own coordinate flip.
 */
function project(d: string, to: (x: number, y: number) => [number, number]): Projected {
  const out: string[] = [];
  let op = "M";
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const token of d.match(/[MLZ]|-?\d+(?:\.\d+)?,-?\d+(?:\.\d+)?/g) ?? []) {
    if (token === "M" || token === "L") {
      op = token;
      continue;
    }
    if (token === "Z") {
      out.push("Z");
      continue;
    }
    const [sx, sy] = token.split(",");
    const [x, y] = to(Number(sx), Number(sy));
    out.push(`${op}${x.toFixed(2)},${y.toFixed(2)}`);
    op = "L";
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  return { d: out.join(" "), minX, minY, maxX, maxY };
}

/**
 * One leg of the route as a run of points along a gentle perpendicular bulge,
 * rather than a straight chord — the owner's shared feedback across every
 * style that draws a route: "the lines … feel too static, just straight
 * lines". The rotation sense is the same for every leg regardless of its own
 * direction, so the route reads as one hand-drawn stroke, and the bulge is
 * capped both as a fraction of the leg and in absolute size so it stays a
 * wobble rather than a fake road route.
 *
 * Sampled along the curve rather than emitted as a Bezier: the PDF writer has
 * a cubic operator and SVG has another, and one flattened polyline is the
 * same marks on both without a second curve implementation to keep in step.
 */
function curvedLeg(
  a: { x: number; y: number },
  b: { x: number; y: number },
): { x: number; y: number }[] {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len = Math.hypot(dx, dy);
  if (len < 1e-6) return [b];
  const bulge = Math.min(len * 0.07, 4);
  const apex = { x: (a.x + b.x) / 2 - (dy / len) * bulge, y: (a.y + b.y) / 2 + (dx / len) * bulge };
  const steps = 12;
  const out: { x: number; y: number }[] = [];
  for (let i = 1; i <= steps; i += 1) {
    const t = i / steps;
    const u = 1 - t;
    out.push({
      x: u * u * a.x + 2 * u * t * apex.x + t * t * b.x,
      y: u * u * a.y + 2 * u * t * apex.y + t * t * b.y,
    });
  }
  return out;
}

/**
 * How close two stops' own coordinates may sit and still read as "the same
 * place" when their names do not match exactly — B2229's reopening, the
 * same judgement `STOP_DUPLICATE_MM` makes for a town's dot against a
 * stop's, one layer up: real distance rather than a page's own millimetres,
 * because this asks about the ground, not the print.
 */
const SAME_PLACE_KM = 2;

/** A stop and an earlier stop are "the same place" by name (ignoring case
 * and diacritics, `normalizeName`'s own rule) or by nearness — B2229. */
function samePlace(
  a: { location: string; lat: number; lng: number },
  b: { location: string; lat: number; lng: number },
): boolean {
  if (normalizeName(a.location) === normalizeName(b.location)) return true;
  return distanceKm(a.lat, a.lng, b.lat, b.lng) <= SAME_PLACE_KM;
}

/**
 * Which legs of a route double back onto ground the trip already stood on
 * — B2229, reopened 2026-09-24.
 *
 * The previous rule was geometric: a leg dashed when its *reversed*
 * endpoints landed within 35% of its own length of some earlier leg's own.
 * That is a proximity test between two line segments, not a question about
 * the *trip* — Susten Pass → Grimsel Pass → Domodossola → Andermatt dashed
 * Domodossola → Andermatt on a real book, because that leg happens to run
 * roughly parallel and close to the Grimsel → Domodossola leg it never
 * retraced; Andermatt was never visited before.
 *
 * The rule now is deterministic and has nothing to do with the drawn
 * geometry: a leg is a "way back" exactly when its **end** stop is one the
 * trip already visited earlier in its own order (`samePlace`, above — the
 * same stop, or a coordinate within `SAME_PLACE_KM`), and its **start** is
 * not that same place, which excludes the trivial case of two consecutive
 * records for one stop. Matching against *every* earlier stop, not only the
 * immediately preceding leg, is what dashes both return legs of
 * A → B → A → C → A.
 */
export function findReturnLegs(
  points: readonly { location: string; lat: number; lng: number }[],
): (number | null)[] {
  const matches: (number | null)[] = new Array(Math.max(points.length - 1, 0)).fill(null);
  for (let i = 0; i < matches.length; i += 1) {
    const end = points[i + 1];
    if (samePlace(points[i], end)) continue;
    for (let j = 0; j <= i; j += 1) {
      if (samePlace(points[j], end)) {
        matches[i] = j;
        break;
      }
    }
  }
  return matches;
}

/**
 * The route polyline(s) for a stop list, with any return leg (see
 * {@link findReturnLegs}) split out and dashed — B2229. The bow stays
 * `curvedLeg`'s own; only the stroke changes, so an out-and-back route reads
 * as one line drawn twice rather than two parallel routes.
 */
function routePolylines(
  points: readonly { x: number; y: number; location: string; lat: number; lng: number }[],
  tone: Tone,
  widthMm: number,
): ChartShape[] {
  if (points.length < 2) return [];
  const matches = findReturnLegs(points);
  const out: ChartShape[] = [];
  let run: { x: number; y: number }[] = [points[0]];
  let dashing = matches[0] !== null;
  const flush = () => {
    if (run.length < 2) return;
    out.push({ kind: "polyline", points: run, tone, widthMm, ...(dashing ? { dashMm: widthMm * 1.5 } : {}) });
  };
  for (let i = 0; i < points.length - 1; i += 1) {
    const isReturn = matches[i] !== null;
    if (isReturn !== dashing) {
      flush();
      run = [points[i]];
      dashing = isReturn;
    }
    run.push(...curvedLeg(points[i], points[i + 1]));
  }
  flush();
  return out;
}

/** Every vertex of every visited country's own shape, as lat/lng — used to
 * frame the "countries" style on the shapes actually being filled, not on the
 * (much smaller) box the route's own dots happen to occupy. */
function countryFrameLatLng(points: readonly MappedPoint[]): { lat: number; lng: number }[] {
  const codes = new Set(visitedCountries(points).map((v) => v.countryCode ?? v.country));
  const out: { lat: number; lng: number }[] = [];
  for (const c of countryPaths()) {
    if (!codes.has(c.code)) continue;
    for (const m of c.d.matchAll(/(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)/g)) {
      out.push({
        lat: 90 - (Number(m[2]) / MAP_SPACE.height) * 180,
        lng: (Number(m[1]) / MAP_SPACE.width) * 360 - 180,
      });
    }
  }
  return out.length > 0 ? out : points.map((p) => ({ lat: p.lat, lng: p.lng }));
}

/**
 * Which stops open a chapter, for the "chapters" style — approximated, with
 * no new plumbing, as the first stop and every stop whose country differs
 * from the one before it. `chaptersOf` (plan.ts) groups by country in travel
 * order too, so this agrees with it on every trip that does not revisit a
 * country after leaving it.
 */
function chapterOpeningIndices(points: readonly MappedPoint[]): Set<number> {
  const out = new Set<number>();
  let last: string | undefined;
  points.forEach((p, i) => {
    const key = p.countryCode ?? p.country;
    if (i === 0 || key !== last) out.add(i);
    last = key;
  });
  return out;
}

/** A placed label: its paper halo, the glyphs, and — when it was pushed away
 * from its dot — the leader line back to it. */
function labelShapes(
  placement: RouteLabelPlacementV2,
  captionPt: number,
  widthMm: number,
): ChartShape[] {
  const out: ChartShape[] = [];
  if (placement.leader) {
    out.push({
      kind: "line",
      x1: placement.x,
      y1: placement.y,
      x2: placement.anchorX,
      y2: placement.anchorY,
      tone: "muted",
      widthMm: ptToMm(0.3),
    });
  }
  /**
   * The paper the name is read against — and exactly the box the placement
   * rule reserved for it (B1979).
   *
   * It used to be drawn from `anchorY - 1.2` while `routeLabelPlacementsV2`
   * kept its labels apart by a box of `anchorY ± 1.8`, so two names the rule
   * had correctly separated still printed with their haloes overlapping by
   * six tenths of a millimetre — which on the asia-2018 map is a stack of
   * white rectangles eating each other's descenders in one corner of Taiwan.
   * The halo is now the reserved box, so what the rule says does not collide
   * does not collide on paper either.
   */
  out.push({
    kind: "rect",
    x: placement.anchorX - 0.6,
    y: placement.anchorY - 1.8,
    width: widthMm + 1.2,
    height: 3.6,
    tone: "paper",
  });
  out.push({
    kind: "text",
    x: placement.anchorX,
    y: placement.anchorY - 1,
    text: placement.location,
    sizePt: captionPt,
    tone: "ink",
    weight: "bold",
  });
  return out;
}

/**
 * The "closeup" map family as shapes: a `d3-geo` projection chosen for the
 * frame's own shape, figure-ground land and water, the Natural Earth detail
 * layers, and `routeLabelPlacementsV2`'s collision rule. The four styles
 * share this pipeline and differ only in which stops are framed, which are
 * named, and what small extra each draws.
 */
function routeMapShapes(
  spec: BookSpec,
  points: MappedPoint[],
  half: "left" | "right" | "full",
  side: PageSide,
  caption: string,
  mapStyle: MapStyle,
  /**
   * Keeps only the first and last named stop — what a title page wants: the
   * journey's shape without the pile-up of names a dense trip produces.
   */
  sparseLabels = false,
  /** See `BookOptions.mapPlaces` — B2049. */
  mapPlaces = false,
  /** See `BookOptions.mapTerrain` — B2049. */
  mapTerrain = false,
  /**
   * The title page's own uncovered band — B2049. When given, both the
   * culling clip and the projection's fit box are raised to start at
   * `topMm` rather than at the trim's own foot, so the route is framed (and
   * drawn) only into the part of the page a paper band does not then cover.
   * `undefined` for every other caller: the route and chapter pages fit and
   * clip against the whole box exactly as they always have.
   */
  titleBand?: { topMm: number },
  /**
   * A relief raster's lookup key — B2217. Pushed as a `ChartShape` of
   * `kind: "image"` covering the whole `clip` box, last into `inside` —
   * see the shape's own push-site below for why *last*, not first, is what
   * "under the vector map" turns out to mean once every fill on this page is
   * opaque. `undefined` — the ordinary case — pushes nothing, and the map is
   * byte-for-byte what it always was.
   */
  reliefId?: string,
): RouteMapShapes {
  const type = typeScale(spec);
  const baseClip = mapClipMm(spec, half);
  const clip = titleBand
    ? { ...baseClip, y: titleBand.topMm, height: baseClip.y + baseClip.height - titleBand.topMm }
    : baseClip;
  const inside: ChartShape[] = [];
  const outside: ChartShape[] = [];

  // Water first, then land over it — figure-ground instead of the graticule
  // this style drops (B1813): the old map often read as an empty frame partly
  // because there was nothing under it but blank paper.
  inside.push({ kind: "rect", ...clip, tone: "water" });

  // `framed` is `undefined` for "countries" — computed through
  // `excludeLongLegs` only when that is the style actually framing on it —
  // so its type stays `MappedPoint[] | undefined` and `drawn` below narrows
  // without a cast, unlike `framePoints`, which also considers
  // `countryFrameLatLng`'s bare `{lat,lng}[]` and so keeps the union.
  const framed = mapStyle === "countries" ? undefined : excludeLongLegs(points);
  const frame = routeMapFrame(spec, points, half, mapStyle, titleBand);
  if (!frame) return { clip, inside, outside };
  const { framePoints, fit, offsetXMm } = frame;
  // What is *drawn* is what was framed — a stop the frame left out must not
  // send a line off the page to a place the map does not show (B2034). The
  // "countries" style frames on country shapes, so its drawn set is every
  // stop, as before.
  const drawn = framed ?? points;

  // Fitted against the whole *spread's* box, not this page's own clip box —
  // and both facing pages fit the identical `framePoints` into the identical
  // box, so the two calls are the same pure function on the same input and
  // produce one continuous map split across the fold rather than the whole
  // route drawn twice.
  const spreadWidthMm = half === "full" ? spec.size.trimWidthMm : spec.size.trimWidthMm * 2;
  const spreadBox = titleBand
    ? { x: 0, y: titleBand.topMm, width: spreadWidthMm, height: spec.size.trimHeightMm - titleBand.topMm }
    : { x: 0, y: 0, width: spreadWidthMm, height: spec.size.trimHeightMm };
  const centre = { x: spreadBox.x + spreadBox.width / 2, y: spreadBox.y + spreadBox.height / 2 };
  const at = (lat: number, lng: number): [number, number] => {
    const [sx, sy] = fit.project(lat, lng) ?? [centre.x, centre.y];
    return [sx - offsetXMm, sy];
  };
  const fromMapSpace = (mx: number, my: number): [number, number] =>
    at(90 - (my / MAP_SPACE.height) * 180, (mx / MAP_SPACE.width) * 360 - 180);

  /**
   * Adds one baked outline, unless the whole of it falls outside this page.
   *
   * The culling is shared rather than done per renderer for the same reason
   * everything else here is: a shape either reaches the paper or it does not,
   * and two different answers to that is the drift this file exists to stop.
   * The world outline is several thousand paths and a trip occupies a corner
   * of it.
   */
  const pad = 10;
  const add = (d: string, style: Omit<Extract<ChartShape, { kind: "path" }>, "kind" | "d">) => {
    const p = project(d, fromMapSpace);
    if (!p.d) return;
    if (
      p.maxX < clip.x - pad ||
      p.minX > clip.x + clip.width + pad ||
      p.maxY < clip.y - pad ||
      p.minY > clip.y + clip.height + pad
    ) {
      return;
    }
    inside.push({ kind: "path", d: p.d, ...style });
  };

  for (const land of landPaths()) {
    add(land.d, { fill: "land", stroke: "landEdge", lineWidth: 0.3 });
  }

  // Captured outside the branch below — B2049's town, park and peak
  // painting reads the same bundle after the label placer has had its turn,
  // and `basemapForRoute` is not a function this file wants to call twice.
  let bundle: ReturnType<typeof basemapForRoute> = null;
  const paint = (
    paths: readonly string[],
    style: Omit<Extract<ChartShape, { kind: "path" }>, "kind" | "d">,
  ) => {
    for (const d of paths) add(d, style);
  };
  if (mapStyle === "countries") {
    // Plain land everywhere first, so the filled countries have something
    // unvisited to read against.
    const codes = new Set(visitedCountries(points).map((v) => v.countryCode ?? v.country));
    for (const c of countryPaths()) {
      if (!codes.has(c.code)) continue;
      add(c.d, { fill: "visitedCountry", stroke: "accent", lineWidth: 0.4 });
    }
  } else {
    // `worldParks: true` — B2212. The photobook route map is the one caller
    // that wants OSM's worldwide parks layer; the public trip/map pages read
    // this same function too and stay on Natural Earth's US-only extract, so
    // one frame near a park-dense region does not cost every page load on
    // the site the few hundred extra KB this layer can be.
    //
    // `worldRivers: mapTerrain` — B2222. Gated on the switch, unlike
    // `worldParks`: rivers and lakes are painted unconditionally below (not
    // behind `if (mapPlaces && bundle)` the way parks are), so fetching the
    // HydroSHEDS layer unconditionally would draw it on every route map,
    // with no switch to turn it off and no attribution line to go with it.
    // `mapTerrain` off — the default — keeps this byte-for-byte the map
    // B2212 already shipped.
    bundle = basemapForRoute(framePoints, { worldParks: true, worldRivers: mapTerrain });
    if (bundle) {
      paint(bundle.relief, { fill: "relief" });
      paint(bundle.glaciers, { fill: "glacier" });
      paint(bundle.lakes, { fill: "water", stroke: "waterLine", lineWidth: 0.2 });
      // Admin-1 lines, rivers and borders at a weight that reads at this
      // zoom, then roads and railways — B1813's third defect was an inland
      // trip whose frame had no coastline, no relief and no border in it.
      paint(bundle.admin1, { stroke: "admin1", lineWidth: 0.35 });
      paint(bundle.rivers, { stroke: "waterLine", lineWidth: 0.5 });
      paint(bundle.borders, { stroke: "border", lineWidth: 0.6 });
      paint(bundle.roads, { stroke: "admin1", lineWidth: 0.2 });
      paint(bundle.railroads, { stroke: "admin1", lineWidth: 0.2 });
    }
  }

  const plotted = drawn.map((p) => {
    const [x, y] = at(p.lat, p.lng);
    // `lat`/`lng` carried alongside the projected `x`/`y` — B2229's
    // reopening — so `routePolylines` can ask `findReturnLegs` about the
    // *ground* (which stop this is, and where) rather than about the
    // drawing.
    return { location: p.location, lat: p.lat, lng: p.lng, x, y };
  });

  inside.push(
    ...routePolylines(plotted, "accent", ptToMm(mapStyle === "countries" ? 1.0 : 1.6)),
  );

  const dotRadius = mapStyle === "numbered" ? 2.0 : 1.6;
  for (const p of plotted) {
    inside.push({ kind: "dot", x: p.x, y: p.y, radiusMm: dotRadius, tone: "paper" });
    inside.push({ kind: "dot", x: p.x, y: p.y, radiusMm: dotRadius * 0.7, tone: "accent" });
  }

  const box = contentBoxMm(spec, side);
  const labelBox = {
    left: box.x,
    right: box.x + box.width,
    bottom: box.y,
    top: box.y + box.height,
  };
  const widthOf = (location: string) => ptToMm(measure(location, type.caption, "bold"));
  /**
   * The names, or — where the frame cannot hold them — the two that matter.
   *
   * B1979. `routeLabelPlacementsV2` never draws one name on top of another:
   * it steps a label out on a leader line, and drops it when even that
   * collides. What it cannot do is notice that the *answer* has become
   * unreadable. A map where more than a third of the names had to be stepped
   * away from their own dots is telling the reader less than one that names
   * the first stop and the last well, so past that point this falls back to
   * the same sparse pair a title page asks for.
   */
  const place = (named: { location: string; x: number; y: number }[]): RouteLabelPlacementV2[] => {
    const placements = routeLabelPlacementsV2(named, labelBox, 2.2, widthOf, 3.6);
    // Leaders, not drops: a label is also dropped when its dot belongs to the
    // other leaf of a spread, which says nothing about how crowded this page
    // is. A leader means the name could not sit beside its own dot.
    const onLeaders = placements.filter((p) => p.leader).length;
    /**
     * The sparse pair is chosen from the stops the page can actually show —
     * B1982 final QA.
     *
     * `named` already excludes a long-leg endpoint (B2034): it is not framed
     * and not drawn, so it cannot be the sparse pair either. What this filter
     * still catches is a spread: two facing leaves share one fit, and a stop
     * can be plotted on the *other* leaf's half of the box — on the map, but
     * off this page. Taking the first and last of every named stop offered
     * the placer names it could not put on this page, and the whole fallback
     * came back empty: Thailand 2025 printed a map of twenty stops with not
     * one name on it. The first and last stop inside this page's own box is
     * the same idea, asked of the picture this page actually shows.
     */
    const onPage = named.filter(
      (p) =>
        p.x >= labelBox.left &&
        p.x <= labelBox.right &&
        p.y >= labelBox.bottom &&
        p.y <= labelBox.top,
    );
    // The two furthest apart on the page, not the first and last of the
    // journey: Thailand 2025 flies into Bangkok and back out of it, so both
    // ends of the route are the same city and the fortnight in Phuket — the
    // cluster the map is mostly about — would have gone unnamed. Furthest
    // apart is what "the two that matter" means about a picture.
    // ponytail: O(n^2) over the stops of one trip, twenty of them here;
    // a convex hull if a route ever has thousands.
    let pair = onPage;
    if (onPage.length > 2) {
      let best = 0;
      for (let i = 0; i < onPage.length; i++) {
        for (let j = i + 1; j < onPage.length; j++) {
          const d = (onPage[i].x - onPage[j].x) ** 2 + (onPage[i].y - onPage[j].y) ** 2;
          if (d > best) {
            best = d;
            pair = [onPage[i], onPage[j]];
          }
        }
      }
    }
    const chosen =
      named.length > 2 && onLeaders * 3 > named.length && pair.length > 0
        ? routeLabelPlacementsV2(pair, labelBox, 2.2, widthOf, 3.6)
        : placements;
    for (const p of chosen) {
      inside.push(...labelShapes(p, type.caption, widthOf(p.location)));
    }
    return chosen;
  };

  // What `place` actually put on the page — B2049. A town name checked
  // against `labelBox` alone would still be free to sit on top of a stop's
  // own name; checked against this, it cannot (`routeLabelPlacementsV2`'s
  // `seed` parameter). Empty for `"countries"`, which never calls `place`.
  let stopLabelPlacements: RouteLabelPlacementV2[] = [];

  if (mapStyle === "numbered") {
    // The same collision rule the name labels use, for the digits — a
    // numbered tag beside a busy dot is the same "find room or step back
    // with a leader" problem a name is.
    stopLabelPlacements = place(plotted.map((p, i) => ({ location: String(i + 1), x: p.x, y: p.y })));
  } else if (mapStyle === "chapters") {
    // `openings` indexes `drawn`, not `points` — `plotted` is built from
    // `drawn` above, so the two must agree on what index 0 means (B2034).
    const openings = chapterOpeningIndices(drawn);
    stopLabelPlacements = place(plotted.filter((_, i) => openings.has(i)));
    inside.push(...locatorInset(spec, side, points, framePoints));
  } else if (mapStyle === "countries") {
    // A country whose own centroid lands in the gutter band belongs to *this
    // page's own trim*, wider than the safe label box, and is then clamped
    // into the safe box to draw — B1000's rule for stops, applied to
    // countries. The name is the journal's own `country` field, never the
    // polygon file's English one.
    for (const v of visitedCountries(points)) {
      const shape = countryPaths().find((c) => c.code === v.countryCode);
      if (!shape) continue;
      const [x, y] = at(
        90 - (shape.y / MAP_SPACE.height) * 180,
        (shape.x / MAP_SPACE.width) * 360 - 180,
      );
      if (x < 0 || x > spec.size.trimWidthMm) continue;
      if (y < labelBox.bottom || y > labelBox.top) continue;
      const w = widthOf(v.country);
      inside.push({
        kind: "text",
        x: Math.min(Math.max(x, labelBox.left), labelBox.right - w),
        y,
        text: v.country,
        sizePt: type.caption,
        tone: "ink",
        weight: "bold",
      });
    }
  } else {
    const named = sparseLabels && plotted.length > 1 ? [plotted[0], plotted[plotted.length - 1]] : plotted;
    stopLabelPlacements = place(named);
  }

  /**
   * Town, park and peak detail — B2049, both off by default. Painted last,
   * after the route's own dots and names, so `mapPlaces`'s towns and
   * `mapTerrain`'s peaks are checked against the labels already on the page
   * (`stopLabelPlacements`) rather than the other way round: the trip's own
   * stops are what the book is about, and a town name loses the argument for
   * the same square millimetre.
   */
  // A half-millimetre of margin on every side — real type is never quite
  // its own metric box (ascenders, the paper halo `labelShapes` gives a
  // stop's own name), and a town's dot sitting exactly tangent to a stop's
  // name reads as a collision even when the two rectangles technically do
  // not touch.
  //
  // Built around `anchorY - 1`, not `anchorY` — B2211. `labelShapes` draws
  // the stop's own glyph a millimetre below its anchor (the halo it paints
  // is centred on `anchorY`, but the text inside it is not), and this rect
  // used to be centred on the halo instead of the glyph it exists to guard.
  // The gap that left below the glyph was small enough that no candidate
  // town or peak had ever landed in it — until B2211 stopped the query from
  // discarding half the page's own real candidates before this filter had a
  // say, and the first genuinely nearby town to arrive there was Taichung,
  // sitting under Taipei 101's own name.
  const stopLabelRects = stopLabelPlacements.map((p) => ({
    left: p.anchorX - 0.5,
    right: p.anchorX + widthOf(p.location) + 0.5,
    bottom: p.anchorY - 1 - 1.8 - 0.5,
    top: p.anchorY - 1 + 1.8 + 0.5,
  }));
  let placeLabelRects: { left: number; right: number; top: number; bottom: number }[] = [];
  if (mapPlaces && bundle) {
    paint(bundle.parks, { fill: "park" });
    const detailWidthOf = (name: string) => ptToMm(measure(name, type.caption, "regular"));
    // `placesInBox` rather than `bundle.towns` — B2049. `Basemap.towns` is
    // already laid out for one specific SVG frame (`lib/mapFrame.ts`'s
    // `lngScale` squeeze, then a collision `spread`), positions this file's
    // own `d3-geo` projection has no business reading back as geography.
    // Queried in plain lat/lng and projected the same way every stop
    // already is (`at`), so a town lands where the map actually draws it.
    //
    // The query box is padded proportionally to the frame itself
    // (`paddedFrameBox`), and `placesInBox` is asked for far more than
    // `MAX_DETAIL_TOWNS` — B2211. A fixed degree pad and an equal query
    // limit meant a close frame's box reached well past the page, and the
    // population ranking inside `placesInBox` then spent its whole limit on
    // the big cities that box happened to reach, leaving nothing for the
    // small towns the page actually shows. Ranked-and-capped only *after*
    // the on-page filter below, so what is dropped is whatever is smallest
    // among what is actually visible, not whatever the query box's shape
    // happened to prefer.
    const { south, west, north, east } = paddedFrameBox(framePoints);
    const townPoints = placesInBox(south, west, north, east, QUERY_CANDIDATE_CEILING)
      .map((town) => {
        const [x, y] = at(town.lat, town.lng);
        return { location: town.name, x, y };
      })
      .filter(
        (p) => p.x >= labelBox.left && p.x <= labelBox.right && p.y >= labelBox.bottom && p.y <= labelBox.top,
      )
      // A stop drawn its own name is drawn once — coordinator review
      // 2026-09-24. `mapPlaces` reads a different index (GeoNames) than a
      // stop's own name comes from (the journal), so once the query box is
      // padded wide enough to reach a genuinely nearby town (B2211), that
      // town is sometimes the stop itself, spelled the same or close enough
      // that a reader sees "Pokhara" printed twice a centimetre apart.
      // Caught either way a name can quietly be "the same place": the text
      // reads the same once accents and case are ignored, or the dot would
      // land close enough to the stop's own that they cannot be two places.
      .filter(
        (p) =>
          !plotted.some(
            (stop) =>
              normalizeName(stop.location) === normalizeName(p.location) ||
              Math.hypot(stop.x - p.x, stop.y - p.y) < STOP_DUPLICATE_MM,
          ),
      )
      // `placesInBox` already returns its candidates largest-population
      // first, so this keeps that order and simply caps it.
      .slice(0, MAX_DETAIL_TOWNS);
    const townPlacements = routeLabelPlacementsV2(townPoints, labelBox, 1.6, detailWidthOf, 3.0, stopLabelRects);
    for (const p of townPlacements) {
      inside.push({ kind: "dot", x: p.x, y: p.y, radiusMm: 0.8, tone: "admin1" });
      inside.push({
        kind: "text",
        x: p.anchorX,
        y: p.anchorY,
        text: p.location,
        sizePt: type.caption,
        tone: "muted",
        weight: "regular",
      });
    }
    placeLabelRects = townPlacements.map((p) => ({
      left: p.anchorX,
      right: p.anchorX + detailWidthOf(p.location),
      bottom: p.anchorY - 1.5,
      top: p.anchorY + 1.5,
    }));
  }
  if (mapTerrain && bundle) {
    const peakWidthOf = (name: string) => ptToMm(measure(name, type.caption, "regular"));
    // `peaksNear`, not `bundle.peaks` — the same reason towns above read
    // `placesInBox` rather than `bundle.towns`. Same B2211 fix as the towns
    // query: ask for far more candidates than land on the page, filter to
    // what is actually visible, and only then cap to `MAX_DETAIL_PEAKS`.
    const peakPoints = peaksNear(framePoints, QUERY_CANDIDATE_CEILING)
      .map((peak) => {
        const [x, y] = at(peak.lat, peak.lng);
        return { location: peak.name, x, y };
      })
      .filter(
        (p) => p.x >= labelBox.left && p.x <= labelBox.right && p.y >= labelBox.bottom && p.y <= labelBox.top,
      )
      // `peaksNear` already returns tallest first.
      .slice(0, MAX_DETAIL_PEAKS);
    const peakPlacements = routeLabelPlacementsV2(
      peakPoints,
      labelBox,
      1.6,
      peakWidthOf,
      3.0,
      [...stopLabelRects, ...placeLabelRects],
    );
    for (const p of peakPlacements) {
      // A triangle, not a dot: a peak reads as a peak even before its name
      // does, the same reason `components/WorldMap.tsx` draws one.
      inside.push({
        kind: "path",
        d: `M${p.x},${p.y + 1.6} L${p.x + 1.4},${p.y - 1.2} L${p.x - 1.4},${p.y - 1.2} Z`,
        fill: "relief",
        stroke: "admin1",
        lineWidth: 0.15,
      });
      inside.push({
        kind: "text",
        x: p.anchorX,
        y: p.anchorY,
        text: p.location,
        sizePt: type.caption,
        tone: "muted",
        weight: "regular",
      });
    }
  }

  outside.push(...captionShapes(spec, half, caption, type.caption));

  if (mapStyle === "numbered") {
    // The margin list this style trades every name on the map for — built
    // from `drawn`, the same set and index base as the map's own digits
    // (`plotted`, above), so an excluded endpoint does not shift every
    // other stop's legend line one off from its dot (B2034).
    let y = box.y + box.height - 6;
    drawn.forEach((p, i) => {
      if (y < box.y) return;
      outside.push({
        kind: "text",
        x: box.x,
        y,
        text: `${i + 1}. ${p.location}`,
        sizePt: type.caption,
        tone: "ink",
        weight: "italic",
      });
      y -= ptToMm(type.caption * 1.5);
    });
  }

  if (reliefId) {
    // Last into `inside`, not first — B2217. A shadow-only alpha layer only
    // ever *darkens* what is already drawn (`toShadowOnly`'s own "never
    // brightens past paper" rule in `paid/photobook/lib/photobook/relief.ts`), so pushing
    // it on top of the land, the Natural Earth relief/glacier fills, the
    // route and its labels is exactly the same picture as pushing it
    // underneath *if* everything below it were painted with any
    // transparency — but this book's fills are opaque, the way a coastline
    // and a filled country always have been, so a raster placed under an
    // opaque fill has no fill left to darken. On top, at up to 45% alpha, it
    // reads as the ground's own shading everywhere at once — including
    // across the named mountain-range shapes and glaciers B2212 already
    // draws, which is what lets a glacier read as sitting *on* a shaded peak
    // rather than as a flat cut-out floating over it.
    inside.push({ kind: "image", x: clip.x, y: clip.y, width: clip.width, height: clip.height, id: reliefId });
  }

  return { clip, inside, outside };
}

/** A small corner locator for the "chapters" style: the visited countries,
 * filled, with a stroked box round the current frame's own extent. */
function locatorInset(
  spec: BookSpec,
  side: PageSide,
  points: readonly MappedPoint[],
  framePoints: readonly { lat: number; lng: number }[],
): ChartShape[] {
  const box = contentBoxMm(spec, side);
  const w = 28;
  const h = 16;
  const x0 = side === "left" ? box.x : box.x + box.width - w;
  const y0 = box.y;
  const inset = (mx: number, my: number): [number, number] => [
    x0 + (mx / MAP_SPACE.width) * w,
    y0 + h - (my / MAP_SPACE.height) * h,
  ];
  const out: ChartShape[] = [{ kind: "rect", x: x0, y: y0, width: w, height: h, tone: "paper" }];
  const visited = new Set(visitedCountries(points).map((v) => v.countryCode ?? v.country));
  for (const c of countryPaths()) {
    out.push({
      kind: "path",
      d: project(c.d, inset).d,
      fill: visited.has(c.code) ? "accent" : "land",
      stroke: "landEdge",
      lineWidth: 0.15,
    });
  }
  const eqX = (lng: number) => ((lng + 180) / 360) * MAP_SPACE.width;
  const eqY = (lat: number) => ((90 - lat) / 180) * MAP_SPACE.height;
  const xs = framePoints.map((p) => eqX(p.lng));
  const ys = framePoints.map((p) => eqY(p.lat));
  const [ax, ay] = inset(Math.min(...xs), Math.min(...ys));
  const [bx, by] = inset(Math.max(...xs), Math.max(...ys));
  const left = Math.min(ax, bx);
  const right = Math.max(ax, bx);
  const top = Math.max(ay, by);
  const bottom = Math.min(ay, by);
  out.push({
    kind: "path",
    d: `M${left.toFixed(2)},${bottom.toFixed(2)} L${right.toFixed(2)},${bottom.toFixed(2)} ` +
      `L${right.toFixed(2)},${top.toFixed(2)} L${left.toFixed(2)},${top.toFixed(2)} Z`,
    stroke: "ink",
    lineWidth: 0.5,
  });
  return out;
}

/**
 * "Strip" — a progress rail near the page's outer edge, a dot per stop, one
 * of them marked current. B1813's sketch of the owner's own idea (a rail down
 * the margin of every *day* page); it is not offered in the composer and is
 * drawn here on the route page as the closest honest stand-in, exactly as
 * `render.ts` drew it before B1896 made it shapes.
 */
function routeStripShapes(
  spec: BookSpec,
  points: MappedPoint[],
  half: "left" | "right" | "full",
  side: PageSide,
  caption: string,
): RouteMapShapes {
  const type = typeScale(spec);
  const box = contentBoxMm(spec, side);
  const outer = side === "left";
  const railX = outer ? spec.safeMm + 5 : spec.size.trimWidthMm - spec.safeMm - 5;
  const labelInward = outer ? 1 : -1;
  const top = box.y + box.height - 10;
  const bottom = box.y + 10;
  const outside: ChartShape[] = [];

  const mid = Math.ceil(points.length / 2);
  const [shown, startIndex] =
    half === "left" ? [points.slice(0, mid), 0] : half === "right" ? [points.slice(mid), mid] : [points, 0];
  const usable = Math.max(top - bottom, 1);
  const step = shown.length > 1 ? usable / (shown.length - 1) : 0;
  // Demo only: a real rail's "current day" is the page's own day. Here the
  // middle stop stands in for it so the marked state is visible at all.
  const currentIndex = shown.length > 0 ? Math.floor((shown.length - 1) / 2) : -1;

  if (shown.length > 0) {
    outside.push({
      kind: "line",
      x1: railX,
      y1: bottom,
      x2: railX,
      y2: top,
      tone: "rule",
      widthMm: ptToMm(0.5),
    });
  }

  shown.forEach((p, i) => {
    const y = top - step * i;
    const current = i === currentIndex;
    outside.push({ kind: "dot", x: railX, y, radiusMm: current ? 2.0 : 1.1, tone: "paper" });
    outside.push({ kind: "dot", x: railX, y, radiusMm: current ? 1.4 : 0.75, tone: "accent" });
    const label = `${startIndex + i + 1}. ${p.location}`;
    const weight = current ? "bold" : "italic";
    const width = ptToMm(measure(label, type.caption, current ? "bold" : "regular"));
    const anchor = railX + labelInward * 3.5;
    outside.push({
      kind: "text",
      x: labelInward > 0 ? anchor : anchor - width,
      y: y - 1.2,
      text: label,
      sizePt: type.caption,
      tone: current ? "ink" : "muted",
      weight,
    });
  });

  outside.push(...captionShapes(spec, half, caption, type.caption));
  return { clip: mapClipMm(spec, half), inside: [], outside };
}

/** The line under the map — the stop count and the dates — hung off the
 * page's own right margin, on the page that has room for it. */
function captionShapes(
  spec: BookSpec,
  half: "left" | "right" | "full",
  caption: string,
  sizePt: number,
): ChartShape[] {
  if (!caption || half === "left") return [];
  const width = ptToMm(measure(caption, sizePt, "regular"));
  return [
    {
      kind: "text",
      x: spec.size.trimWidthMm - spec.safeMm - width,
      y: spec.safeMm,
      text: caption,
      sizePt,
      tone: "muted",
      weight: "italic",
    },
  ];
}

/**
 * The chapter divider's own small map — B1979.
 *
 * The default divider ("stats") is a country's name, its dates and a line of
 * figures on an otherwise empty page, three or four times in a book. The
 * country is the one thing on it a reader could be shown rather than told, so
 * this draws the country's own outline — the same baked shape the "countries"
 * map style fills — with the chapter's own stops on it.
 *
 * Nothing here is invented: the outline is `lib/worldLand.json`'s country
 * polygon for the code the journal itself recorded, and the dots are the
 * stops of this chapter and no others. A chapter whose country has no shape,
 * or whose days carried no coordinates, gets no drawing at all rather than a
 * decorative one.
 */
export function chapterDividerShapes(
  spec: BookSpec,
  side: PageSide,
  countryCode: string | undefined,
  points: readonly MappedPoint[],
): ChartShape[] {
  if (!countryCode) return [];
  const shape = countryPaths().find((c) => c.code === countryCode);
  if (!shape) return [];

  const box = contentBoxMm(spec, side);
  // The upper third, above the country's name, which sits at the page's half.
  const frame = { x: box.x, y: box.y + box.height * 0.62, width: box.width, height: box.height * 0.3 };

  const numbers = [...shape.d.matchAll(/(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)/g)].map((m) => [
    Number(m[1]),
    Number(m[2]),
  ]);
  if (numbers.length === 0) return [];
  const minX = Math.min(...numbers.map((n) => n[0]));
  const maxX = Math.max(...numbers.map((n) => n[0]));
  const minY = Math.min(...numbers.map((n) => n[1]));
  const maxY = Math.max(...numbers.map((n) => n[1]));
  const spanX = Math.max(maxX - minX, 1e-6);
  const spanY = Math.max(maxY - minY, 1e-6);
  // Fitted, never stretched: a country drawn to fill a box is a different
  // country. Hung off the page's outer edge, where the type is not.
  const scale = Math.min(frame.width / spanX, frame.height / spanY);
  const drawnW = spanX * scale;
  const drawnH = spanY * scale;
  const left = side === "left" ? frame.x : frame.x + frame.width - drawnW;
  const to = (mx: number, my: number): [number, number] => [
    left + (mx - minX) * scale,
    frame.y + drawnH - (my - minY) * scale,
  ];

  const out: ChartShape[] = [
    { kind: "path", d: project(shape.d, to).d, fill: "land", stroke: "landEdge", lineWidth: 0.4 },
  ];

  const eqX = (lng: number) => ((lng + 180) / 360) * MAP_SPACE.width;
  const eqY = (lat: number) => ((90 - lat) / 180) * MAP_SPACE.height;
  const plotted = points.map((p) => {
    const [x, y] = to(eqX(p.lng), eqY(p.lat));
    return { location: p.location, lat: p.lat, lng: p.lng, x, y };
  });
  out.push(...routePolylines(plotted, "accent", ptToMm(1.0)));
  for (const p of plotted) {
    out.push({ kind: "dot", x: p.x, y: p.y, radiusMm: 0.9, tone: "paper" });
    out.push({ kind: "dot", x: p.x, y: p.y, radiusMm: 0.6, tone: "accent" });
  }
  return out;
}

/**
 * One route page's shapes, or `null` for `"auto"` — the plate-carrée map with
 * a graticule every book printed before B1813, which both renderers still
 * draw their own way from `mapProjector` and which is unchanged.
 */
export function routePageShapes(
  spec: BookSpec,
  points: MappedPoint[],
  half: "left" | "right" | "full",
  side: PageSide,
  caption: string,
  mapStyle: MapStyle,
  sparseLabels = false,
  mapPlaces = false,
  mapTerrain = false,
  titleBand?: { topMm: number },
  /** See `routeMapShapes`'s own — B2217. Ignored by every style but the
   * ones `routeMapShapes` itself draws; `"strip"` has no land fill to put a
   * relief layer under and `"auto"` is the pre-B1813 map this file never
   * touches. */
  reliefId?: string,
): RouteMapShapes | null {
  if (mapStyle === "auto") return null;
  if (mapStyle === "strip") return routeStripShapes(spec, points, half, side, caption);
  return routeMapShapes(
    spec,
    points,
    half,
    side,
    caption,
    mapStyle,
    sparseLabels,
    mapPlaces,
    mapTerrain,
    titleBand,
    reliefId,
  );
}

/**
 * The back cover — B1979, four layouts since B2216.
 *
 * The back panel was a paragraph of the introduction at the top and its dates
 * in one corner: about 85% plain paper on the half of the sheet a reader looks
 * at while the book is closed on a table. `"route"` (the default, and the one
 * layout a book saved before B2216 has ever printed) draws the three things
 * the trip already knows about itself on the empty part of it — the route as
 * one quiet line with a dot per stop, the title, the date range, and the party
 * standing at the foot. `"photo"` and `"mosaic"` print one or nine of the
 * book's own photographs instead, with the title and dates on a band at the
 * foot; `"quiet"` is the panel with only the type on it.
 *
 * **Nothing here is decoration.** The route line is `source.route`, framed by
 * `excludeLongLegs` like every other map in the book; the figures are the ones
 * the journal described, and only `"route"` has room to draw them. A trip
 * with no coordinates gets no line, a journal that never described anybody
 * gets no figures, and neither gets a stand-in — `drawTravellers` states the
 * same rule for the same reason. The photographs are the ones the book
 * already prints (`planBook`'s per-volume candidates), never one it left out.
 *
 * Computed here, once, because `render.ts` and `preview.ts` both draw it: the
 * PDF pushes operators (and crops the photographs) for the shapes and slots
 * this returns, the preview writes the same marks as SVG and the same slots
 * as `<img>`s, so a mark that is wrong is wrong in both and gets noticed
 * before anything is printed. `figuresBox`, `photoSlot` and `mosaicSlots` are
 * handed back rather than drawn, because none of them is a `ChartShape` —
 * each renderer already has its own way of drawing a figure or a photograph
 * and this only says where they go.
 *
 * Coordinates are millimetres from the **back panel's** own bottom-left
 * corner, y upwards — which is exactly the frame `drawCoverPage` lays the
 * sheet out in, and the box the preview's back panel is drawn as.
 */
export type BackCoverDrawing = {
  shapes: ChartShape[];
  figuresBox: RectMm;
  /**
   * Where `cover.backPhoto` prints — `backStyle: "photo"` only. Both
   * renderers crop the photograph into this rectangle themselves, the same
   * way `drawCoverPage` already does for the front cover's own photograph:
   * `ChartShape` has no image kind, so the raster half of this style is drawn
   * by the caller and only the geometry is decided here.
   */
  photoSlot?: RectMm;
  /** Where each of `cover.backPhotos` prints, in the same order —
   * `backStyle: "mosaic"` only. One entry per photograph actually supplied,
   * which can be fewer than nine on a stored arrangement whose trip has lost
   * photographs since it was chosen. */
  mosaicSlots?: RectMm[];
};

/** How much of the panel's foot the party stands in, when there is one —
 * `backStyle: "route"` only, the one style with room for them. */
const BACK_FIGURES_MM = 26;

/** The band of type at the foot of the "photo" and "mosaic" styles — the
 * dates and the title, the same two lines "route" draws above its figures. */
const BACK_BAND_MM = 26;

/** Three per row, three rows — B2216's "mosaic". */
const MOSAIC_COLS = 3;
const MOSAIC_ROWS = 3;
const MOSAIC_GAP_MM = 2;

export function backCoverShapes(spec: BookSpec, cover: CoverPlan): BackCoverDrawing {
  if (cover.backStyle === "photo") return backCoverPhotoShapes(spec, cover);
  if (cover.backStyle === "mosaic") return backCoverMosaicShapes(spec, cover);
  if (cover.backStyle === "quiet") return backCoverQuietShapes(spec, cover);
  return backCoverRouteShapes(spec, cover);
}

/** The panel's own safe measure, mirrored the way every function in this
 * pair needs it: the hinge is on the right, so the outer margin stays on the
 * left and the gutter comes off the width instead. */
function backPanelMeasure(spec: BookSpec, cover: CoverPlan): { left: number; width: number; panelH: number } {
  return {
    left: spec.safeMm,
    width: cover.geometry.back.widthMm - spec.safeMm * 2 - spec.gutterMm,
    panelH: cover.geometry.back.heightMm,
  };
}

/** The centred-text helper every style below uses, closed over its own
 * panel measure so a caller only ever names the value, the baseline and the
 * type. */
function centredTextIn(spec: BookSpec, left: number, width: number, shapes: ChartShape[]) {
  const type = typeScale(spec);
  return {
    type,
    centred: (value: string, y: number, sizePt: number, tone: Tone, weight: "regular" | "bold") => {
      const w = ptToMm(measure(value, sizePt, weight));
      shapes.push({ kind: "text", x: left + (width - w) / 2, y, text: value, sizePt, tone, weight });
    },
  };
}

/**
 * `backStyle: "route"` — B1979's original, unchanged, so a book saved before
 * this option existed (which reads back as `"route"`) prints the identical
 * back panel it always has.
 */
function backCoverRouteShapes(spec: BookSpec, cover: CoverPlan): BackCoverDrawing {
  const { left, width, panelH } = backPanelMeasure(spec, cover);
  const figuresBox: RectMm = {
    x: left,
    y: spec.safeMm,
    width,
    height: cover.figures.length > 0 ? BACK_FIGURES_MM : 0,
  };
  const shapes: ChartShape[] = [];
  if (width <= 0) return { shapes, figuresBox };
  const { type, centred } = centredTextIn(spec, left, width, shapes);

  let y = figuresBox.y + figuresBox.height + (figuresBox.height > 0 ? 6 : 2);
  if (cover.dates) {
    centred(cover.dates.toUpperCase().split("").join(" "), y, type.caption, "accent", "regular");
    y += type.caption / mm(1) + 7;
  }
  if (cover.title) {
    centred(cover.title, y, type.subheading, "ink", "bold");
    y += type.subheading / mm(1) + 8;
  }

  // Whatever the introduction has not already taken. `drawCoverPage` sets the
  // blurb from `panelH - 24` downwards at the body leading, so its foot is
  // arithmetic rather than a guess, and the map gets the gap between them.
  const blurbFoot = panelH - 24 - cover.backLines.length * ((type.body * 1.5) / mm(1));
  const top = Math.min(blurbFoot, panelH - spec.safeMm) - 8;
  const frame = { x: left + 4, y: y + 4, width: width - 8, height: top - y - 8 };
  const framePoints = excludeLongLegs(cover.route);
  // Below about this the line is a smudge rather than a route, and a smudge on
  // a cover is worse than paper.
  if (frame.height < 18 || frame.width <= 0 || framePoints.length === 0) {
    return { shapes, figuresBox };
  }

  // The fit box is inset from the panel's measure by the curve's own bulge, so
  // a leg that bows out still lands inside the panel rather than in the bleed.
  const fit = fitGeoProjection(chooseGeoProjection(framePoints), framePoints, frame);
  const plotted = framePoints
    .map((p) => {
      const xy = fit.project(p.lat, p.lng);
      return xy ? { location: p.location, lat: p.lat, lng: p.lng, x: xy[0], y: xy[1] } : null;
    })
    .filter((p): p is NonNullable<typeof p> => p !== null);
  shapes.push(...routePolylines(plotted, "accent", ptToMm(0.8)));
  for (const p of plotted) shapes.push({ kind: "dot", x: p.x, y: p.y, radiusMm: 0.8, tone: "accent" });
  return { shapes, figuresBox };
}

/**
 * `backStyle: "quiet"` — title, dates and the trip's own words
 * (`cover.backLines`, printed by `drawCoverPage` itself) and nothing else.
 * No route, because there is nothing to draw one against; no party, because
 * "quiet" was asked to have none — `includeNames`/`includeFigureMarks` have
 * nothing to affect here, same as on "photo" and "mosaic" below.
 */
function backCoverQuietShapes(spec: BookSpec, cover: CoverPlan): BackCoverDrawing {
  const { left, width, panelH } = backPanelMeasure(spec, cover);
  const figuresBox: RectMm = { x: left, y: spec.safeMm, width, height: 0 };
  const shapes: ChartShape[] = [];
  if (width <= 0) return { shapes, figuresBox };
  const { type, centred } = centredTextIn(spec, left, width, shapes);

  // Centred in the panel's own middle: with no route and no party the rest of
  // the paper is deliberately empty, so the block sits where an empty sheet
  // would put it rather than crowding the foot the other styles fill.
  let y = panelH / 2 - 6;
  if (cover.dates) {
    centred(cover.dates.toUpperCase().split("").join(" "), y, type.caption, "accent", "regular");
    y += type.caption / mm(1) + 7;
  }
  if (cover.title) centred(cover.title, y, type.subheading, "ink", "bold");
  return { shapes, figuresBox };
}

/**
 * `backStyle: "photo"` — one photograph, cropped into `photoSlot`, with the
 * title and dates on a band of paper at the foot. Kept inside the same safe
 * area as everything else on this panel (see `AGENTS.md` on the spine): the
 * front cover's own photograph is allowed to bleed because three of its
 * edges are the sheet's own edge, and the back panel's right edge is the
 * spine, not the sheet.
 */
function backCoverPhotoShapes(spec: BookSpec, cover: CoverPlan): BackCoverDrawing {
  const { left, width, panelH } = backPanelMeasure(spec, cover);
  const figuresBox: RectMm = { x: left, y: spec.safeMm, width, height: 0 };
  const shapes: ChartShape[] = [];
  if (width <= 0 || !cover.backPhoto) return { shapes, figuresBox };
  const { type, centred } = centredTextIn(spec, left, width, shapes);

  let y = spec.safeMm + 4;
  if (cover.dates) {
    centred(cover.dates.toUpperCase().split("").join(" "), y, type.caption, "accent", "regular");
    y += type.caption / mm(1) + 7;
  }
  if (cover.title) centred(cover.title, y, type.subheading, "ink", "bold");

  const photoTop = spec.safeMm + BACK_BAND_MM + 6;
  const photoHeight = panelH - spec.safeMm - photoTop;
  if (photoHeight < 20) return { shapes, figuresBox };
  return { shapes, figuresBox, photoSlot: { x: left, y: photoTop, width, height: photoHeight } };
}

/**
 * `backStyle: "mosaic"` — the same band as "photo", above a {@link
 * MOSAIC_COLS}×{@link MOSAIC_ROWS} grid of `cover.backPhotos`, in the order
 * `planBook` chose them (one per day, top row first). Draws as many tiles as
 * it was actually given, which can be fewer than nine on a stored
 * arrangement whose trip lost photographs after the choice was made — the
 * composer is what refuses the *style* under nine, not this.
 */
function backCoverMosaicShapes(spec: BookSpec, cover: CoverPlan): BackCoverDrawing {
  const { left, width, panelH } = backPanelMeasure(spec, cover);
  const figuresBox: RectMm = { x: left, y: spec.safeMm, width, height: 0 };
  const shapes: ChartShape[] = [];
  const photos = cover.backPhotos ?? [];
  if (width <= 0 || photos.length === 0) return { shapes, figuresBox };
  const { type, centred } = centredTextIn(spec, left, width, shapes);

  let y = spec.safeMm + 4;
  if (cover.dates) {
    centred(cover.dates.toUpperCase().split("").join(" "), y, type.caption, "accent", "regular");
    y += type.caption / mm(1) + 7;
  }
  if (cover.title) centred(cover.title, y, type.subheading, "ink", "bold");

  const gridTop = spec.safeMm + BACK_BAND_MM + 6;
  const gridBottom = panelH - spec.safeMm;
  const gridH = gridBottom - gridTop;
  const cellW = (width - MOSAIC_GAP_MM * (MOSAIC_COLS - 1)) / MOSAIC_COLS;
  const cellH = (gridH - MOSAIC_GAP_MM * (MOSAIC_ROWS - 1)) / MOSAIC_ROWS;
  if (cellW < 8 || cellH < 8) return { shapes, figuresBox };

  const slots: RectMm[] = [];
  for (let row = 0; row < MOSAIC_ROWS; row += 1) {
    for (let col = 0; col < MOSAIC_COLS; col += 1) {
      slots.push({
        x: left + col * (cellW + MOSAIC_GAP_MM),
        y: gridBottom - (row + 1) * cellH - row * MOSAIC_GAP_MM,
        width: cellW,
        height: cellH,
      });
    }
  }
  return { shapes, figuresBox, mosaicSlots: slots.slice(0, photos.length) };
}
