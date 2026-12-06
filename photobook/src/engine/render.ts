/**
 * Draws a page plan onto paper.
 *
 * Everything decided has already been decided by the planner: this module owns
 * ink, not layout. It converts millimetres-from-the-trim-corner into PDF
 * points-from-the-bleed-corner, picks colours and font sizes, and pushes
 * operators at `PdfBuilder`. If a page comes out in the wrong place, the bug is
 * in plan.ts; if it comes out the right shape in the wrong colour, it is here.
 *
 * Photographs are embedded byte-for-byte as DCTDecode streams, exactly as the
 * postcard renderer does — no re-encoding, no quality loss, and no image
 * library.
 */

import {
  PdfBuilder,
  readJpeg,
  type FontName,
  type JpegImage,
  type Page,
  type PdfDocumentOptions,
} from "./pdf.ts";
import {
  contentBoxMm,
  mm,
  pageMediaBoxMm,
  type BookSpec,
  type PageSide,
  type RectMm,
} from "./spec.ts";
import {
  cover as coverRect,
  DAY_HEADING_LEG_GAP_MM,
  DAY_HEADING_LOCATION_GAP_MM,
  DAY_HEADING_RULE_GAP_MM,
  DAY_HEADING_TITLE_GAP_MM,
  DAY_HEADING_TOP_MM,
  labelOf,
  mapClipMm,
  mapProjector,
  routeLabelPlacements,
  textFormScale,
  TWO_COLUMN_GUTTER_MM,
  typeScale,
  type BookPage,
  type BookVolume,
  MAP_SPACE,
  type MappedPoint,
  type PhotoPlacement,
  type RouteView,
  CAPTION_MAX_LINES,
  colophonEyebrow,
  followersLayout,
  TITLE_BASELINE_SHARE,
  TITLE_INTRO_GAP_MM,
  titleIntroRoomShare,
  fullbleedTitleLayout,
  TITLE_UNDER_GAP_MM,
  titleMapBandTopMm,
} from "./plan.ts";
import type { MapStyle } from "./options.ts";
import { COVER_BAND_MM } from "./coverGeometry.ts";
import { measure, toWinAnsi, wrap } from "./text.ts";
import { drawTravellers } from "./travellers.ts";
import { drawVehicle } from "./vehicles.ts";
import { graticuleStep } from "./graticule.ts";
import { PALETTE, rgbOf, type ChartShape, type Rgb } from "./charts.ts";
import { landPaths, toPdfPath } from "./worldland.ts";
import { drawFreeElements, pageSurface, rgb, type FreeCover, type FreeStop } from "./free.ts";
import { basemapForRoute } from "../app/basemap.ts";
import { backCoverShapes, chapterDividerShapes, routePageShapes } from "./routeMap.ts";


/**
 * The palette. Two inks and one accent, in RGB.
 *
 * RGB because that is what this writer can honestly emit — see
 * docs/providers/photobook.md, and `paid/photobook/lib/photobook/pdfx.ts` for what converting
 * to CMYK would actually take. The values are chosen to survive that
 * conversion: nothing is more saturated than a four-colour press can hold, and
 * the "black" is a soft near-black rather than 0,0,0, which reproduces better
 * as rich black than as a flat key plate.
 */
const INK = PALETTE.ink;
const MUTED = PALETTE.muted;
const RULE = PALETTE.rule;
const PAPER = PALETTE.paper;
const ACCENT = PALETTE.accent;
/** The "tone" title page's flat ground, and every other quiet paper strip
 * drawn over a photograph — B1815's `fullbleed`/`magazine`/`map` title and
 * chapter styles. `INK` on this reads with plenty of contrast, which is the
 * whole point of putting a strip here rather than trusting an arbitrary
 * photograph underneath it. */
const FAINT = PALETTE.faint;
/** `MUTED`'s counterpart on a dark scrim — B1815's `fullbleed` title, the one
 * style that draws its type reversed. `MUTED` itself is a mid-grey chosen to
 * read on paper; on `INK` it all but disappears, so the secondary lines (the
 * tagline, the byline) need their own light grey rather than white at full
 * strength, which would out-compete the title above them. */
const LIGHT_MUTED: Rgb = { r: 0.78, g: 0.79, b: 0.81 };
/** How many stops the "places" title style prints before it stops — B1815.
 * A long trip's route can carry dozens of place names; a title page has room
 * for a handful printed large enough to be a deliberate list, not for all of
 * them shrunk down to fit. */
const MAX_TITLE_PLACES = 8;
/**
 * The map's own inks, from the one palette — B1896 moved them into
 * `charts.ts` so the browser's copy of the close-up map can ask for the same
 * ink by name. Named here because "auto" still reads them as words.
 */
const LAND = PALETTE.land;
/** Faint enough to be structure rather than decoration; it must never compete
 * with the route. */
const GRATICULE = PALETTE.graticule;
const LAND_EDGE = PALETTE.landEdge;
/** The basemap, in tones that survive being printed small and in one colour
 * family — a route map in a book is a backdrop, not an atlas. */
const RELIEF = PALETTE.relief;
const GLACIER = PALETTE.glacier;
const WATER = PALETTE.water;
const WATER_LINE = PALETTE.waterLine;
const BORDER = PALETTE.border;

const GUIDE = { r: 0.9, g: 0.2, b: 0.5 };

type ImageLoader = (file: string) => Uint8Array;

export type RenderOptions = {
  /** Resolves a `BookPhoto.file` to JPEG bytes. Injected so the renderer can be
   * tested without a filesystem and so media can move to object storage later
   * without touching this module. */
  loadImage: ImageLoader;
  /** Draws trim, bleed and safe-area guides. Proofing only — never for print. */
  guides?: boolean;
  document?: PdfDocumentOptions;
  /**
   * A dedicated route page's own number → its relief raster, already an
   * `SMask`-carrying `JpegImage` — B2217. Built by an async pre-pass
   * (`buildPhotobook`) before `renderVolume`/`renderBook`/`renderCover` run,
   * exactly the way `printReadyImages` prepares photographs first: `sharp`
   * is not synchronous and this whole draw pass is. `undefined`, or a page
   * number missing from the map, draws that route page exactly as it always
   * has — the capability off, a fetch that failed, or a page this layer was
   * never asked to cover (a title map, a chapter inset, the back cover) are
   * all the same case.
   */
  relief?: ReadonlyMap<number, JpegImage>;
};

export type RenderedVolume = {
  pdf: Uint8Array;
  pages: number;
  /** Files that could not be read, so a missing photo is a reported gap rather
   * than a blank page nobody notices until the proof arrives. */
  missing: string[];
};

// ---------------------------------------------------------------------------
// Millimetres to points
// ---------------------------------------------------------------------------

type Frame = {
  /** trim-relative mm → PDF points */
  x: (v: number) => number;
  y: (v: number) => number;
  len: (v: number) => number;
};

function frameFor(spec: BookSpec): Frame {
  return {
    x: (v) => mm(spec.bleedMm + v),
    y: (v) => mm(spec.bleedMm + v),
    len: (v) => mm(v),
  };
}

function rect(frame: Frame, r: RectMm) {
  return { x: frame.x(r.x), y: frame.y(r.y), width: frame.len(r.width), height: frame.len(r.height) };
}

// ---------------------------------------------------------------------------
// Small typographic helpers
// ---------------------------------------------------------------------------

function text(
  page: Page,
  frame: Frame,
  value: string,
  xMm: number,
  yMm: number,
  size: number,
  color = INK,
  font: FontName = "F1",
) {
  PdfBuilder.drawText(page, toWinAnsi(value), frame.x(xMm), frame.y(yMm), size, color, font);
}

function textRight(
  page: Page,
  frame: Frame,
  value: string,
  rightMm: number,
  yMm: number,
  size: number,
  color = INK,
  font: FontName = "F1",
) {
  const w = measure(value, size, font === "F2" ? "bold" : "regular") / mm(1);
  text(page, frame, value, rightMm - w, yMm, size, color, font);
}

/** Draws wrapped lines downward from a baseline, returning the next free y. */
function block(
  page: Page,
  frame: Frame,
  lines: string[],
  xMm: number,
  topMm: number,
  size: number,
  leading: number,
  color = INK,
  font: FontName = "F1",
): number {
  let y = topMm;
  for (const line of lines) {
    if (line) text(page, frame, line, xMm, y, size, color, font);
    y -= (size * leading) / mm(1);
  }
  return y;
}

function rule(page: Page, frame: Frame, xMm: number, yMm: number, widthMm: number, color = RULE) {
  PdfBuilder.drawLine(
    page,
    frame.x(xMm),
    frame.y(yMm),
    frame.x(xMm + widthMm),
    frame.y(yMm),
    0.6,
    color,
  );
}

/** Letter-spaced small capitals, faked by uppercasing and inserting hair
 * spaces. The base-14 fonts have no small-cap variant and this reads better on
 * paper than a shouty run of full capitals. */
function eyebrow(value: string): string {
  return value.toUpperCase().split("").join(" ");
}

/**
 * Draws a page's charts — B565.
 *
 * The whole of the arithmetic happened in `paid/photobook/lib/photobook/charts.ts`, in
 * millimetres, and `paid/photobook/lib/photobook/preview.ts` walks the identical list to make
 * the browser's copy. So this function chooses ink and pushes operators and
 * nothing else; if a bar is the wrong length the bug is in charts.ts, and it
 * is wrong in the preview too, which is how it gets noticed before a book is
 * printed rather than after.
 */
function drawShapes(
  page: Page,
  frame: Frame,
  shapes: readonly ChartShape[],
  /** `kind: "image"` shapes' own `id` → the JPEG to draw — B2217. See
   * `svgMarks`'s own `images` param, the preview's equivalent of this. */
  imageAssets?: ReadonlyMap<string, JpegImage>,
) {
  // Path syntax wants plain numbers; `PdfBuilder.drawPath` takes the string.
  const n = (v: number) => v.toFixed(3);
  const point = (p: { x: number; y: number }) => `${n(frame.x(p.x))} ${n(frame.y(p.y))}`;
  for (const shape of shapes) {
    if (shape.kind === "image") {
      const image = imageAssets?.get(shape.id);
      if (!image) continue;
      const r = rect(frame, shape);
      if (r.width <= 0 || r.height <= 0) continue;
      PdfBuilder.drawImage(page, image, r.x, r.y, r.width, r.height);
      continue;
    }
    if (shape.kind === "vehicle") {
      // Its own palette, so it is placed rather than toned — B737.
      drawVehicle(page, frame, shape.mode, shape.x, shape.y, shape.widthMm);
      continue;
    }
    if (shape.kind === "path") {
      // Already projected into millimetres by whoever computed it (B1896);
      // this is the same coordinate flip every other shape here makes. Two
      // tones rather than one, because an outline is filled and stroked.
      PdfBuilder.drawPath(page, toPdfPath(shape.d, (x, y) => [frame.x(x), frame.y(y)]), {
        fill: shape.fill ? rgbOf(shape.fill) : undefined,
        stroke: shape.stroke ? rgbOf(shape.stroke) : undefined,
        lineWidth: shape.lineWidth,
      });
      continue;
    }
    const colour = rgbOf(shape.tone);
    switch (shape.kind) {
      case "rect": {
        const r = rect(frame, shape);
        if (r.width <= 0 || r.height <= 0) break;
        PdfBuilder.drawRect(page, r.x, r.y, r.width, r.height, colour);
        break;
      }
      case "line":
        drawDashable(page, frame, [{ x: shape.x1, y: shape.y1 }, { x: shape.x2, y: shape.y2 }], colour, shape.widthMm, shape.dashMm);
        break;
      case "polyline":
        drawDashable(page, frame, shape.points, colour, shape.widthMm, shape.dashMm);
        break;
      case "area": {
        if (shape.points.length < 2) break;
        const path =
          `${point(shape.points[0])} m ` +
          shape.points.slice(1).map((p) => `${point(p)} l`).join(" ") +
          ` ${n(frame.x(shape.points[shape.points.length - 1].x))} ${n(frame.y(shape.baselineY))} l` +
          ` ${n(frame.x(shape.points[0].x))} ${n(frame.y(shape.baselineY))} l h`;
        PdfBuilder.drawPath(page, path, { fill: colour });
        break;
      }
      case "dot":
        PdfBuilder.drawCircle(page, frame.x(shape.x), frame.y(shape.y), frame.len(shape.radiusMm), colour);
        break;
      case "text":
        text(
          page,
          frame,
          shape.text,
          shape.x,
          shape.y,
          shape.sizePt,
          colour,
          shape.weight === "bold" ? "F2" : shape.weight === "italic" ? "F3" : "F1",
        );
        break;
    }
  }
}

/**
 * A run of points, dashed by hand where a dash was asked for.
 *
 * The PDF writer draws solid segments and has no dash-pattern operator, and
 * adding one would mean a second way of setting graphics state for the sake of
 * two reference lines. Cutting the run into segments is a dozen lines and
 * produces the same marks on paper.
 */
function drawDashable(
  page: Page,
  frame: Frame,
  points: readonly { x: number; y: number }[],
  colour: { r: number; g: number; b: number },
  widthMm: number,
  dashMm?: number,
) {
  const stroke = (a: { x: number; y: number }, b: { x: number; y: number }) =>
    PdfBuilder.drawLine(page, frame.x(a.x), frame.y(a.y), frame.x(b.x), frame.y(b.y), frame.len(widthMm), colour);
  for (let i = 1; i < points.length; i += 1) {
    const a = points[i - 1];
    const b = points[i];
    if (!dashMm) {
      stroke(a, b);
      continue;
    }
    const length = Math.hypot(b.x - a.x, b.y - a.y);
    const steps = Math.max(Math.floor(length / (dashMm * 2)), 1);
    for (let d = 0; d < steps; d += 1) {
      const t0 = (d * 2 * dashMm) / length;
      const t1 = Math.min(((d * 2 + 1) * dashMm) / length, 1);
      stroke(
        { x: a.x + (b.x - a.x) * t0, y: a.y + (b.y - a.y) * t0 },
        { x: a.x + (b.x - a.x) * t1, y: a.y + (b.y - a.y) * t1 },
      );
    }
  }
}

// ---------------------------------------------------------------------------
// Page furniture
// ---------------------------------------------------------------------------

function folio(page: Page, frame: Frame, spec: BookSpec, number: number, side: PageSide) {
  const type = typeScale(spec);
  const y = spec.safeMm / 2;
  if (side === "right") {
    textRight(page, frame, String(number), spec.size.trimWidthMm - spec.safeMm, y, type.folio, MUTED);
  } else {
    text(page, frame, String(number), spec.safeMm, y, type.folio, MUTED);
  }
}

function guides(page: Page, frame: Frame, spec: BookSpec, side: PageSide) {
  const t = { x: 0, y: 0, width: spec.size.trimWidthMm, height: spec.size.trimHeightMm };
  const c = contentBoxMm(spec, side);
  for (const box of [t, c]) {
    const r = rect(frame, box);
    PdfBuilder.drawLine(page, r.x, r.y, r.x + r.width, r.y, 0.3, GUIDE);
    PdfBuilder.drawLine(page, r.x, r.y + r.height, r.x + r.width, r.y + r.height, 0.3, GUIDE);
    PdfBuilder.drawLine(page, r.x, r.y, r.x, r.y + r.height, 0.3, GUIDE);
    PdfBuilder.drawLine(page, r.x + r.width, r.y, r.x + r.width, r.y + r.height, 0.3, GUIDE);
  }
  PdfBuilder.drawText(page, `trim ${spec.size.trimWidthMm}x${spec.size.trimHeightMm}mm`, frame.x(1), frame.y(-spec.bleedMm + 0.8), 4, GUIDE);
}

// ---------------------------------------------------------------------------
// Photographs
// ---------------------------------------------------------------------------

function drawPhoto(
  page: Page,
  frame: Frame,
  spec: BookSpec,
  placement: PhotoPlacement,
  image: JpegImage,
) {
  PdfBuilder.drawImageClipped(page, image, rect(frame, placement.clip), rect(frame, placement.draw));
  if (!placement.caption || !placement.captionBox) return;

  const type = typeScale(spec);
  const box = placement.captionBox;
  const lineHeight = (type.caption * 1.35) / mm(1);
  // What the band actually holds — `CAPTION_BAND_MM` is 5 mm and the caption
  // face is 2.6 mm tall, so a second line's baseline lands on the photograph
  // below. The planner raises `caption-truncated` for anything longer, which
  // is the half that was missing: this used to cut a caption to two lines in
  // silence and nothing anywhere said a word had gone. B1978.
  wrap(placement.caption, type.caption, mm(box.width))
    .slice(0, CAPTION_MAX_LINES)
    .forEach((line, i) => {
      const y = box.y + box.height - type.caption / mm(1) - i * lineHeight;
      text(page, frame, line, box.x, y, type.caption, MUTED, "F3");
    });
}

/** A missing photograph gets a ruled box saying which file it was, because a
 * silently blank page is the one error that survives all the way to print. */
function drawMissing(page: Page, frame: Frame, spec: BookSpec, placement: PhotoPlacement) {
  const r = rect(frame, placement.clip);
  PdfBuilder.drawRect(page, r.x, r.y, r.width, r.height, { r: 0.96, g: 0.96, b: 0.96 });
  PdfBuilder.drawLine(page, r.x, r.y, r.x + r.width, r.y + r.height, 0.4, RULE);
  PdfBuilder.drawLine(page, r.x, r.y + r.height, r.x + r.width, r.y, 0.4, RULE);
  const type = typeScale(spec);
  text(page, frame, `missing: ${labelOf(placement.photo)}`, placement.clip.x + 3, placement.clip.y + 3, type.caption, MUTED);
}

// ---------------------------------------------------------------------------
// The route map
// ---------------------------------------------------------------------------

/**
 * Which coastlines are worth drawing on this page.
 *
 * The baked outline is the whole world; a trip occupies a corner of it. Culling
 * by bounding box keeps the content stream to the few hundred paths that are
 * actually visible instead of several thousand that are not.
 */
function visibleLand(window: { x: number; y: number; width: number; height: number }) {
  const pad = 5;
  return landPaths().filter(
    (land) =>
      land.maxX >= window.x - pad &&
      land.minX <= window.x + window.width + pad &&
      land.maxY >= window.y - pad &&
      land.minY <= window.y + window.height + pad,
  );
}

/**
 * The land under a route, from the same basemap the website draws.
 *
 * `lib/worldLand.json` is 1:110m *coastline* with points 63 km apart, which
 * B46 measured as saying almost nothing: an inland trip was drawn on a blank
 * field at every zoom, because Switzerland has no coast. The website stopped
 * using it then; the book did not, and a four-day loop over three Alpine
 * passes printed two pages of bare graticule.
 *
 * `lib/basemap.ts` already assembles borders, lakes, rivers, relief and
 * glaciers per frame out of Natural Earth 10m. Two things make it drop
 * straight in: its projection is the same equirectangular 1000x500 this
 * planner uses, and shapes arrive as path strings that `toPdfPath` already
 * knows how to draw.
 *
 * A web frame multiplies x by `lngScale` — `cos` of the middle latitude, so a
 * map of Switzerland is not stretched sideways — but **only for the labels**.
 * The path geometry arrives unscaled, in the same units this planner uses.
 * Dividing it through by `lngScale` as well put the Alps at x 749 on a page
 * showing 520 to 527, and printed a spread of flat colour with the whole
 * basemap somewhere off to the right.
 */
function basemapUnder(points: MappedPoint[], project: (x: number, y: number) => [number, number]) {
  if (points.length === 0) return null;
  // The projection is invertible, so the plan does not have to carry lat/lng
  // as well as the projected pair it already has.
  const latLng = points.map((p) => ({
    lat: 90 - (p.y / MAP_SPACE.height) * 180,
    lng: (p.x / MAP_SPACE.width) * 360 - 180,
  }));
  const bundle = basemapForRoute(latLng);
  if (!bundle) return null;
  return { bundle, project };
}

/**
 * Dispatches a route page to its drawing routine.
 *
 * `"auto"` (absent from a book made before B1813) reaches `drawRoutePageAuto`
 * unchanged — literally the same function this file always had — so every
 * book printed before this option existed still comes out byte-for-byte the
 * same, and so does the existing test suite. Everything else is a sketch
 * built for that ticket's decision: real geometry, not a mockup, but not yet
 * chosen as anybody's default.
 */
function drawRoutePage(
  page: Page,
  frame: Frame,
  spec: BookSpec,
  view: RouteView,
  points: MappedPoint[],
  half: "left" | "right" | "full",
  side: PageSide,
  caption: string,
  mapStyle: MapStyle,
  /**
   * The title map's own complaint (B1815): "how it is labelled is bad —
   * names overlapping each other and other points". The collision rule
   * itself (`routeLabelPlacementsV2`) is a sibling branch's problem for the
   * real route spread; what a title page controls is how many labels it
   * asks for at all, and on a dense trip even correct placement runs out of
   * room. `true` keeps only the first and last named stop — the journey's
   * shape without the pile-up. Defaults to `false` so every other caller of
   * this function, and every title map's default appearance since B1813
   * added the style, is unchanged.
   */
  sparseLabels = false,
  /** See `BookOptions.mapPlaces` — B2049. */
  mapPlaces = false,
  /** See `BookOptions.mapTerrain` — B2049. */
  mapTerrain = false,
  /** The title map's own uncovered band — B2049. See `routeMapShapes`. */
  titleBand?: { topMm: number },
  /** This page's own relief raster, already resolved — B2217. Only the
   * dedicated route page (`drawPage`'s `case "route"`) ever passes one; the
   * title map and chapter inset calls below leave it `undefined`. */
  reliefAsset?: JpegImage,
) {
  // Everything but "auto" is geometry computed in `paid/photobook/lib/photobook/routeMap.ts`
  // and drawn twice — here in ink, and in the browser by `preview.ts` — which
  // is B1896's whole fix: the composer used to draw "auto" whatever the book
  // was set to, so the page the owner decided from was not the page the
  // printer would produce.
  const shapes = routePageShapes(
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
    reliefAsset ? "relief" : undefined,
  );
  if (!shapes) {
    drawRoutePageAuto(page, frame, spec, view, points, half, side, caption);
    return;
  }
  const imageAssets = reliefAsset ? new Map([["relief", reliefAsset]]) : undefined;
  const box = rect(frame, shapes.clip);
  PdfBuilder.pushClip(page, box.x, box.y, box.width, box.height);
  drawShapes(page, frame, shapes.inside, imageAssets);
  PdfBuilder.popClip(page);
  drawShapes(page, frame, shapes.outside, imageAssets);
}

function drawRoutePageAuto(
  page: Page,
  frame: Frame,
  spec: BookSpec,
  view: RouteView,
  points: MappedPoint[],
  half: "left" | "right" | "full",
  side: PageSide,
  caption: string,
) {
  const type = typeScale(spec);
  const map = mapProjector(view, spec, half);
  const project = (mx: number, my: number): [number, number] => {
    const [x, y] = map.project(mx, my);
    return [frame.x(x), frame.y(y)];
  };

  const clip = rect(frame, mapClipMm(spec, half));
  PdfBuilder.pushClip(page, clip.x, clip.y, clip.width, clip.height);

  for (const land of visibleLand(map.window)) {
    PdfBuilder.drawPath(page, toPdfPath(land.d, project), {
      fill: LAND,
      stroke: LAND_EDGE,
      lineWidth: 0.3,
    });
  }

  // Then the detail, in the order a cartographer would lay it: ground, ice,
  // water, then the lines people drew on it. Roads, railways and towns are
  // deliberately left out — this is the backdrop to a journey, and a book
  // page is small.
  const under = basemapUnder(points, project);
  if (under) {
    const paint = (paths: readonly string[], style: Parameters<typeof PdfBuilder.drawPath>[2]) => {
      for (const d of paths) PdfBuilder.drawPath(page, toPdfPath(d, under.project), style);
    };
    paint(under.bundle.relief, { fill: RELIEF });
    paint(under.bundle.glaciers, { fill: GLACIER });
    paint(under.bundle.lakes, { fill: WATER, stroke: WATER_LINE, lineWidth: 0.2 });
    paint(under.bundle.rivers, { stroke: WATER_LINE, lineWidth: 0.35 });
    paint(under.bundle.borders, { stroke: BORDER, lineWidth: 0.4 });
  }

  /**
   * A graticule, drawn over the land.
   *
   * A spread framed tightly on a fortnight's driving can land entirely inside
   * one country, and the baked outline holds coastlines and nothing else — so
   * that page came out as a rectangle of flat grey with a line on it, which
   * reads as a rendering failure rather than as the middle of a continent.
   * Meridians and parallels give the page structure and, more usefully, a
   * sense of how far apart the stops actually are. Drawn after the land and
   * not before it: the land is a filled path, so a graticule underneath it is
   * a graticule nobody sees.
   *
   * The spacing is chosen so the spread carries roughly six lines each way at
   * any zoom: a fixed interval would be one line across Utah and four hundred
   * across the Pacific.
   */
  const step = graticuleStep(map.window.width);
  const first = (v: number) => Math.ceil(v / step) * step;
  for (let gx = first(map.window.x); gx < map.window.x + map.window.width; gx += step) {
    const [x0, y0] = project(gx, map.window.y);
    const [x1, y1] = project(gx, map.window.y + map.window.height);
    PdfBuilder.drawPath(page, `${x0.toFixed(2)} ${y0.toFixed(2)} m ${x1.toFixed(2)} ${y1.toFixed(2)} l`, {
      stroke: GRATICULE,
      lineWidth: 0.25,
    });
  }
  for (let gy = first(map.window.y); gy < map.window.y + map.window.height; gy += step) {
    const [x0, y0] = project(map.window.x, gy);
    const [x1, y1] = project(map.window.x + map.window.width, gy);
    PdfBuilder.drawPath(page, `${x0.toFixed(2)} ${y0.toFixed(2)} m ${x1.toFixed(2)} ${y1.toFixed(2)} l`, {
      stroke: GRATICULE,
      lineWidth: 0.25,
    });
  }

  if (points.length >= 2) {
    const path = points
      .map((p, i) => {
        const [x, y] = project(p.x, p.y);
        return `${x.toFixed(2)} ${y.toFixed(2)} ${i === 0 ? "m" : "l"}`;
      })
      .join(" ");
    PdfBuilder.drawPath(page, path, { stroke: ACCENT, lineWidth: 1.6 });
  }

  const plotted = points.map((p) => {
    const [x, y] = project(p.x, p.y);
    return { location: p.location, x, y };
  });

  // Every dot before any label. Drawing them interleaved lets a later dot's
  // white halo paint over the first word of an earlier label, which is the
  // kind of thing that turns "Ho Chi Minh City" into "Chi Minh City" and is
  // invisible until you look at a rendered page.
  for (const p of plotted) {
    PdfBuilder.drawCircle(page, p.x, p.y, mm(1.6), PAPER);
    PdfBuilder.drawCircle(page, p.x, p.y, mm(1.1), ACCENT);
  }

  // A label every so often. Every stop labelled turns a map into a list, and
  // on a long trip the names simply overlap. Bounded by the content box, not
  // the clip box: the clip runs into the bleed and across the fold, so a
  // label can sit well inside it and still be guillotined off the finished
  // page or swallowed by the binding. The rule itself — which stops get a
  // name and which side of the dot it goes on — is `routeLabelPlacements` in
  // plan.ts, shared with the preview since B552 so the two cannot drift the
  // way B519 found them.
  const box = contentBoxMm(spec, side);
  const leftEdge = frame.x(box.x);
  const rightEdge = frame.x(box.x + box.width);
  // Which stop belongs to *this* page — its own trim, gutter included, so a
  // stop whose dot falls in the gutter band still belongs to exactly one
  // page rather than to neither (B1000). The label itself still only ever
  // anchors inside `leftEdge`/`rightEdge` above.
  const ownerEdges = { left: frame.x(0), right: frame.x(spec.size.trimWidthMm) };
  for (const placement of routeLabelPlacements(
    plotted,
    leftEdge,
    rightEdge,
    mm(2.2),
    mm(9),
    (location) => measure(location, type.caption, "bold"),
    ownerEdges,
  )) {
    PdfBuilder.drawText(
      page,
      toWinAnsi(placement.location),
      placement.anchorX,
      placement.y - mm(1),
      type.caption,
      INK,
      "F2",
    );
  }

  PdfBuilder.popClip(page);

  // The caption prints once — on the right page of a spread, or on the one
  // page a compact route got instead (B1000).
  if (half === "right" || half === "full") {
    textRight(
      page,
      frame,
      caption,
      spec.size.trimWidthMm - spec.safeMm,
      spec.safeMm,
      type.caption,
      MUTED,
      "F3",
    );
  }
}

/**
 * A quiet paper band, drawn over the bottom of whatever came before it —
 * B1815's fallback for a title or chapter style that puts type over a
 * photograph or a map. This module cannot honestly promise arbitrary art
 * behind arbitrary type will still read, so the type sits on paper instead:
 * safe, and plainly a simplification rather than a solved contrast problem.
 */
/** The share of the content box the quiet paper band under the title type
 * covers. `preview.ts` draws the same band from the same number. */
const QUIET_STRIP_SHARE = 0.46;

function drawQuietStrip(
  page: Page,
  frame: Frame,
  spec: BookSpec,
  c: { x: number; y: number; width: number; height: number },
  shareOfTrim = QUIET_STRIP_SHARE,
  color: Rgb = FAINT,
) {
  const height = c.height * shareOfTrim;
  PdfBuilder.drawRect(
    page,
    frame.x(-spec.bleedMm),
    frame.y(-spec.bleedMm),
    frame.len(spec.size.trimWidthMm + spec.bleedMm * 2),
    frame.len(height + spec.bleedMm),
    color,
  );
}

/** How much further up the page the quiet band has to reach because the
 * title carries the introduction — B2028. Zero on a page that does not. */
function titleIntroStripLift(plan: Extract<BookPage, { kind: "title" }>): number {
  return plan.intro && plan.intro.length > 0 ? titleIntroRoomShare(plan.style) : 0;
}

function drawBackgroundPhoto(
  page: Page,
  frame: Frame,
  spec: BookSpec,
  images: Map<string, JpegImage | null>,
  placement: PhotoPlacement,
) {
  const image = images.get(placement.photo.file);
  if (image) drawPhoto(page, frame, spec, placement, image);
  else drawMissing(page, frame, spec, placement);
}

/** The one title page the book has always had — type, a rule, the dates —
 * pulled out of `drawTitlePage` so every style below can put it wherever it
 * wants rather than duplicating it. */
function drawTitleTextBlock(
  page: Page,
  frame: Frame,
  c: { x: number; y: number; width: number; height: number },
  type: ReturnType<typeof typeScale>,
  plan: Extract<BookPage, { kind: "title" }>,
  /**
   * B1815's photo- and grid-backed styles skip the party — not because a
   * drawing looks wrong on a photograph, but because this file cannot prove
   * it never will: `drawTravellers` is sized and placed for a bare page,
   * rising well above `titleTop`, and the quiet paper strip under
   * `drawTitlePage`'s other styles is sized for the text alone. Rather than
   * grow the strip to chase whatever the tallest party happens to draw, the
   * figures are left off where they would stand on the photo. Honest
   * simplification, not a solved layout — see `drawTitlePage`'s own note.
   */
  withFigures = true,
  /**
   * `"fullbleed"`'s own fix (B1815): the owner's verdict was "no text or
   * title can be seen" — true, the style drew a photograph and nothing else.
   * A dark scrim now sits under this block for that style, and `reversed`
   * swaps the ink for paper-white and the muted grey for a lighter one so
   * the words still read against it. Every other style keeps drawing on
   * paper, unaffected.
   */
  reversed = false,
  /**
   * Where the block's own baseline sits, as a share of the content box —
   * defaults to {@link TITLE_BASELINE_SHARE}, but `"fullbleed"` (B2045)
   * passes `fullbleedTitleLayout`'s own share instead, so the block centres
   * in the band that style measured for it rather than sitting at its foot.
   */
  baselineShare = TITLE_BASELINE_SHARE,
  /**
   * Extra paper between the title and the dates/names line under it, on top
   * of the gap this function already leaves — the owner's B2045 addition,
   * `"fullbleed"` only; every other style passes 0 and keeps its raster.
   */
  underGapMm = 0,
) {
  const titleColor = reversed ? PAPER : INK;
  const mutedColor = reversed ? LIGHT_MUTED : MUTED;
  // One group, sitting on the lower third — the title page's whole job is
  // to be quiet and unmistakably the front of something.
  const lines = wrap(plan.title, type.display, mm(c.width), "bold");
  /**
   * A page that carries the introduction draws its whole block higher, by
   * exactly the share of the page `titleIntroRoomShare` lends it — B2028.
   * The block keeps its shape; what changes is that the paper it leaves
   * beneath the names is the paper the introduction was measured against.
   */
  const introLift = plan.intro && plan.intro.length > 0 ? titleIntroRoomShare(plan.style) * c.height : 0;
  const titleBaseline = c.y + c.height * baselineShare + introLift;
  if (withFigures) {
    /**
     * The party, standing on the title — B749, placed off the title's own
     * top since B756 rather than at a fraction of the page.
     *
     * A percentage was two numbers that had to agree by coincidence, and
     * they stopped agreeing the moment a party of five was drawn against a
     * title long enough to wrap: the figures came down through the words.
     * The top of the first line is where the title actually ends, so that
     * is what the feet stand on, plus a gap. Party-independent, wrap-
     * independent, and it cannot overlap by arithmetic.
     */
    const titleTop = titleBaseline + (type.display * 0.72) / mm(1);
    drawTravellers(page, (xMm, yMm) => [frame.x(xMm), frame.y(yMm)], {
      x: c.x,
      y: titleTop + 5,
      // Left-aligned with the title rather than centred over it: everything
      // else on this page hangs off the same margin, and a centred mark
      // above ranged-left type reads as two decisions instead of one.
      width: c.height * 0.28,
      height: c.height * 0.2,
    }, plan.figures);
  }
  let y = titleBaseline;
  for (const line of lines) {
    text(page, frame, line, c.x, y, type.display, titleColor, "F2");
    y -= (type.display * 1.16) / mm(1);
  }
  y += (type.display * 1.16) / mm(1);
  y -= (type.display * 1.5) / mm(1) + underGapMm;
  if (plan.tagline) {
    for (const line of wrap(plan.tagline, type.subheading, mm(c.width), "regular")) {
      text(page, frame, line, c.x, y, type.subheading, mutedColor, "F3");
      y -= (type.subheading * 1.4) / mm(1);
    }
    y -= 4;
  }
  rule(page, frame, c.x, y, Math.min(c.width, 56), ACCENT);
  y -= 7;
  text(page, frame, eyebrow(plan.dates), c.x, y, type.caption, titleColor);
  y -= 6;
  text(page, frame, plan.travellers, c.x, y, type.caption, mutedColor);
  if (plan.volume) text(page, frame, plan.volume, c.x, y - 6, type.caption, mutedColor, "F3");
  /**
   * A short introduction, under the names — B2028. The lines are the trip's
   * own words, wrapped by `titleIntroLines` against exactly the room this
   * block leaves below itself, so nothing here can be cut: the planner
   * budgeted for the volume line whether or not this book prints one, which
   * is why the only arithmetic left is where to start.
   */
  if (plan.intro && plan.intro.length > 0) {
    let iy = (plan.volume ? y - 6 : y) - TITLE_INTRO_GAP_MM;
    for (const line of plan.intro) {
      text(page, frame, line, c.x, iy, type.body, titleColor);
      iy -= (type.body * type.leading) / mm(1);
    }
  }
}

/**
 * Sketch-quality title page variants — B1815, for the owner's paper
 * comparison. `"journal"` is `drawTitleTextBlock` alone, exactly what this
 * page has always drawn; every other value adds a background first (a photo,
 * a map, a flat ground, a list of places) and most still finish with the same
 * text block. No new UI string: nothing here is a label, only the trip's own
 * words and punctuation this file already used elsewhere (the followers
 * page's own "  ·  " join).
 */
function drawTitlePage(
  page: Page,
  frame: Frame,
  spec: BookSpec,
  c: { x: number; y: number; width: number; height: number },
  type: ReturnType<typeof typeScale>,
  images: Map<string, JpegImage | null>,
  plan: Extract<BookPage, { kind: "title" }>,
) {
  switch (plan.style) {
    case "fullbleed":
      // The owner's verdict: "not good, no text or title can be seen" — true,
      // this drew a photograph and stopped. Fixed the same way `magazine`
      // reads on its photograph, but with the strip in ink rather than paper
      // and the type reversed, so the page stays edge-to-edge photograph
      // rather than gaining `magazine`'s visible paper band.
      if (plan.photo) drawBackgroundPhoto(page, frame, spec, images, plan.photo);
      {
        // B2045: the band used to be a hard 0.4 with no
        // `titleIntroStripLift`, unlike every sibling style, so the
        // introduction's raised block printed white type above its own
        // paper. Now it is measured from the block itself, the same way
        // `preview.ts` measures it, so the two agree and a three-line title
        // cannot outgrow the band that is supposed to carry it.
        const layout = fullbleedTitleLayout(plan, type, c);
        drawQuietStrip(page, frame, spec, c, layout.bandShare, INK);
        // Only the title's own point size caps — `titleType` differs from
        // `type` in nothing else, so the tagline, dates and names keep their
        // usual size even on the one title long enough to trigger this.
        const titleType =
          layout.displayScale < 1
            ? { ...type, display: Math.round(type.display * layout.displayScale * 10) / 10 }
            : type;
        drawTitleTextBlock(page, frame, c, titleType, plan, false, true, layout.baselineShare, TITLE_UNDER_GAP_MM);
      }
      return;
    case "magazine":
      if (plan.photo) drawBackgroundPhoto(page, frame, spec, images, plan.photo);
      drawQuietStrip(page, frame, spec, c, QUIET_STRIP_SHARE + titleIntroStripLift(plan));
      drawTitleTextBlock(page, frame, c, type, plan, false);
      return;
    case "map":
      if (plan.route) {
        // The book's own `mapStyle` — B2049, replacing the `"closeup"` this
        // used to force: numbered, chapters and countries are now title
        // options too, exactly as they already are for the route spread.
        // `sparseLabels` stays `true` regardless — the owner's complaint was
        // the names, piled on top of each other on a busy leg; a title page
        // has room for the journey's shape and its two ends, not a
        // gazetteer, whichever style draws it.
        //
        // `titleBand` frames and clips the route into the part of the page
        // the quiet strip below does not then cover — B2049's other half of
        // the same finding: a route drawn against the whole page and then
        // covered from the knees down was mostly a route nobody saw.
        const bandTopMm = titleMapBandTopMm(c.height, plan.style, Boolean(plan.intro && plan.intro.length > 0));
        drawRoutePage(
          page,
          frame,
          spec,
          plan.route.view,
          plan.route.points,
          "full",
          plan.side,
          "",
          plan.mapStyle,
          true,
          plan.mapPlaces,
          plan.mapTerrain,
          { topMm: bandTopMm },
        );
      }
      drawQuietStrip(page, frame, spec, c, QUIET_STRIP_SHARE + titleIntroStripLift(plan));
      drawTitleTextBlock(page, frame, c, type, plan, false);
      return;
    case "tone":
      PdfBuilder.drawRect(
        page,
        frame.x(-spec.bleedMm),
        frame.y(-spec.bleedMm),
        frame.len(spec.size.trimWidthMm + spec.bleedMm * 2),
        frame.len(spec.size.trimHeightMm + spec.bleedMm * 2),
        FAINT,
      );
      break;
    case "window":
      if (plan.photo) drawBackgroundPhoto(page, frame, spec, images, plan.photo);
      break;
    case "grid":
      if (plan.photos) for (const p of plan.photos) drawBackgroundPhoto(page, frame, spec, images, p);
      drawTitleTextBlock(page, frame, c, type, plan, false);
      return;
    case "places":
      // The owner's verdict: today's tiny grey wall \u2014 every place joined by
      // "\u00b7" and wrapped like a paragraph \u2014 "reads as a wall". This is
      // the deliberate typographic list that verdict asked for instead: one
      // place per line, printed large enough to be a list rather than a
      // caption, capped so it cannot run into the title block below it.
      if (plan.places && plan.places.length > 0) {
        // Capped rather than trailed with a "+N more" — that would be a new
        // label, and this style already says "no new UI string" (nothing
        // drawn here is anything but the trip's own place names).
        let py = c.y + c.height - 4;
        for (const place of plan.places.slice(0, MAX_TITLE_PLACES)) {
          for (const line of wrap(place, type.subheading, mm(c.width), "regular")) {
            text(page, frame, line, c.x, py, type.subheading, INK, "F3");
            py -= (type.subheading * 1.35) / mm(1);
          }
        }
      }
      break;
    case "journal":
    default:
      break;
  }
  drawTitleTextBlock(page, frame, c, type, plan);
}

/**
 * Sketch-quality chapter divider variants — B1815, same ticket and same
 * caveat as `drawTitlePage`. `"stats"` is today's divider exactly — name,
 * dates, the day/photo count, the party mark; the others trade some of that
 * for a photograph or a map fragment of the chapter, and fall back to the
 * same quiet paper strip `drawTitlePage` uses wherever type would otherwise
 * sit on a photograph.
 */
function drawChapterPage(
  page: Page,
  frame: Frame,
  spec: BookSpec,
  c: { x: number; y: number; width: number; height: number },
  type: ReturnType<typeof typeScale>,
  images: Map<string, JpegImage | null>,
  plan: Extract<BookPage, { kind: "chapter" }>,
) {
  if (plan.style === "fullbleed" && plan.photo) {
    drawBackgroundPhoto(page, frame, spec, images, plan.photo);
    // 0.64, not `drawTitlePage`'s 0.46: the divider's own name sits at the
    // page's own half rather than at the title's lower third, so the strip
    // has to reach further up to actually get under it — see the eyebrow
    // line two below, which is the highest text this page draws.
    drawQuietStrip(page, frame, spec, c, 0.64);
  } else if (plan.style === "map" && plan.route) {
    drawRoutePage(page, frame, spec, plan.route.view, plan.route.points, "full", plan.side, "", "closeup");
    drawQuietStrip(page, frame, spec, c, 0.64);
  } else if (plan.style === "stats" && plan.route) {
    // The country's own outline with this chapter's stops on it — B1979.
    // Above the name, which sits at the page's half, so nothing overlaps.
    drawShapes(page, frame, chapterDividerShapes(spec, plan.side, plan.countryCode, plan.route.points));
  }

  const lines = wrap(plan.country, type.display, mm(c.width), "bold");
  let y = c.y + c.height * 0.5;
  text(page, frame, eyebrow(plan.label), c.x, y + (type.display * 1.6) / mm(1), type.caption, MUTED);
  for (const line of lines) {
    text(page, frame, line, c.x, y, type.display, INK, "F2");
    y -= (type.display * 1.15) / mm(1);
  }
  rule(page, frame, c.x, y + 4, Math.min(c.width, 60), ACCENT);
  if (plan.style === "typeonly") return;
  text(page, frame, plan.dates, c.x, y - 6, type.subheading, INK);
  if (plan.style === "stats") text(page, frame, plan.stats, c.x, y - 14, type.caption, MUTED);
  // The party, arriving in this country — B727. At the foot of the page
  // and small, on the same margin everything else here hangs off, so it
  // reads as a mark rather than an illustration. `drawTravellers` returns
  // immediately for an empty list, which is every book that did not ask
  // for this and every journal that has described nobody.
  drawTravellers(page, (xMm, yMm) => [frame.x(xMm), frame.y(yMm)], {
    x: c.x,
    y: c.y + c.height * 0.06,
    width: c.height * 0.2,
    height: c.height * 0.14,
  }, plan.figures);
}

function drawPage(
  builder: PdfBuilder,
  plan: BookPage,
  spec: BookSpec,
  options: RenderOptions,
  images: Map<string, JpegImage | null>,
) {
  const media = pageMediaBoxMm(spec);
  // TrimBox spans the whole page, which is what Gelato's own downloadable
  // product template does — see `renderCover` for the whole reasoning.
  const page = builder.addPage(mm(media.width), mm(media.height), {
    x: 0,
    y: 0,
    width: mm(media.width),
    height: mm(media.height),
  });
  const frame = frameFor(spec);
  const type = typeScale(spec);
  const c = contentBoxMm(spec, plan.side);

  // Paper. Painted rather than left to the substrate so that a page which is
  // mostly white still declares its colour, and so a viewer with a dark theme
  // does not show a transparent page.
  PdfBuilder.drawRect(page, 0, 0, mm(media.width), mm(media.height), PAPER);

  switch (plan.kind) {
    case "title": {
      drawTitlePage(page, frame, spec, c, type, images, plan);
      break;
    }

    case "intro": {
      text(page, frame, eyebrow(plan.heading), c.x, c.y + c.height - 6, type.caption, MUTED);
      rule(page, frame, c.x, c.y + c.height - 12, Math.min(c.width, 40), ACCENT);
      block(page, frame, plan.lines, c.x, c.y + c.height - 24, type.body, type.leading);
      folio(page, frame, spec, plan.number, plan.side);
      break;
    }

    case "route":
      drawRoutePage(
        page,
        frame,
        spec,
        plan.view,
        plan.points,
        plan.half,
        plan.side,
        plan.caption,
        plan.mapStyle,
        false,
        plan.mapPlaces,
        plan.mapTerrain,
        undefined,
        // B2217. Only the dedicated route page reads this map — a title
        // map, a chapter inset and the back cover never do.
        options.relief?.get(plan.number),
      );
      break;

    case "chapter": {
      drawChapterPage(page, frame, spec, c, type, images, plan);
      break;
    }

    case "day": {
      // B1815's "bigshort" draws its body and caption text at a larger scale
      // than the rest of the book — `textFormScale` is the same number
      // `materialise` measured with, so what was wrapped is what is drawn.
      const scale = textFormScale(plan.textForm);
      const bodySize = type.body * scale;
      const captionSize = type.caption * scale;
      // Before the type, so the words are never printed over the picture: the
      // photograph occupies the foot of the page and the column above it was
      // shortened to match (see PHOTO_SHARE in plan.ts). "twocolumn" pages
      // carry no photo at all, so this is simply skipped for them.
      if (plan.photo) {
        const image = images.get(plan.photo.photo.file);
        if (image) drawPhoto(page, frame, spec, plan.photo, image);
        else drawMissing(page, frame, spec, plan.photo);
      }
      // A short day's second photograph, beside the first at the foot — B2033.
      if (plan.secondPhoto) {
        const image = images.get(plan.secondPhoto.photo.file);
        if (image) drawPhoto(page, frame, spec, plan.secondPhoto, image);
        else drawMissing(page, frame, spec, plan.secondPhoto);
      }
      // These gaps are `DAY_HEADING_*_MM` from plan.ts, not local numbers —
      // `dayHeadingHeightMm` there does this same arithmetic to budget the
      // day's prose, and the two must never drift apart again (B1895).
      let y = c.y + c.height - DAY_HEADING_TOP_MM;
      text(page, frame, eyebrow(plan.dateLabel), c.x, y, type.caption, MUTED);
      y -= DAY_HEADING_TITLE_GAP_MM;
      for (const line of wrap(plan.title, type.heading, mm(c.width), "bold")) {
        text(page, frame, line, c.x, y, type.heading, INK, "F2");
        y -= (type.heading * 1.2) / mm(1);
      }
      text(page, frame, plan.location, c.x, y - 1, type.caption, ACCENT);
      // The day's own reading, at the other end of the same baseline — B1978.
      // Right-aligned so it needs no room of its own in the heading block,
      // which `dayHeadingHeightMm` budgets; absent on a day nobody measured.
      if (plan.weather) {
        const w = measure(plan.weather, type.caption) / mm(1);
        text(page, frame, plan.weather, c.x + c.width - w, y - 1, type.caption, MUTED, "F3");
      }
      y -= DAY_HEADING_LOCATION_GAP_MM;
      if (plan.leg) {
        text(page, frame, plan.leg.text, c.x, y + 3, type.caption, MUTED, "F3");
        y -= DAY_HEADING_LEG_GAP_MM;
      }
      rule(page, frame, c.x, y, Math.min(c.width, 30), RULE);
      y -= DAY_HEADING_RULE_GAP_MM;
      if (plan.textForm === "twocolumn" && plan.columnSplit !== undefined) {
        // The column's own width, split the same way `twoColumnDayDrafts`
        // wrapped it — `TWO_COLUMN_GUTTER_MM` is the one shared number.
        const colWidth = (c.width - TWO_COLUMN_GUTTER_MM) / 2;
        block(page, frame, plan.lines.slice(0, plan.columnSplit), c.x, y, bodySize, type.leading);
        block(
          page,
          frame,
          plan.lines.slice(plan.columnSplit),
          c.x + colWidth + TWO_COLUMN_GUTTER_MM,
          y,
          bodySize,
          type.leading,
        );
        if (plan.truncated) {
          text(page, frame, plan.continued, c.x, c.y + 4, captionSize, MUTED, "F3");
        }
      } else {
        y = block(page, frame, plan.lines, c.x, y, bodySize, type.leading);
        if (plan.truncated) {
          text(page, frame, plan.continued, c.x, y, captionSize, MUTED, "F3");
        }
      }
      if (plan.captions.length > 0) {
        let cy = c.y + 4 + (plan.captions.length - 1) * (type.caption * 1.5) / mm(1);
        rule(page, frame, c.x, cy + 6, Math.min(c.width, 20), RULE);
        for (const caption of plan.captions) {
          // Already clipped to one line by the planner, which is also what
          // warns about it (B1978) — so this draws what it is given rather
          // than silently cutting a second copy of the same decision.
          text(page, frame, caption, c.x, cy, type.caption, MUTED, "F3");
          cy -= (type.caption * 1.5) / mm(1);
        }
      }
      folio(page, frame, spec, plan.number, plan.side);
      break;
    }

    case "photos": {
      for (const placement of plan.placements) {
        const image = images.get(placement.photo.file);
        if (image) drawPhoto(page, frame, spec, placement, image);
        else drawMissing(page, frame, spec, placement);
      }
      if (plan.layout !== "full-bleed") folio(page, frame, spec, plan.number, plan.side);
      break;
    }

    case "followers": {
      // Measured once in `followersLayout` — B2036 — so the block hangs where
      // the plan said and the lines are the lines the plan warned about.
      const fit = followersLayout(c, plan.note, plan.names, type);
      let fy = fit.eyebrow;
      text(page, frame, eyebrow(plan.heading), c.x, fy, type.caption, MUTED);
      fy -= 10;
      rule(page, frame, c.x, fy, Math.min(c.width, 30), ACCENT);
      fy -= 12;
      for (const line of fit.noteLines) {
        text(page, frame, line, c.x, fy, type.subheading, INK);
        fy -= (type.subheading * 1.4) / mm(1);
      }
      fy -= 6;
      // Set as running text rather than a column of one name per line: forty
      // names down the left edge is a phone book, and these are people who
      // read somebody's days as they were written.
      for (const line of fit.nameLines) {
        text(page, frame, line, c.x, fy, type.body, MUTED);
        fy -= (type.body * 1.6) / mm(1);
      }
      folio(page, frame, spec, plan.number, plan.side);
      break;
    }

    // Three pages that are nothing but their charts — B565. Every mark was
    // measured in `paid/photobook/lib/photobook/charts.ts` and the browser preview walks the
    // same list, so the composer cannot show a page the press will not print.
    case "transport":
    case "costs":
    case "analytics":
      drawShapes(page, frame, plan.shapes);
      folio(page, frame, spec, plan.number, plan.side);
      break;

    case "colophon": {
      // The opener baseline, risen only as far as the lines need — B2036.
      // `y` is the first line's baseline; the eyebrow sits 14 mm above it.
      let y = colophonEyebrow(c, plan.lines, type, plan.figures.length > 0, plan.mapCredit) - 14;
      // Standing on the block's own top, not at a fraction of the page —
      // B764, the same fault and the same fix as the title page's in B756.
      // The eyebrow's baseline is `y + 14`, so this is where the words
      // actually end whatever they say.
      const blockTop = y + 14 + (type.caption * 0.72) / mm(1);
      drawTravellers(page, (xMm, yMm) => [frame.x(xMm), frame.y(yMm)], {
        x: c.x,
        y: blockTop + 4,
        width: c.height * 0.17,
        height: c.height * 0.12,
      }, plan.figures);
      text(page, frame, eyebrow(plan.heading), c.x, y + 14, type.caption, MUTED);
      rule(page, frame, c.x, y + 8, Math.min(c.width, 30), ACCENT);
      for (const line of plan.lines) {
        if (line) {
          for (const wrapped of wrap(line, type.body, mm(c.width))) {
            text(page, frame, wrapped, c.x, y, type.body, line === plan.lines[0] ? INK : MUTED);
            y -= (type.body * 1.5) / mm(1);
          }
        } else {
          y -= (type.body * 0.9) / mm(1);
        }
      }
      // The one map-credit paragraph, small type, never truncated — B2260.
      // Budget matches `colophonEyebrow`'s own `creditMm` exactly: a gap the
      // size of a blank line, then this many wrapped caption-size lines.
      if (plan.mapCredit) {
        y -= (type.body * 0.9) / mm(1);
        for (const wrapped of wrap(plan.mapCredit, type.caption, mm(c.width))) {
          text(page, frame, wrapped, c.x, y, type.caption, MUTED);
          y -= (type.caption * 1.4) / mm(1);
        }
      }
      folio(page, frame, spec, plan.number, plan.side);
      break;
    }

    case "blank":
      break;

    case "free": {
      if (plan.background) PdfBuilder.drawRect(page, 0, 0, mm(media.width), mm(media.height), rgb(plan.background, PAPER));
      drawFreeElements(pageSurface(page, spec, images, plan.stops), plan.elements);
      break;
    }
  }

  if (options.guides) guides(page, frame, spec, plan.side);
}

// ---------------------------------------------------------------------------
// A volume, and its cover
// ---------------------------------------------------------------------------

function loadAll(volume: BookVolume, options: RenderOptions) {
  const images = new Map<string, JpegImage | null>();
  const missing: string[] = [];
  const files = new Set<string>();
  for (const page of volume.pages) {
    if (page.kind === "photos") for (const p of page.placements) files.add(p.photo.file);
    // A day page carries one too, and forgetting it here prints a "missing"
    // box on every day of the book rather than failing anywhere visible.
    if (page.kind === "day" && page.photo) files.add(page.photo.photo.file);
    // A short day's second foot photograph — B2033. Same trap: forget it
    // here and it prints as "missing" instead of drawing.
    if (page.kind === "day" && page.secondPhoto) files.add(page.secondPhoto.photo.file);
    // The photo-carrying title and chapter styles — B1815's sketch. Same trap
    // as the day page above: forget them here and every one of those styles
    // prints the missing-photograph box instead of the photograph.
    if (page.kind === "title") {
      if (page.photo) files.add(page.photo.photo.file);
      for (const p of page.photos ?? []) files.add(p.photo.file);
    }
    if (page.kind === "chapter" && page.photo) files.add(page.photo.photo.file);
    // The helper's own pages (free.ts): every photo element.
    if (page.kind === "free") for (const e of page.elements) if (e.type === "photo") files.add(e.file);
  }
  for (const e of [...(volume.cover.free?.front ?? []), ...(volume.cover.free?.back ?? []), ...(volume.cover.free?.spine?.elements ?? [])]) if (e.type === "photo") files.add(e.file);
  if (volume.cover.frontPhoto) files.add(volume.cover.frontPhoto.file);
  // The back cover's own photograph(s) — B2216. Same trap as every photo
  // above: forget one here and `images.get` returns nothing, and the panel
  // silently prints no photograph rather than failing anywhere visible.
  if (volume.cover.backPhoto) files.add(volume.cover.backPhoto.file);
  for (const photo of volume.cover.backPhotos ?? []) files.add(photo.file);
  for (const file of files) {
    try {
      images.set(file, readJpeg(options.loadImage(file)));
    } catch (err) {
      images.set(file, null);
      missing.push(`${file}: ${(err as Error).message}`);
    }
  }
  return { images, missing };
}

export function renderVolume(
  volume: BookVolume,
  spec: BookSpec,
  options: RenderOptions,
): RenderedVolume {
  const { images, missing } = loadAll(volume, options);
  const builder = new PdfBuilder(options.document ?? {});
  drawInteriorPages(builder, volume, spec, options, images);
  return { pdf: builder.build(), pages: volume.pages.length, missing };
}

/**
 * The whole book as one document: the cover sheet, then every page — B1180.
 *
 * **This is the shape Gelato actually wants**, and the two-file split was ours
 * rather than theirs. Their own downloadable template is one file whose first
 * page is the wrap and whose remaining pages are the interior
 * (`docs/providers/gelato-templates/README.md`), and their uploader says so in
 * as many words when handed an interior on its own:
 *
 * ```
 * Product requires exactly 45 pages, while PDF contains 44 pages
 * Product requires that page 1 would be exactly 409.81 x 206.0 mm.
 *   Page size in provided PDF is 206.0 x 206.0 mm.
 * ```
 *
 * Both complaints are the same complaint: page 1 is missing, and page 1 is the
 * cover. 45 = 42 pages of book + 2 blank leaves + 1 cover, which is the
 * `pageCount + 3` the API had already been measured to want (B1173) — the two
 * surfaces agree, and we were the odd one out.
 *
 * `pages` stays the book's own count for the same reason it does in
 * `renderVolume`: it is what gets quoted, charged and declared. Neither the
 * cover nor the leaves are pages of the book.
 */
export function renderBook(
  volume: BookVolume,
  spec: BookSpec,
  options: RenderOptions,
): RenderedVolume {
  const { images, missing } = loadAll(volume, options);
  const builder = new PdfBuilder(options.document ?? {});
  drawCoverPage(builder, volume, spec, options, images);
  drawInteriorPages(builder, volume, spec, options, images);
  return { pdf: builder.build(), pages: volume.pages.length, missing };
}

/**
 * The two blank leaves Gelato counts and we did not draw — B1173.
 *
 * Their prepress refuses a book whose files do not total `pageCount + 3`, and
 * says so exactly:
 *
 * ```
 * sent 46  →  counted 47 (46 + our 1 cover page), required 49
 * sent 42  →  counted 43 (42 + our 1 cover page), required 45
 * ```
 *
 * Measured twice against the live API, and confirmed from the other side: with
 * `pageCount: 40` and those same 43 pages, prepress said nothing about the
 * files at all. Their own downloadable template agrees — 31 pages for the
 * 28-page product, being one cover page and thirty interior ones
 * (`docs/providers/gelato-templates/README.md`).
 *
 * So the interior carries **two more pages than the book has**, and `pages` is
 * deliberately still `volume.pages.length`: that is the number quoted, charged
 * and declared, and the leaves are not pages of the book.
 *
 * **They go at the end**, which is a decision and not an obvious one. Putting
 * one at the front would move every page onto the other side of its leaf, and
 * a spread the planner paired would print across a turn. The end is the only
 * placement that leaves the book it laid out untouched.
 *
 * No draft order can catch a change here: prepress does not run on
 * `orderType: "draft"`, which is why this survived every order before the
 * first real one.
 */
const END_LEAVES = 2;

/**
 * Every page of the book, with the two leaves **before the last one** —
 * B1231.
 *
 * They used to go at the very end, and Gelato's preview showed what that
 * means: page 43 the colophon, then two sheets of white. A book that ends on
 * blank paper reads as though the printer ran out, and the colophon — the one
 * page that says who made this and when — is no longer the last thing anybody
 * sees.
 *
 * Moving them one page in fixes that and costs nothing, because **two is
 * even**: inserting an even number of pages anywhere leaves every page after
 * it on the same side of its leaf, so no spread the planner paired is broken.
 * One leaf would have turned the whole book over.
 *
 * The count is unchanged and still `pageCount + 2`, which is what Gelato
 * requires (B1173). Their "at least one page is empty" is a warning about
 * those two and stays — a blank leaf at the back of a book is ordinary, and
 * the alternative is failing their page count, which is not a warning.
 */
function drawInteriorPages(
  builder: PdfBuilder,
  volume: BookVolume,
  spec: BookSpec,
  options: RenderOptions,
  images: Map<string, JpegImage | null>,
): void {
  const pages = volume.pages;
  const last = pages.length - 1;
  for (let i = 0; i < last; i++) drawPage(builder, pages[i], spec, options, images);
  addEndLeaves(builder, spec);
  // A one-page volume has nothing to put the leaves in front of; it gets them
  // after, which is the old behaviour and the only sensible one.
  if (last >= 0) drawPage(builder, pages[last], spec, options, images);
}

function addEndLeaves(builder: PdfBuilder, spec: BookSpec): void {
  const media = pageMediaBoxMm(spec);
  for (let i = 0; i < END_LEAVES; i++) {
    // Same media and the same whole-page TrimBox as every other interior page
    // — a leaf of a different size is a leaf the binder has to guess about.
    /**
     * White, and left white — B1318.
     *
     * These two exist only because Gelato counts `pageCount + 2` interior
     * pages and refuses anything else. They were tinted for a while, to stop
     * prepress reporting *"at least one page is empty"* — the warning is
     * accurate and the tint silenced it, but the owner looked at the result
     * and said plainly: **"instead of a white page it is just a coloured one,
     * rather just have white."**
     *
     * They were right. A cream leaf two pages from the end is not an endpaper
     * in a perfect-bound book — it is a coloured page in the middle of the
     * paper stock, and it costs ink to print something nobody asked for. A
     * blank leaf at the back of a book is ordinary; the warning is the price
     * of a page count that is not ours to choose, and a warning is not a
     * refusal.
     */
    builder.addPage(mm(media.width), mm(media.height), {
      x: 0,
      y: 0,
      width: mm(media.width),
      height: mm(media.height),
    });
  }
}

/**
 * The cover, as one wide page: back cover, spine, front cover — and, for a
 * hardcover case, the wrap around the boards and a joint either side of the
 * spine that a softcover has neither of.
 *
 * Every provider below wants the cover as its own file, because it is printed
 * on different stock on a different machine. The whole shape comes from
 * `cover.geometry` (`paid/photobook/lib/photobook/coverGeometry.ts`, B885) rather than from
 * `spec.size` and a bare spine width — a softcover's `wrapMm` and `joint` are
 * 0 and absent, which is what makes the two cases one code path rather than
 * a branch.
 */
/** Where a rotated line's ink sits relative to its baseline, as a fraction of
 * the font size — see the spine title in `renderCover`. Measured, not derived. */
const SPINE_INK_CENTRE_EM = 0.3;

/**
 * How much of the spine the binding can wander by, each side — B1309.
 *
 * Perfect binding does not fold the cover to the millimetre: the block shifts
 * inside the wrap, and type set to the full width of the spine ends up on the
 * front. Everything outside this margin is what the title gets.
 */
const SPINE_TOLERANCE_MM = 0.8;

/**
 * The ink band of rotated type, as a fraction of its size — cap height plus
 * descender for the bold face, the same measurement `SPINE_INK_CENTRE_EM`
 * above is derived from.
 */
const SPINE_INK_BAND_EM = 0.924;

/** Below this a spine title is a smudge, and no title is the better answer. */
const SPINE_MIN_PT = 5;

/**
 * The size a spine title is set at, or `null` where there is no room — B1309.
 *
 * This used to be `if (spineW >= 6)` at the caption size, which meant a
 * softcover never carried one: 42 pages of 200 × 200 is a 3.81 mm spine, and
 * the owner found the covers bare on every soft book while the hardcovers were
 * lettered. Six millimetres was never the real threshold, only a safe one.
 *
 * The real question is whether the type fits between the binding's own
 * tolerances, so that is what is asked: take the spine, keep
 * {@link SPINE_TOLERANCE_MM} clear either side, and set the title to whatever
 * fits in what is left — never larger than the caption size it would have had.
 * Below {@link SPINE_MIN_PT} there is nothing worth printing.
 *
 * A 3.81 mm spine gets about 6.8 pt where the caption would have been 7. A
 * 28-page softcover is 2.41 mm and still gets nothing, which is right.
 */
function spineTextSize(spineWidthMm: number, captionPt: number): number | null {
  const usablePt = mm(spineWidthMm - SPINE_TOLERANCE_MM * 2);
  if (usablePt <= 0) return null;
  const fitted = Math.min(captionPt, usablePt / SPINE_INK_BAND_EM);
  return fitted >= SPINE_MIN_PT ? Math.round(fitted * 10) / 10 : null;
}

export function renderCover(
  volume: BookVolume,
  spec: BookSpec,
  options: RenderOptions,
): RenderedVolume {
  const { images, missing } = loadAll(volume, options);
  const builder = new PdfBuilder(options.document ?? {});
  drawCoverPage(builder, volume, spec, options, images);
  return { pdf: builder.build(), pages: 1, missing };
}

/**
 * The cover sheet, drawn into whichever document is being built — B1180.
 *
 * Split out of `renderCover` so `renderBook` can put it in front of the
 * interior in one file. Gelato's uploader wants exactly that: page 1 the
 * cover, then the pages. Its own template is the same shape, and its error
 * says so outright — *"Product requires that page 1 would be exactly
 * 409.81 x 206.0 mm"*.
 */
function drawCoverPage(
  builder: PdfBuilder,
  volume: BookVolume,
  spec: BookSpec,
  options: RenderOptions,
  images: Map<string, JpegImage | null>,
): void {
  const cover = volume.cover;
  const geometry = cover.geometry;
  /**
   * TrimBox spans the whole sheet — the same as MediaBox and BleedBox.
   *
   * That is not what print convention says, and it is what Gelato's own
   * downloadable product template does. Every page of
   * `product_template_photobooks-softcover_pf_210x280…pdf` carries
   * `TrimBox == BleedBox == MediaBox`; the cover page is 428.72 x 286 mm and
   * the thirty interior pages are 216 x 286, which are exactly the sizes this
   * writer emits. The only thing that ever differed between our file and
   * their reference was this box.
   *
   * It is not cosmetic. Gelato positions artwork from the TrimBox, so a box
   * inset by the bleed made it rescale the sheet: submitting one hardcover
   * twice, once unaltered and once with the key renamed away, moved its flat
   * preview from 86.3% of the canvas to 100%. Matching the template is the
   * one reading of "what does Gelato expect" that comes from Gelato.
   *
   * The trim is not lost — `mapClipMm`, the guides and the PDF/X report all
   * compute it from `spec` and `CoverGeometry`, which is where it was always
   * really kept.
   */
  const page = builder.addPage(mm(geometry.sheetWidthMm), mm(geometry.sheetHeightMm), {
    x: 0,
    y: 0,
    width: mm(geometry.sheetWidthMm),
    height: mm(geometry.sheetHeightMm),
  });
  const type = typeScale(spec);

  // Trim-relative coordinates from here on, with the origin at the back
  // panel's own corner — inset from the sheet edge by the wrap (0 for
  // softcover) and the bleed, exactly as `frameFor` insets by the bleed alone
  // for an interior page.
  const inset = geometry.wrapMm + geometry.bleedMm;
  const frame: Frame = { x: (v) => mm(inset + v), y: (v) => mm(inset + v), len: mm };

  const panelW = geometry.back.widthMm;
  const panelH = geometry.back.heightMm;
  const jointW = geometry.joint?.widthMm ?? 0;
  const spineW = geometry.spineWidthMm;
  const spineX0 = panelW + jointW;
  const spineX1 = spineX0 + spineW;
  const frontX = spineX1 + jointW;
  const rightEdge = frontX + panelW;

  PdfBuilder.drawRect(page, 0, 0, mm(geometry.sheetWidthMm), mm(geometry.sheetHeightMm), PAPER);

  if (cover.free) {
    drawFreeCover(page, cover.free, { inset, panelW, panelH, jointW, spineX0, spineW, frontX }, spec, images, type.caption);
    if (options.guides) {
      for (const x of [...new Set([0, panelW, spineX0, spineX1, frontX, rightEdge])]) {
        PdfBuilder.drawLine(page, frame.x(x), frame.y(-inset), frame.x(x), frame.y(panelH + inset), 0.3, GUIDE);
      }
    }
    return;
  }

  const photo = cover.frontPhoto ? images.get(cover.frontPhoto.file) : null;
  if (photo && cover.frontPhoto) {
    // Front panel, full bleed (and, for a hardcover, full wrap) on three
    // edges and up to the spine's joint on the fourth.
    const slot = { x: frontX, y: -inset, width: panelW + inset, height: panelH + inset * 2 };
    const draw = coverRect(photo, slot);
    PdfBuilder.drawImageClipped(page, photo, rect(frame, slot), rect(frame, draw));
    // A solid band for the title rather than type dropped straight onto a
    // photograph: transparency is the first thing a PDF/X preflight rejects,
    // and a knocked-out band is honest ink.
    // Up to the outer edge, not to the panel's own edge: a band that stops
    // there leaves a sliver of photograph above it that only appears once
    // the cover is cut (or, for a hardcover, wrapped), and only on some
    // copies.
    const band = {
      x: frontX,
      y: panelH - COVER_BAND_MM,
      width: panelW + inset,
      height: COVER_BAND_MM + inset,
    };
    const b = rect(frame, band);
    PdfBuilder.drawRect(page, b.x, b.y, b.width, b.height, PAPER);
  }

  /**
   * A cover has a gutter too, and it had been using the outer margin for it.
   *
   * The front panel's left edge *is* the hinge — the spine on a softcover, the
   * joint on a case — so type set `safeMm` from it sits as close to the fold as
   * an interior page would ever put a word, and closer than that once the book
   * is bound and the first few millimetres curve away. An interior recto has
   * had `gutterMm` on that edge since the beginning; the cover simply never
   * asked for it, and the title looked all but cut off by the spine.
   *
   * The back panel is the mirror: its hinge is on the *right*, so its text
   * keeps the outer margin on the left and loses the gutter's width from the
   * measure instead.
   */
  const frontTextX = frontX + spec.gutterMm;
  const frontMeasure = mm(panelW - spec.gutterMm - spec.safeMm);

  let y = panelH - 18;
  for (const line of wrap(cover.title, type.heading, frontMeasure, "bold")) {
    text(page, frame, line, frontTextX, y, type.heading, INK, "F2");
    y -= (type.heading * 1.2) / mm(1);
  }
  if (cover.subtitle) {
    for (const line of wrap(cover.subtitle, type.caption, frontMeasure).slice(0, 2)) {
      text(page, frame, line, frontTextX, y, type.caption, MUTED, "F3");
      y -= (type.caption * 1.4) / mm(1);
    }
  }
  text(page, frame, eyebrow(cover.dates), frontTextX, y - 2, type.caption, ACCENT);

  // Back panel. The rest of it — the route line or the photographs, the
  // title, the dates and the party — computed once in `backCoverShapes` and
  // drawn here and in the preview from that one list, so a mark that is wrong
  // is wrong in both places.
  const backDrawing = backCoverShapes(spec, cover);
  // The trip's own words print only on "route" and "quiet" — B2216. "photo"
  // and "mosaic" fill the panel with photographs instead, and there is no
  // clean paper left above them for a paragraph nobody asked to see there.
  if (cover.backStyle === "route" || cover.backStyle === "quiet") {
    let by = panelH - 24;
    for (const line of cover.backLines) {
      text(page, frame, line, spec.safeMm, by, type.body, INK);
      by -= (type.body * 1.5) / mm(1);
    }
  }
  if (cover.backStyle === "photo" && cover.backPhoto && backDrawing.photoSlot) {
    const photo = images.get(cover.backPhoto.file);
    if (photo) {
      const slot = backDrawing.photoSlot;
      const draw = coverRect(photo, slot);
      PdfBuilder.drawImageClipped(page, photo, rect(frame, slot), rect(frame, draw));
    }
  }
  if (cover.backStyle === "mosaic" && cover.backPhotos && backDrawing.mosaicSlots) {
    cover.backPhotos.forEach((backPhoto, i) => {
      const slot = backDrawing.mosaicSlots?.[i];
      const photo = slot ? images.get(backPhoto.file) : null;
      if (!slot || !photo) return;
      const draw = coverRect(photo, slot);
      PdfBuilder.drawImageClipped(page, photo, rect(frame, slot), rect(frame, draw));
    });
  }
  drawShapes(page, frame, backDrawing.shapes);
  // The party stands only on "route" — the other three styles have no room
  // for it, and `includeNames`/`includeFigureMarks` accordingly have nothing
  // to affect there.
  drawTravellers(
    page,
    (xMm, yMm) => [frame.x(xMm), frame.y(yMm)],
    backDrawing.figuresBox,
    cover.backStyle === "route" ? cover.figures : [],
  );

  // Spine, but only when there is enough of it to read. Below about 6 mm the
  // binding tolerance is wider than the type, and text creeps onto the covers.
  //
  // Centring rotated type on the spine is not "add half the size to the
  // baseline", which is what this did and which put a 6 mm hardcover title
  // 2.2 mm from one hinge and 0.6 mm from the other — crooked on the finished
  // book, and the sort of thing only a measurement finds.
  //
  // Rotated text grows away from its baseline on one side only, so the ink
  // band's centre sits a fraction of the size off it. For Helvetica that is
  // about 0.3 em — theory says (cap 0.717 - descender 0.207) / 2 = 0.255, and
  // the extra comes from the digits and the middot in a spine title. It is
  // measured rather than derived: at 226-232 mm the title now lands
  // 227.9-230.1, which is 1.9 mm clear of each hinge.
  const spineSize = spineTextSize(spineW, type.caption);
  if (spineSize !== null) {
    PdfBuilder.drawTextRotated(
      page,
      toWinAnsi(cover.spineText),
      frame.x(spineX0 + spineW / 2 + (spineSize / mm(1)) * SPINE_INK_CENTRE_EM),
      frame.y(panelH / 2 - measure(cover.spineText, spineSize) / mm(1) / 2),
      spineSize,
      90,
      INK,
      "F2",
    );
  }

  if (options.guides) {
    // Every panel boundary — back/joint, joint/spine, spine/joint,
    // joint/front — de-duplicated so a softcover (no joint, `jointW` 0) draws
    // the same four lines it always did.
    const xs = [...new Set([0, panelW, spineX0, spineX1, frontX, rightEdge])];
    for (const x of xs) {
      PdfBuilder.drawLine(page, frame.x(x), frame.y(-inset), frame.x(x), frame.y(panelH + inset), 0.3, GUIDE);
    }
    PdfBuilder.drawLine(page, frame.x(-inset), frame.y(0), frame.x(rightEdge + inset), frame.y(0), 0.3, GUIDE);
    PdfBuilder.drawLine(page, frame.x(-inset), frame.y(panelH), frame.x(rightEdge + inset), frame.y(panelH), 0.3, GUIDE);
  }

}

/**
 * The helper's own cover (free.ts): one ground over the sheet, the back and
 * front panels in their own designer millimetres (top-left of each panel's
 * trim), each clipped to its panel plus the outer wrap and bleed so nothing
 * runs onto the spine, and the spine's ground and words.
 */
function drawFreeCover(
  page: Page,
  free: FreeCover & { stops: FreeStop[] },
  g: { inset: number; panelW: number; panelH: number; jointW: number; spineX0: number; spineW: number; frontX: number },
  spec: BookSpec,
  images: Map<string, JpegImage | null>,
  captionPt: number,
): void {
  const sheetH = g.panelH + g.inset * 2;
  if (free.background) PdfBuilder.drawRect(page, 0, 0, mm(g.frontX + g.panelW + g.inset * 2), mm(sheetH), rgb(free.background, PAPER));
  const panel = (left: number, elements: FreeCover["front"], clip: { x: number; y: number; w: number; h: number }) =>
    drawFreeElements(
      {
        page,
        px: (x) => mm(g.inset + left + x),
        py: (y) => mm(g.inset + g.panelH - y),
        clip,
        images,
        stops: free.stops,
      },
      elements,
    );
  // Back: from the outer edge (wrap + bleed) to the joint; front: from its joint to the outer edge.
  panel(0, free.back, { x: -g.inset, y: -g.inset, w: g.panelW + g.inset, h: sheetH });
  panel(g.frontX, free.front, { x: 0, y: -g.inset, w: g.panelW + g.inset, h: sheetH });
  const spine = free.spine;
  if (spine?.background) {
    PdfBuilder.drawRect(page, mm(g.inset + g.spineX0 - g.jointW), 0, mm(g.spineW + g.jointW * 2), mm(sheetH), rgb(spine.background, PAPER));
  }
  // The spine's own elements, in spine mm (x across, y down its length), clipped to the spine.
  if (spine?.elements?.length) panel(g.spineX0, spine.elements, { x: 0, y: -g.inset, w: g.spineW, h: sheetH });
  if (spine?.text) {
    const size = Math.min(spine.size ?? captionPt, spineTextSize(g.spineW, spine.size ?? captionPt) ?? 0);
    if (size > 0) {
      PdfBuilder.drawTextRotated(
        page,
        toWinAnsi(spine.text),
        mm(g.inset + g.spineX0 + g.spineW / 2 + (size / mm(1)) * SPINE_INK_CENTRE_EM),
        mm(g.inset + g.panelH / 2 - measure(spine.text, size) / mm(1) / 2),
        size,
        90,
        rgb(spine.color, INK),
        "F2",
      );
    }
  }
}
