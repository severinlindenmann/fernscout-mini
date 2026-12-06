/**
 * A web preview built from the same page plan as the PDF.
 *
 * Not a second layout engine — that would be two things to keep in step and one
 * of them would drift. Every rectangle on this page is the same `RectMm` the
 * renderer draws, expressed as a percentage of the page instead of in points,
 * so if a photograph is in the wrong place here it is in the wrong place on
 * paper too. Which is the point: it is much cheaper to notice on screen.
 *
 * The output is one self-contained HTML file next to the PDFs, with the photos
 * referenced by relative path so it can be opened straight from the folder.
 *
 * `BookPhoto.file` is a handle rather than a path — the source writes it
 * relative to the content root so the plan stays machine-independent (B25) —
 * so the caller passes in whatever turns one back into a real file.
 */

import path from "node:path";
import { freeHtml } from "./free.ts";
import { BOOK_SIZES, contentBoxMm, mm, type BookSpec, type PageSide, type RectMm } from "./spec.ts";
import { measure } from "./text.ts";
import {
  colophonEyebrow,
  followersLayout,
  mapClipMm,
  mapProjector,
  routeLabelPlacements,
  textFormScale,
  titleIntroRoomShare,
  fullbleedTitleLayout,
  TITLE_UNDER_GAP_MM,
  titleMapBandTopMm,
  typeScale,
  type BookPage,
  type BookPhoto,
  type BookVolume,
  type MappedPoint,
  type PhotoPlacement,
  type Photobook,
  type RouteView,
} from "./plan.ts";
import { COVER_BAND_MM } from "./coverGeometry.ts";
import { landPaths } from "./worldland.ts";
import { graticuleStep } from "./graticule.ts";
import { cssTone, type ChartShape } from "./charts.ts";
import { backCoverShapes, chapterDividerShapes, routePageShapes, type RouteMapShapes } from "./routeMap.ts";
import { vehicleSvg } from "./vehicles.ts";
import { travellersSvg } from "./travellers.ts";

function escape(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/**
 * Where the browser fetches one photograph from.
 *
 * Two page kinds draw images now — `photos` and a `day` sharing its page with
 * one — and they must resolve a file identically or the preview stops being
 * evidence about the printed page.
 */
function imageSrc(
  photo: BookPhoto,
  outDir: string,
  resolveFile: (file: string) => string,
  srcFor?: SrcFor,
): string {
  if (srcFor) return srcFor(photo);
  return path.relative(outDir, resolveFile(photo.file)).split(path.sep).join("/");
}

/** trim-relative mm → percentages of the bleed box, with y flipped for CSS. */
function style(spec: BookSpec, r: RectMm): string {
  const w = spec.size.trimWidthMm + spec.bleedMm * 2;
  const h = spec.size.trimHeightMm + spec.bleedMm * 2;
  const pct = (fraction: number) => `${(fraction * 100).toFixed(3)}%`;
  return [
    `left:${pct((r.x + spec.bleedMm) / w)}`,
    `bottom:${pct((r.y + spec.bleedMm) / h)}`,
    `width:${pct(r.width / w)}`,
    `height:${pct(r.height / h)}`,
  ].join(";");
}

/**
 * A page's charts, from the same geometry the PDF draws — B565.
 *
 * Not a second layout: `paid/photobook/lib/photobook/charts.ts` produced this list of marks
 * in millimetres and `render.ts` walks the identical one. The single
 * conversion here is the one `routeSvg` also makes — trim-relative
 * millimetres with y upwards become the media box with y downwards — so a bar
 * in the wrong place on this page is in the wrong place on paper too. Which is
 * the point: it is much cheaper to notice on screen.
 *
 * Exported for `paid/photobook/components/branding/PhotobookBench.tsx` (B1979), which draws
 * the same shape lists on the workbench: a second walker there would be a
 * second drawing of the book, which is the one thing this file exists to
 * prevent.
 *
 * The browser will not set Helvetica to the same pixel and does not need to:
 * every x this file is given was already resolved to a left edge by
 * `charts.ts`, using the renderer's own width function, so both agree about
 * *placement*, which is the part that has to match.
 */
export function svgMarks(
  spec: BookSpec,
  shapes: readonly ChartShape[],
  /**
   * The box the marks are written into, when it is not a page's bleed box —
   * the cover's back panel, whose own corner is the origin `backCoverShapes`
   * measures from and whose height is not the trim height on a hardcover
   * (B1979). `dx` is how far the origin sits inside the box's left edge and
   * `topY` is the y the box's top edge stands at, both in millimetres.
   */
  view: { dx: number; topY: number } = {
    dx: spec.bleedMm,
    topY: spec.size.trimHeightMm + spec.bleedMm,
  },
  /** `kind: "image"` shapes' own `id` → an `<image>` href — B2217. Undefined
   * or missing means "draw nothing for this shape", the same fail-soft case
   * as the fetch it came from never having succeeded. */
  images?: ReadonlyMap<string, string>,
): string {
  const X = (v: number) => (v + view.dx).toFixed(2);
  const Y = (v: number) => (view.topY - v).toFixed(2);
  const to = (x: number, y: number): [number, number] => [x + view.dx, view.topY - y];
  const mmPerPt = 1 / mm(1);
  const parts: string[] = [];

  for (const shape of shapes) {
    if (shape.kind === "image") {
      const href = images?.get(shape.id);
      if (!href) continue;
      parts.push(
        `<image x="${X(shape.x)}" y="${Y(shape.y + shape.height)}" ` +
          `width="${shape.width.toFixed(2)}" height="${shape.height.toFixed(2)}" ` +
          // Both attributes: SVG2's bare `href` is what a browser reads, but
          // any SVG-to-raster tool built on the older SVG 1.1 spec (librsvg,
          // used to render this same markup into the evidence PNGs below)
          // only recognises `xlink:href`.
          `href="${href}" xlink:href="${href}" preserveAspectRatio="none"/>`,
      );
      continue;
    }
    if (shape.kind === "vehicle") {
      // The vehicle carries its own palette, so it is placed rather than
      // toned — B737. `vehicleSvg` puts the group where the shape says, in
      // the same millimetres every other shape here is written in.
      parts.push(vehicleSvg(shape.mode, X(shape.x), Y(shape.y), shape.widthMm));
      continue;
    }
    if (shape.kind === "path") {
      // A baked outline the shared geometry already projected into
      // millimetres — B1896. `svgPath` is the same token walk `toPdfPath`
      // makes on the PDF side, so both draw the identical coastline.
      parts.push(
        `<path d="${svgPath(shape.d, to)}" fill="${shape.fill ? cssTone(shape.fill) : "none"}"` +
          (shape.stroke
            ? ` stroke="${cssTone(shape.stroke)}" stroke-width="${((shape.lineWidth ?? 0.5) * mmPerPt).toFixed(3)}"`
            : "") +
          `/>`,
      );
      continue;
    }
    const colour = cssTone(shape.tone);
    switch (shape.kind) {
      case "rect":
        if (shape.width <= 0 || shape.height <= 0) break;
        parts.push(
          `<rect x="${X(shape.x)}" y="${Y(shape.y + shape.height)}" ` +
            `width="${shape.width.toFixed(2)}" height="${shape.height.toFixed(2)}" fill="${colour}"/>`,
        );
        break;
      case "line":
        parts.push(
          `<line x1="${X(shape.x1)}" y1="${Y(shape.y1)}" x2="${X(shape.x2)}" y2="${Y(shape.y2)}" ` +
            `stroke="${colour}" stroke-width="${shape.widthMm}"` +
            (shape.dashMm ? ` stroke-dasharray="${shape.dashMm} ${shape.dashMm}"` : "") +
            `/>`,
        );
        break;
      case "polyline":
        parts.push(
          `<polyline points="${shape.points.map((p) => `${X(p.x)},${Y(p.y)}`).join(" ")}" ` +
            `fill="none" stroke="${colour}" stroke-width="${shape.widthMm}" ` +
            `stroke-linecap="round" stroke-linejoin="round"` +
            (shape.dashMm ? ` stroke-dasharray="${shape.dashMm} ${shape.dashMm}"` : "") +
            `/>`,
        );
        break;
      case "area":
        if (shape.points.length < 2) break;
        parts.push(
          `<polygon points="${[
            `${X(shape.points[0].x)},${Y(shape.baselineY)}`,
            ...shape.points.map((p) => `${X(p.x)},${Y(p.y)}`),
            `${X(shape.points[shape.points.length - 1].x)},${Y(shape.baselineY)}`,
          ].join(" ")}" fill="${colour}"/>`,
        );
        break;
      case "dot":
        parts.push(
          `<circle cx="${X(shape.x)}" cy="${Y(shape.y)}" r="${shape.radiusMm}" fill="${colour}"/>`,
        );
        break;
      case "text":
        parts.push(
          // `xml:space` because the book's small caps are letter-spaced by
          // inserting real spaces (`eyebrowText`), and SVG collapses runs of
          // whitespace by default — which turned "WHAT IT COST" into
          // "WHATITCOST" in the preview and nowhere else.
          `<text xml:space="preserve" x="${X(shape.x)}" y="${Y(shape.y)}" fill="${colour}" ` +
            `font-size="${(shape.sizePt * mmPerPt).toFixed(2)}"` +
            (shape.weight === "bold" ? ` font-weight="700"` : "") +
            (shape.weight === "italic" ? ` font-style="italic"` : "") +
            `>${escape(shape.text)}</text>`,
        );
        break;
    }
  }
  return parts.join("");
}

/** The whole page as one SVG, in the millimetre box the PDF's media box is. */
function svgBox(spec: BookSpec, klass: string, body: string): string {
  const width = spec.size.trimWidthMm + spec.bleedMm * 2;
  const height = spec.size.trimHeightMm + spec.bleedMm * 2;
  return `<svg class="${klass}" viewBox="0 0 ${width} ${height}" preserveAspectRatio="none">${body}</svg>`;
}

function chartSvg(spec: BookSpec, shapes: readonly ChartShape[]): string {
  return svgBox(spec, "chart", svgMarks(spec, shapes));
}

/**
 * A route map drawn from the shapes the PDF is drawn from — B1896.
 *
 * `routePageShapes` (`paid/photobook/lib/photobook/routeMap.ts`) did every piece of the
 * arithmetic, in millimetres; this walks its list and nothing else, the same
 * way `chartSvg` walks a chart's. The clip is the printed page's own — the
 * land runs off the edge of the paper and is meant to.
 */
export function mapShapesSvg(
  spec: BookSpec,
  shapes: RouteMapShapes,
  id: string,
  /** See `svgMarks` — B2217. Forwarded to both halves of the map. */
  images?: ReadonlyMap<string, string>,
): string {
  const height = spec.size.trimHeightMm + spec.bleedMm * 2;
  const clip = shapes.clip;
  return svgBox(
    spec,
    "map",
    `<clipPath id="${id}"><rect x="${(clip.x + spec.bleedMm).toFixed(2)}" ` +
      `y="${(height - spec.bleedMm - clip.y - clip.height).toFixed(2)}" ` +
      `width="${clip.width.toFixed(2)}" height="${clip.height.toFixed(2)}"/></clipPath>` +
      `<g clip-path="url(#${id})">${svgMarks(spec, shapes.inside, undefined, images)}</g>` +
      svgMarks(spec, shapes.outside, undefined, images),
  );
}

/**
 * The route map, from the same projection the PDF uses.
 *
 * `mapProjector` returns trim-relative millimetres with y upwards; SVG wants
 * the media box with y downwards, which is the one conversion here. Everything
 * else — the scale, the window, which half of the world this page shows — is
 * shared, so the preview cannot drift away from the printed page.
 */
function routeSvg(
  spec: BookSpec,
  view: RouteView,
  points: MappedPoint[],
  half: "left" | "right" | "full",
  side: PageSide,
): string {
  const map = mapProjector(view, spec, half);
  const width = spec.size.trimWidthMm + spec.bleedMm * 2;
  const height = spec.size.trimHeightMm + spec.bleedMm * 2;
  const to = (mx: number, my: number): [number, number] => {
    const [x, y] = map.project(mx, my);
    return [x + spec.bleedMm, spec.size.trimHeightMm + spec.bleedMm - y];
  };

  const pad = 5;
  const land = landPaths()
    .filter(
      (l) =>
        l.maxX >= map.window.x - pad &&
        l.minX <= map.window.x + map.window.width + pad &&
        l.maxY >= map.window.y - pad &&
        l.minY <= map.window.y + map.window.height + pad,
    )
    .map((l) => svgPath(l.d, to))
    .join(" ");

  // The same graticule the renderer draws, and for the same reason: a spread
  // framed on one country is otherwise a grey rectangle. Without it here the
  // preview would show a page the printer will not produce.
  const step = graticuleStep(map.window.width);
  const firstLine = (v: number) => Math.ceil(v / step) * step;
  const lines: string[] = [];
  for (let gx = firstLine(map.window.x); gx < map.window.x + map.window.width; gx += step) {
    const [x0, y0] = to(gx, map.window.y);
    const [x1, y1] = to(gx, map.window.y + map.window.height);
    lines.push(`M${x0.toFixed(2)},${y0.toFixed(2)}L${x1.toFixed(2)},${y1.toFixed(2)}`);
  }
  for (let gy = firstLine(map.window.y); gy < map.window.y + map.window.height; gy += step) {
    const [x0, y0] = to(map.window.x, gy);
    const [x1, y1] = to(map.window.x + map.window.width, gy);
    lines.push(`M${x0.toFixed(2)},${y0.toFixed(2)}L${x1.toFixed(2)},${y1.toFixed(2)}`);
  }
  const graticule = lines.join(" ");

  const route = points
    .map((p, i) => {
      const [x, y] = to(p.x, p.y);
      return `${i === 0 ? "M" : "L"}${x.toFixed(2)},${y.toFixed(2)}`;
    })
    .join("");

  const projected = points.map((p) => {
    const [x, y] = to(p.x, p.y);
    return { location: p.location, x, y };
  });

  const dots = projected
    .map((p) => `<circle cx="${p.x.toFixed(2)}" cy="${p.y.toFixed(2)}" r="1.1" class="stop"/>`)
    .join("");

  /**
   * The stops, named — by the same rule the renderer uses.
   *
   * The printed map has always labelled its stops and this one never did, so
   * reading a spread to check the map, the first question was "which stop is
   * that?" and the preview could not say. B519.
   *
   * `routeLabelPlacements` (plan.ts) is the rule itself, shared rather than
   * copied since B552 so the two cannot drift the way B519 found them.
   * `measure()` is the renderer's own width function and is pure, so both
   * agree about *which* side a name goes — which is the part that has to
   * match. The browser will not set Helvetica to the same pixel, and it does
   * not need to: this page is evidence about placement, not a proof of
   * kerning.
   */
  const type = typeScale(spec);
  const box = contentBoxMm(spec, side);
  const leftEdge = box.x + spec.bleedMm;
  const rightEdge = box.x + box.width + spec.bleedMm;
  // See render.ts's `drawRoutePage`: a stop belongs to this page by its own
  // trim, gutter included, so one in the gutter band still belongs to
  // exactly one page rather than to neither (B1000).
  const ownerEdges = { left: spec.bleedMm, right: spec.size.trimWidthMm + spec.bleedMm };
  const captionMm = type.caption / mm(1);
  const labels = routeLabelPlacements(
    projected,
    leftEdge,
    rightEdge,
    2.2,
    9,
    (location) => measure(location, type.caption, "bold") / mm(1),
    ownerEdges,
  )
    .map(
      (p) =>
        `<text x="${p.anchorX.toFixed(2)}" y="${(p.y + captionMm * 0.35).toFixed(2)}" ` +
        `class="stopname" style="font-size:${captionMm.toFixed(2)}px">${escape(p.location)}</text>`,
    )
    .join("");

  const clip = mapClipMm(spec, half);
  return (
    `<svg class="map" viewBox="0 0 ${width} ${height}" preserveAspectRatio="none">` +
    `<clipPath id="c-${half}-${points.length}"><rect x="${clip.x + spec.bleedMm}" y="0" ` +
    `width="${clip.width}" height="${height}"/></clipPath>` +
    `<g clip-path="url(#c-${half}-${points.length})">` +
    `<path class="land" d="${land}"/>` +
    `<path class="graticule" d="${graticule}"/>` +
    (points.length >= 2 ? `<path class="route" d="${route}"/>` : "") +
    dots +
    labels +
    `</g></svg>`
  );
}

/** SVG path data, re-projected. The baked outline is already SVG, so this is a
 * coordinate swap rather than a conversion. */
function svgPath(d: string, to: (x: number, y: number) => [number, number]): string {
  const out: string[] = [];
  let op = "L";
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
  }
  return out.join("");
}

function textBlock(
  spec: BookSpec,
  page: BookPage,
  html: string,
  klass = "copy",
  topMm?: number,
  rect?: RectMm,
): string {
  const c = rect ?? contentBoxMm(spec, page.side);
  // Where the block's top sits, as the PDF measured it — B2036. A spacer in
  // the flex column rather than padding, because a percentage padding
  // resolves against the width. Without it the browser started every text
  // page at the head while the press hung it at a fraction of the page,
  // which is the drift the preview exists to rule out.
  const spacer =
    topMm === undefined
      ? ""
      : `<div style="height:${(((c.y + c.height - topMm) / c.height) * 100).toFixed(2)}%"></div>`;
  return `<div class="${klass}" style="${style(spec, c)}">${spacer}${html}</div>`;
}

/** Where the browser should fetch each photograph from. */
export type SrcFor = (photo: BookPhoto) => string;

/**
 * What the line under a page says — B562.
 *
 * A callback for the same reason `SrcFor` is one: this file is the single
 * layout, and the words belong to whoever is showing it. The composer hands
 * in the reader's own language ("Day 1 · Denver, and a truck", "The route
 * map"); the CLI hands in nothing and keeps the page kind, because that
 * reader is a technician looking at a folder of print files.
 */
export type CaptionFor = (page: BookPage) => string;

/**
 * What to call the two halves of the cover sheet — B1524.
 *
 * A callback's worth of the same reasoning as `CaptionFor`, as a pair of
 * strings because there are exactly two of them and they are not derived from
 * anything. English is the fallback, which is what the CLI's own copy gets:
 * that reader is standing in a folder of print files, not reading a book.
 */
export type CoverLabels = { front: string; back: string };

/**
 * Groups a volume's pages into spreads: page one alone (it is a recto, and
 * there is no page zero to face it), then the rest in facing pairs — 2-3,
 * 4-5, and so on, exactly as `sideOf()` already has them.
 *
 * A remainder falls out of the arithmetic rather than being special-cased: if
 * the pairs run out with one page left over, that last group is a single
 * page rather than a dropped one. Generic over the element type so a unit
 * test can hand it plain numbers instead of a real `BookPage`.
 */
export function spreadsOf<T>(pages: T[]): T[][] {
  if (pages.length === 0) return [];
  const groups: T[][] = [[pages[0]]];
  for (let i = 1; i < pages.length; i += 2) {
    groups.push(pages.slice(i, i + 2));
  }
  return groups;
}

function pageHtml(
  spec: BookSpec,
  page: BookPage,
  outDir: string,
  resolveFile: (file: string) => string,
  srcFor: SrcFor | undefined,
  captionFor: CaptionFor | undefined,
  photoName: (index: number, total: number) => string,
  /** See `renderPreview`'s own `opts.reliefFor` — B2217. */
  reliefFor?: (pageNumber: number) => string | undefined,
): string {
  const type = typeScale(spec);
  const scale = 100 / (spec.size.trimHeightMm + spec.bleedMm * 2);
  const pt = (size: number) => `font-size:${(size * scale * 0.352778).toFixed(3)}cqh`;
  const parts: string[] = [];

  switch (page.kind) {
    case "title": {
      // Whichever title page the book is set to — B1896. Every style used to
      // preview as `"journal"`, so the chooser B1815 added changed the PDF
      // and nothing the owner could see.
      const c = contentBoxMm(spec, page.side);
      if (page.style === "map" && page.route) {
        // The book's own `mapStyle`, sparse labels and the uncovered band
        // above the quiet strip — B2049, mirroring `render.ts`'s
        // `drawTitlePage` exactly, so the preview is the page the printer
        // makes rather than a standing "closeup" mockup of it.
        const bandTopMm = titleMapBandTopMm(c.height, page.style, Boolean(page.intro && page.intro.length > 0));
        const shapes = routePageShapes(
          spec,
          page.route.points,
          "full",
          page.side,
          "",
          page.mapStyle,
          true,
          page.mapPlaces,
          page.mapTerrain,
          { topMm: bandTopMm },
        );
        if (shapes) parts.push(mapShapesSvg(spec, shapes, `map-${page.number}`));
        // "auto"'s own fallback, exactly as the "route" page below falls
        // back to it — B2049's "resolves as the route page resolves them".
        else parts.push(routeSvg(spec, page.route.view, page.route.points, "full", page.side));
      }
      if (page.style === "tone") parts.push(groundHtml(cssTone("faint")));
      if (page.photo) parts.push(photoHtml(spec, page.photo, outDir, resolveFile, srcFor));
      if (page.photos) {
        for (const photo of page.photos) parts.push(photoHtml(spec, photo, outDir, resolveFile, srcFor));
      }
      if (page.style === "places" && page.places && page.places.length > 0) {
        parts.push(
          `<div class="copy" style="${style(spec, c)}">` +
            page.places
              .slice(0, MAX_TITLE_PLACES)
              .map((place) => `<p style="${pt(type.subheading)}">${escape(place)}</p>`)
              .join("") +
            `</div>`,
        );
      }
      // The quiet paper band `drawTitlePage` puts under type that would
      // otherwise sit on a photograph or a map — in ink for "fullbleed",
      // which reverses its type onto it.
      // Grown by the share the title block rises when it carries the
      // introduction — B2028, the same number `render.ts` adds, so the band
      // still reaches above the type in both.
      const introLift = page.intro && page.intro.length > 0 ? titleIntroRoomShare(page.style) : 0;
      // "fullbleed"'s band is sized from the block it actually carries —
      // B2045, the same `fullbleedTitleLayout` `render.ts` reads, so the two
      // renderers cannot size or place it differently. Every other style
      // keeps its own untouched arithmetic.
      const fullbleedLayout = page.style === "fullbleed" ? fullbleedTitleLayout(page, type, c) : undefined;
      if (fullbleedLayout) parts.push(quietStripHtml(spec, c, fullbleedLayout.bandShare, cssTone("ink")));
      else if (page.style === "magazine" || page.style === "map") {
        parts.push(quietStripHtml(spec, c, 0.46 + introLift, cssTone("faint")));
      }
      // The party is left off wherever it would stand on a photograph — see
      // `drawTitleTextBlock`'s own note about why that is a simplification
      // rather than a solved layout.
      const bare = page.style !== "journal" && page.style !== "tone" && page.style !== "window" && page.style !== "places";
      // The extra gap under the title, and the block's own centred position
      // in the band, are "fullbleed"-only (B2045's owner addition) — every
      // other style's `<hr>` and stack keep their existing margins so their
      // raster does not move.
      const underGapCqh = fullbleedLayout ? (TITLE_UNDER_GAP_MM * scale).toFixed(3) : null;
      // Only the title's own size caps for the one title long enough to
      // still overflow the band at `FULLBLEED_BAND_MAX_SHARE` — the same
      // `displayScale` `render.ts` multiplies its point size by.
      const titlePt = fullbleedLayout ? pt(type.display * fullbleedLayout.displayScale) : pt(type.display);
      parts.push(
        textBlock(
          spec,
          page,
          // The party stands *in* the title's own stack rather than at a
          // percentage of the page — B756. Absolutely positioned, it was two
          // numbers that had to agree by coincidence, and a party of five
          // came down through a title long enough to wrap. In the flow it
          // cannot overlap: the browser is doing the arithmetic the PDF does
          // by hand in `render.ts`.
          `<div class="stack"${fullbleedLayout ? ' style="margin:0"' : ""}>${bare ? "" : travellersSvg(20, page.figures)}` +
            `<h1 style="${titlePt}">${escape(page.title)}</h1>` +
            (page.tagline ? `<p class="muted" style="${pt(type.subheading)}">${escape(page.tagline)}</p>` : "") +
            `<hr${underGapCqh ? ` style="margin-top:calc(.6em + ${underGapCqh}cqh)"` : ""}><p style="${pt(type.caption)}">${escape(page.dates)}</p>` +
            `<p class="muted" style="${pt(type.caption)}">${escape(page.travellers)}</p>` +
            (page.volume ? `<p class="muted" style="${pt(type.caption)}">${escape(page.volume)}</p>` : "") +
            // The short introduction the title page carries — B2028. In the
            // stack rather than positioned, for the reason the party above it
            // is: the browser does the arithmetic `render.ts` does by hand.
            (page.intro && page.intro.length > 0
              ? `<div style="margin-top:0.8em">` +
                page.intro.map((l) => `<p style="${pt(type.body)}">${escape(l) || "&nbsp;"}</p>`).join("") +
                `</div>`
              : "") +
            `</div>`,
          page.style === "fullbleed" ? "copy reversed" : "copy",
          fullbleedLayout?.topOfBlockMm,
        ),
      );
      break;
    }

    // Two pages of the same shape — a heading and some lines — but only one
    // of them signs the book off, so they no longer share a body.
    case "colophon": {
      const type = typeScale(spec);
      const eyebrow = colophonEyebrow(
        contentBoxMm(spec, page.side),
        page.lines,
        type,
        page.figures.length > 0,
        page.mapCredit,
      );
      const figuresMm = page.figures.length > 0 ? spec.size.trimHeightMm * 0.12 + 4 : 0;
      parts.push(
        textBlock(
          spec,
          page,
          // In the flow, above the heading — B764. Absolutely positioned at
          // 52% of the page they landed in the middle of a text block that
          // starts at the *top* of the content box, so the last page had the
          // party standing on its own colophon. Same fault as the title
          // page's, same fix, and invisible until B740 made the figures show
          // in the preview at all.
          `${travellersSvg(12, page.figures)}` +
            `<h2 style="${pt(type.caption)}">${escape(page.heading)}</h2>` +
            page.lines.map((l) => `<p style="${pt(type.body)}">${escape(l) || "&nbsp;"}</p>`).join("") +
            // The one map-credit paragraph, small type, never truncated —
            // B2260. The browser wraps it on its own; no `wrap()` call
            // needed the way the PDF renderer needs one.
            (page.mapCredit
              ? `<p class="muted" style="${pt(type.caption)}">${escape(page.mapCredit)}</p>`
              : ""),
          "copy",
          eyebrow + (type.caption * 0.72) / mm(1) + figuresMm,
        ),
      );
      break;
    }

    case "intro":
      parts.push(
        textBlock(
          spec,
          page,
          `<h2 style="${pt(type.caption)}">${escape(page.heading)}</h2>` +
            page.lines.map((l) => `<p style="${pt(type.body)}">${escape(l) || "&nbsp;"}</p>`).join(""),
        ),
      );
      break;

    case "route": {
      // Whatever map the book is actually set to — B1896. This used to call
      // `routeSvg` unconditionally, so every one of the four close-up styles
      // previewed as `"auto"`, the map B1813 exists to replace, over a button
      // that charges money.
      //
      // B2217. The relief raster the caller already fetched (or didn't) for
      // this page number, forwarded as a lookup key — see `ChartShape`'s
      // `"image"` kind. The dedicated route page only: `case "chapter"` below
      // and the title page's own `"map"` style neither ask for one nor get
      // one passed.
      const reliefHref = reliefFor?.(page.number);
      const shapes = routePageShapes(
        spec,
        page.points,
        page.half,
        page.side,
        page.caption,
        page.mapStyle,
        false,
        page.mapPlaces,
        page.mapTerrain,
        undefined,
        reliefHref ? "relief" : undefined,
      );
      if (shapes) {
        parts.push(
          mapShapesSvg(
            spec,
            shapes,
            `map-${page.number}`,
            reliefHref ? new Map([["relief", reliefHref]]) : undefined,
          ),
        );
        break;
      }
      parts.push(routeSvg(spec, page.view, page.points, page.half, page.side));
      if (page.half === "right" || page.half === "full") {
        parts.push(`<div class="mapcap">${escape(page.caption)}</div>`);
      }
      break;
    }

    case "chapter": {
      // Whichever divider the book is set to — B1896; this drew the "stats"
      // one for all four.
      const c = contentBoxMm(spec, page.side);
      if (page.style === "fullbleed" && page.photo) {
        parts.push(photoHtml(spec, page.photo, outDir, resolveFile, srcFor));
        // 0.64, not the title page's 0.46: the divider's own name sits at the
        // page's half rather than at its lower third, so the band has to
        // reach further up to get under it.
        parts.push(quietStripHtml(spec, c, 0.64, cssTone("faint")));
      } else if (page.style === "map" && page.route) {
        const shapes = routePageShapes(spec, page.route.points, "full", page.side, "", "closeup");
        if (shapes) parts.push(mapShapesSvg(spec, shapes, `map-${page.number}`));
        parts.push(quietStripHtml(spec, c, 0.64, cssTone("faint")));
      } else if (page.style === "stats" && page.route) {
        // The same country outline and route inset the PDF draws — B1979.
        parts.push(chartSvg(spec, chapterDividerShapes(spec, page.side, page.countryCode, page.route.points)));
      }
      // The party, arriving in this country — B727, and missing here until
      // B740. `render.ts` draws them at 6% of the content box from the foot;
      // this is the same place, spelled as CSS. A page kind drawn in one
      // renderer and not the other is the exact drift `charts.ts` opens by
      // warning about, and the owner's report was "I turned the figures on and
      // I do not see any" — they were in the PDF and nowhere they could look.
      // "typeonly" stops at the rule, figures included.
      if (page.style !== "typeonly") {
        parts.push(
          `<div style="position:absolute;left:${((spec.safeMm / (spec.size.trimWidthMm + spec.bleedMm * 2)) * 100).toFixed(3)}%;` +
            `bottom:8%">${travellersSvg(14, page.figures)}</div>`,
        );
      }
      parts.push(
        textBlock(
          spec,
          page,
          `<div class="stack"><p class="muted" style="${pt(type.caption)}">${escape(page.label)}</p>` +
            `<h1 style="${pt(type.display)}">${escape(page.country)}</h1><hr>` +
            (page.style === "typeonly"
              ? ""
              : `<p style="${pt(type.subheading)}">${escape(page.dates)}</p>` +
                (page.style === "stats"
                  ? `<p class="muted" style="${pt(type.caption)}">${escape(page.stats)}</p>`
                  : "")) +
            `</div>`,
        ),
      );
      break;
    }

    case "day": {
      // `"bigshort"` sets the day's body and captions larger — B1912. The
      // same `textFormScale` the PDF draws with and the planner measured
      // with, for the same reason B1896 taught the title styles to preview as
      // themselves: a chooser whose value changes the printed book and
      // nothing on the screen is a chooser nobody can judge.
      const formScale = textFormScale(page.textForm);
      const body = (size: number) => pt(size * formScale);
      if (page.photo) {
        const src = imageSrc(page.photo.photo, outDir, resolveFile, srcFor);
        const alt = page.photo.caption || photoName(1, page.secondPhoto ? 2 : 1);
        parts.push(
          `<div class="slot" style="${style(spec, page.photo.clip)}">` +
            `<img src="${escape(src)}" alt="${escape(alt)}" style="${imgStyle(page.photo.clip, page.photo.draw)}">` +
            `</div>`,
        );
      }
      // A short day's second photograph, beside the first at the foot — B2033.
      if (page.secondPhoto) {
        const src = imageSrc(page.secondPhoto.photo, outDir, resolveFile, srcFor);
        const alt = page.secondPhoto.caption || photoName(2, 2);
        parts.push(
          `<div class="slot" style="${style(spec, page.secondPhoto.clip)}">` +
            `<img src="${escape(src)}" alt="${escape(alt)}" style="${imgStyle(page.secondPhoto.clip, page.secondPhoto.draw)}">` +
            `</div>`,
        );
      }
      // The planner already wrapped `page.lines` to the column width it
      // measured with `text.ts`'s own metric table, and already stopped
      // handing out lines once they reached the photo (`fitDayText`'s
      // `maxLines`) — see `dayHeadingHeightMm` and the PHOTO_SHARE note in
      // `plan.ts`. Letting the browser's own font re-wrap one of those lines
      // produced the mid-sentence orphans B2722 reported; `nowrap` keeps each
      // line exactly what was planned, the same thing `render.ts`'s `block()`
      // draws. A `<div>` rather than `<p>` for each line, with no margin and
      // the planner's own `type.leading`, because `.copy p`'s `.3em` margin
      // and the flex column's `gap` are both extra height `fitDayText` never
      // budgeted for — stacked over a dozen lines, that is what ran the text
      // under the photo. `overflow:visible`, not hidden: a screen font can run
      // a few per cent wider than the metric table the planner measured with
      // (WebKit in the iPhone app did), and a line that runs into the page
      // margin by that much is a truer picture than one with its last word
      // cut off. The PDF draws with the measured font and never overruns.
      const lineHeight = `line-height:${type.leading}`;
      const linesHtml =
        page.lines.length > 0
          ? `<div class="lines">${page.lines
              .map(
                (l) =>
                  `<div style="${body(type.body)};${lineHeight};margin:0;white-space:nowrap;overflow:visible">` +
                  `${escape(l) || "&nbsp;"}</div>`,
              )
              .join("")}</div>`
          : "";
      // The column stops above the photo the way `render.ts` does — its own
      // `maxLines` budget assumes the same boundary — rather than spanning
      // the whole page box and relying on `overflow:visible` to not matter.
      const c = contentBoxMm(spec, page.side);
      const photoTopMm = Math.max(
        page.photo ? page.photo.clip.y + page.photo.clip.height : -Infinity,
        page.secondPhoto ? page.secondPhoto.clip.y + page.secondPhoto.clip.height : -Infinity,
      );
      const textRect = Number.isFinite(photoTopMm)
        ? { x: c.x, y: photoTopMm, width: c.width, height: c.y + c.height - photoTopMm }
        : c;
      parts.push(
        textBlock(
          spec,
          page,
          `<p class="muted eyebrow" style="${pt(type.caption)}">${escape(page.dateLabel)}</p>` +
            `<h2 style="${pt(type.heading)}">${escape(page.title)}</h2>` +
            // The day's own reading at the other end of the location line —
            // B1978, the same place the PDF draws it.
            `<p class="accent" style="${pt(type.caption)};display:flex;justify-content:space-between;gap:1em">` +
            `<span>${escape(page.location)}</span>` +
            (page.weather ? `<span class="muted">${escape(page.weather)}</span>` : "") +
            `</p>` +
            (page.leg
              ? `<p class="muted" style="${pt(type.caption)}">${escape(page.leg.text)}</p>`
              : "") +
            linesHtml +
            page.captions
              .map((cap) => `<p class="muted caption" style="${body(type.caption)}">${escape(cap)}</p>`)
              .join(""),
          "copy",
          undefined,
          textRect,
        ),
      );
      break;
    }

    case "photos":
      page.placements.forEach((p, i) => {
        const src = imageSrc(p.photo, outDir, resolveFile, srcFor);
        const alt = p.caption || photoName(i + 1, page.placements.length);
        parts.push(
          `<div class="slot" style="${style(spec, p.clip)}">` +
            `<img src="${escape(src)}" alt="${escape(alt)}" style="${imgStyle(p.clip, p.draw)}">` +
            `</div>`,
        );
        if (p.caption && p.captionBox) {
          parts.push(
            `<div class="cap" style="${style(spec, p.captionBox)};${pt(type.caption)}">${escape(p.caption)}</div>`,
          );
        }
      });
      break;

    case "followers": {
      const type = typeScale(spec);
      const fit = followersLayout(contentBoxMm(spec, page.side), page.note, page.names, type);
      parts.push(
        textBlock(
          spec,
          page,
          `<p class="muted eyebrow" style="${pt(type.caption)}">${escape(page.heading)}</p><hr>` +
            `<p style="${pt(type.subheading)}">${escape(page.note)}</p>` +
            // The lines the press prints, not the whole list — B2036.
            `<p class="muted" style="${pt(type.body)}">${escape(fit.nameLines.join(" "))}</p>`,
          "copy",
          fit.eyebrow + (type.caption * 0.72) / mm(1),
        ),
      );
      break;
    }

    // Nothing but their charts, drawn from the geometry the PDF uses — B565.
    case "transport":
    case "costs":
    case "analytics":
      parts.push(chartSvg(spec, page.shapes));
      break;

    case "blank":
      parts.push(`<div class="blank">blank</div>`);
      break;

    case "free": {
      const b = spec.bleedMm;
      const frame = { w: spec.size.trimWidthMm + 2 * b, h: spec.size.trimHeightMm + 2 * b, originX: b, originY: b };
      const srcOf = (file: string) => imageSrc({ file, width: 0, height: 0 }, outDir, resolveFile, srcFor);
      parts.push(freeHtml(page.elements, frame, page.stops, srcOf, page.background));
      break;
    }
  }

  const trim = {
    left: `${((spec.bleedMm / (spec.size.trimWidthMm + spec.bleedMm * 2)) * 100).toFixed(3)}%`,
    top: `${((spec.bleedMm / (spec.size.trimHeightMm + spec.bleedMm * 2)) * 100).toFixed(3)}%`,
  };
  // The composer's drill-in (B534) reads this off the same HTML string the
  // preview already returned, rather than asking the server a second way: a
  // page's kind, and its date when it has one (a "day" page, or a "photos"
  // page carrying the date `materialise` set from the draft — see
  // `BookPage`'s "photos" variant). Harmless on the CLI's own copy of this
  // file, which nothing listens to.
  const date = page.kind === "day" || page.kind === "photos" ? page.date : undefined;
  // The same line `captionFor` already builds for the figcaption — "Day 3 —
  // Budapest" for a day or photos spread, the page's own kind for front
  // matter — is exactly the name a drillable spread needs in the
  // accessibility tree (B1926): computed once and read twice, so the two
  // never say something different about the same page.
  const caption = captionFor
    ? captionFor(page)
    : page.kind + (page.kind === "photos" ? ` · ${page.layout}` : "");
  return (
    `<figure class="page ${page.side}" data-kind="${escape(page.kind)}"${date ? ` data-date="${escape(date)}"` : ""}` +
    // The printed page number, on the page — B1998. The guided pass is one
    // stop per spread now and names each by the numbers it prints ("Seiten
    // 12–13"); they were only ever in the figcaption, which is a sentence for
    // a person and is hidden in the composer's bare view. The cover sheet has
    // none and carries none.
    ` data-page="${page.number}" data-name="${escape(caption)}">` +
    // Everything printed on the page sits in one layer inside the sheet, so
    // that a phone reader pinching it has a single thing to transform and the
    // sheet stays the window it is seen through — B1421. It is a plain
    // `position:absolute;inset:0` box, so every percentage inside it (and the
    // sheet's own container query units) resolves exactly as it did.
    `<div class="sheet"><div class="zoom">${parts.join("")}` +
    `<div class="trim" style="left:${trim.left};right:${trim.left};top:${trim.top};bottom:${trim.top}"></div>` +
    `</div></div>` +
    `<figcaption>${page.number} · ${escape(caption)}</figcaption>` +
    `</figure>`
  );
}

/**
 * The front cover, as the first thing in the strip — B1524.
 *
 * The book's own face was the one page of it the composer never showed: the
 * strip opened on the title page, so somebody who had just chosen a cover
 * photograph had no way to see it on the cover. Drawn here from `CoverPlan`,
 * the same object `renderCover` lays the sheet out from, and in the same
 * order: the photograph filling the front panel, the knocked-out band across
 * its top, then the title, the subtitle and the dates inside that band.
 *
 * The front panel only. The back and the spine are on the same printed sheet
 * and are not what anybody is looking for here — a cover in a strip of pages
 * reads as the front of the book, and a flattened sheet with a spine down the
 * middle of it reads as a pre-press proof.
 */
function coverHtml(
  spec: BookSpec,
  volume: BookVolume,
  outDir: string,
  resolveFile: (file: string) => string,
  srcFor: SrcFor | undefined,
  labels: CoverLabels | undefined,
): string {
  const cover = volume.cover;
  const type = typeScale(spec);
  const scale = 100 / (spec.size.trimHeightMm + spec.bleedMm * 2);
  const pt = (size: number) => `font-size:${(size * scale * 0.352778).toFixed(3)}cqh`;
  const panelH = cover.geometry.front.heightMm;
  const panelW = cover.geometry.front.widthMm;
  const pctH = (v: number) => `${((v / panelH) * 100).toFixed(3)}%`;
  const pctW = (v: number) => `${((v / panelW) * 100).toFixed(3)}%`;

  if (cover.free) {
    // The helper's own cover (free.ts): each panel in its own millimetres.
    const free = cover.free;
    const frame = { w: panelW, h: panelH, originX: 0, originY: 0 };
    const srcOf = (file: string) => imageSrc({ file, width: 0, height: 0 }, outDir, resolveFile, srcFor);
    const ground = free.background ? `<div style="position:absolute;inset:0;background:${free.background}"></div>` : "";
    const freePanel = (side: "left" | "right", kind: string, label: string, html: string) =>
      `<figure class="page ${side}" data-kind="${escape(kind)}" data-label="${escape(label)}">` +
      `<div class="sheet"><div class="zoom">${ground}${html}</div></div><figcaption>${escape(label)}</figcaption></figure>`;
    return (
      `<div class="spread cover">` +
      freePanel("left", "cover-back", labels?.back ?? "Back cover", freeHtml(free.back, frame, free.stops, srcOf)) +
      freePanel("right", "cover", labels?.front ?? "Front cover", freeHtml(free.front, frame, free.stops, srcOf)) +
      `</div>`
    );
  }

  const front: string[] = [];
  if (cover.frontPhoto) {
    const src = imageSrc(cover.frontPhoto, outDir, resolveFile, srcFor);
    front.push(
      `<div class="slot" style="inset:0">` +
        `<img src="${escape(src)}" alt="" style="position:absolute;inset:0;width:100%;height:100%;object-fit:cover">` +
        `</div>`,
      // The same solid band `drawCoverPage` knocks out, so the title is read
      // against paper here exactly as it is on the printed cover.
      `<div style="position:absolute;left:0;right:0;top:0;height:${pctH(COVER_BAND_MM)};background:var(--paper)"></div>`,
    );
  }
  front.push(
    `<div class="copy" style="left:${pctW(spec.gutterMm)};right:${pctW(spec.safeMm)};top:${pctH(10)}">` +
      `<h1 style="${pt(type.heading)}">${escape(cover.title)}</h1>` +
      (cover.subtitle ? `<p class="muted" style="${pt(type.caption)}">${escape(cover.subtitle)}</p>` : "") +
      `<p class="accent eyebrow" style="${pt(type.caption)}">${escape(cover.dates)}</p>` +
      `</div>`,
  );

  /**
   * The back panel, which is the half nobody could identify — B1524.
   *
   * It was not drawn at all, so the strip opened on one unlabelled sheet and
   * the owner's question was the honest one: *which of these is the back?*
   * Both panels now, in the order the printed sheet carries them (back, then
   * the spine, then front), each with its name under it.
   *
   * The opening paragraph of the trip's introduction, wrapped by the planner
   * — B2216: only on `"route"` and `"quiet"`, the two styles with clean paper
   * for it. `"photo"` and `"mosaic"` fill the panel with photographs instead.
   */
  const back: string[] =
    cover.backStyle === "route" || cover.backStyle === "quiet"
      ? [
          `<div class="copy" style="left:${pctW(spec.safeMm)};right:${pctW(spec.safeMm + spec.gutterMm)};top:${pctH(16)}">` +
            cover.backLines.map((l) => `<p style="${pt(type.body)}">${escape(l) || "&nbsp;"}</p>`).join("") +
            `</div>`,
        ]
      : [];

  /**
   * Everything else on the back panel — B1979, four layouts since B2216.
   *
   * The same `backCoverShapes` slots `drawCoverPage` draws from, in the
   * panel's own millimetres rather than a page's bleed box: the shapes as
   * SVG, the party in the box it hands back (`"route"` only — the other three
   * have no room for one), and the photograph(s) for `"photo"`/`"mosaic"` as
   * plain `<img>`s in the slots it computed. The dates are inside the shapes
   * list, which is why they are never drawn a second time up here.
   */
  const backDrawing = backCoverShapes(spec, cover);
  if (cover.backStyle === "photo" && cover.backPhoto && backDrawing.photoSlot) {
    const slot = backDrawing.photoSlot;
    const src = imageSrc(cover.backPhoto, outDir, resolveFile, srcFor);
    back.push(
      `<div style="position:absolute;left:${pctW(slot.x)};width:${pctW(slot.width)};` +
        `bottom:${pctH(slot.y)};height:${pctH(slot.height)};overflow:hidden">` +
        `<img src="${escape(src)}" alt="" style="position:absolute;inset:0;width:100%;height:100%;object-fit:cover"></div>`,
    );
  }
  if (cover.backStyle === "mosaic" && cover.backPhotos && backDrawing.mosaicSlots) {
    cover.backPhotos.forEach((photo, i) => {
      const slot = backDrawing.mosaicSlots?.[i];
      if (!slot) return;
      const src = imageSrc(photo, outDir, resolveFile, srcFor);
      back.push(
        `<div style="position:absolute;left:${pctW(slot.x)};width:${pctW(slot.width)};` +
          `bottom:${pctH(slot.y)};height:${pctH(slot.height)};overflow:hidden">` +
          `<img src="${escape(src)}" alt="" style="position:absolute;inset:0;width:100%;height:100%;object-fit:cover"></div>`,
      );
    });
  }
  back.push(
    `<svg class="chart" viewBox="0 0 ${panelW} ${panelH}" preserveAspectRatio="none">` +
      svgMarks(spec, backDrawing.shapes, { dx: 0, topY: panelH }) +
      `</svg>`,
  );
  if (cover.backStyle === "route" && cover.figures.length > 0) {
    const fb = backDrawing.figuresBox;
    back.push(
      `<div style="position:absolute;left:${pctW(fb.x)};width:${pctW(fb.width)};` +
        `bottom:${pctH(fb.y)};display:flex;justify-content:center">` +
        `${travellersSvg((fb.height / panelH) * 100, cover.figures)}</div>`,
    );
  }

  const panel = (side: "left" | "right", kind: string, label: string, parts: string[]) =>
    `<figure class="page ${side}" data-kind="${escape(kind)}" data-label="${escape(label)}">` +
    `<div class="sheet"><div class="zoom">${parts.join("")}</div></div>` +
    `<figcaption>${escape(label)}</figcaption>` +
    `</figure>`;

  // One spread, because that is one sheet: the two panels are printed side by
  // side with the spine between them, and the fold band the spread already
  // draws down its middle *is* that spine.
  return (
    `<div class="spread cover">` +
    panel("left", "cover-back", labels?.back ?? "Back cover", back) +
    panel("right", "cover", labels?.front ?? "Front cover", front) +
    `</div>`
  );
}

/** As many places as `drawTitlePage` prints — the cap is its own, so the two
 * pages end at the same name. */
const MAX_TITLE_PLACES = 8;

/** One photograph, in the slot the plan gave it. The same two elements a day
 * page and a photo page already draw, so a background photograph on a title
 * or a chapter divider is clipped and cropped identically. */
function photoHtml(
  spec: BookSpec,
  placement: PhotoPlacement,
  outDir: string,
  resolveFile: (file: string) => string,
  srcFor: SrcFor | undefined,
): string {
  const src = imageSrc(placement.photo, outDir, resolveFile, srcFor);
  return (
    `<div class="slot" style="${style(spec, placement.clip)}">` +
    `<img src="${escape(src)}" alt="" style="${imgStyle(placement.clip, placement.draw)}">` +
    `</div>`
  );
}

/** A flat ground over the whole sheet, bleed included — `"tone"`'s page. */
function groundHtml(colour: string): string {
  return `<div style="position:absolute;inset:0;background:${colour}"></div>`;
}

/**
 * The quiet paper band `drawQuietStrip` puts under type that would otherwise
 * sit on a photograph or a map — the same share of the content box, measured
 * up from the bleed edge.
 */
function quietStripHtml(
  spec: BookSpec,
  c: { height: number },
  share: number,
  colour: string,
): string {
  const sheet = spec.size.trimHeightMm + spec.bleedMm * 2;
  const height = ((c.height * share + spec.bleedMm) / sheet) * 100;
  return `<div style="position:absolute;left:0;right:0;bottom:0;height:${height.toFixed(3)}%;background:${colour}"></div>`;
}

function imgStyle(clip: RectMm, draw: RectMm): string {
  const pct = (v: number, of: number) => `${((v / of) * 100).toFixed(3)}%`;
  return [
    "position:absolute",
    `left:${pct(draw.x - clip.x, clip.width)}`,
    `bottom:${pct(draw.y - clip.y, clip.height)}`,
    `width:${pct(draw.width, clip.width)}`,
    `height:${pct(draw.height, clip.height)}`,
  ].join(";");
}

export function renderPreview(
  book: Photobook,
  outDir: string,
  /** `BookPhoto.file` → a real path. Identity for a source that already
   * hands over absolute ones, which is what a test usually does. */
  resolveFile: (file: string) => string = (file) => file,
  /**
   * Where the browser should fetch each photograph from.
   *
   * The CLI writes a folder and wants relative paths; the site serves
   * `/@<user>/media/…` and has no folder. One callback rather than two
   * renderers — this file exists precisely so there is one layout, and a
   * second copy of it for the web would be the drift it was written to avoid.
   */
  srcFor?: SrcFor,
  /**
   * **Bare** — the composer's own copy of this document, B548.
   *
   * The same spreads, with everything around them removed: the header naming
   * bleed and a DPI target, the `<code>`-tagged warning list, the per-volume
   * "spine 1.8 mm" heading, the page-kind figcaptions, the single-page
   * toggle. All of that is a print technician's readout, and it was being
   * shown to whoever opened the composer on a phone — where it filled the
   * screen and the book itself was a letterbox underneath.
   *
   * The spreads also lie in a horizontal snap strip rather than a column, so
   * the frame is exactly one spread tall (`ratio`, from the preview route)
   * and the book is swiped rather than scrolled inside a box.
   *
   * The CLI's own copy — `scripts/photobook.ts`, written next to the PDFs —
   * is unchanged and keeps all of it: that reader *is* a technician.
   */
  opts: {
    bare?: boolean;
    captionFor?: CaptionFor;
    coverLabels?: CoverLabels;
    /** The fallback name for an uncaptioned photograph — B1926. Same wording
     * as the day editor's own `Photo n of m` (`photobook.option.photoName`);
     * the CLI, which has no translator, keeps the English it was already
     * hardcoding elsewhere in this file. */
    photoName?: (index: number, total: number) => string;
    /**
     * `loading="lazy"` on every photograph — B1980.
     *
     * The composer's document is the *whole book* in one iframe, so every
     * `<img>` in it was fetched the moment the document was swapped in,
     * however far past the fold it was. Opt-in rather than always on: the
     * CLI writes this file to disk for a person to open, and a browser
     * printing it to paper is exactly the case where a deferred image is a
     * blank rectangle.
     */
    lazyImages?: boolean;
    /**
     * A route page's own number → the relief raster's `<image>` href — B2217.
     * Computed by the caller before this (synchronous) function runs, the
     * same reason `resolveFile`/`srcFor` exist for photographs: fetching a
     * tile is not something a page-layout walk can do. Absent for a page
     * with no relief — off, failed, or not a route page — which draws the
     * map exactly as it did before this option existed.
     */
    reliefFor?: (pageNumber: number) => string | undefined;
  } = {},
): string {
  const bare = opts.bare === true;
  const captionFor = opts.captionFor;
  const photoName = opts.photoName ?? ((index: number, total: number) => `Photo ${index} of ${total}`);
  const spec = book.spec;
  const ratio = (spec.size.trimWidthMm + spec.bleedMm * 2) / (spec.size.trimHeightMm + spec.bleedMm * 2);
  /**
   * How large this trim reads next to the others on offer — B1932.
   *
   * `ratio` above draws the *shape* of a spread; nothing drew its *scale*, so
   * a 14 cm pocket book and a 20 cm square book (same shape, different size)
   * rendered pixel-identical. `sqrt(width * height)` is the side of a square
   * of the same area, which treats width and height fairly — a portrait book
   * is narrower than the large square but not much shorter, and this reads
   * that as "a little smaller" rather than "half the width." Divided by the
   * largest size this catalogue offers, so the biggest book always fills its
   * frame and the others shrink honestly next to it.
   */
  const bookScale = (() => {
    const area = (s: { trimWidthMm: number; trimHeightMm: number }) => Math.sqrt(s.trimWidthMm * s.trimHeightMm);
    const largest = Math.max(...Object.values(BOOK_SIZES).map(area));
    return area(spec.size) / largest;
  })();
  // The cover first, then the pages — B1524. It is the face of the thing
  // being bought and was the one part of it the composer never drew.
  const spreadsFor = (volume: BookVolume) =>
    coverHtml(spec, volume, outDir, resolveFile, srcFor, opts.coverLabels) +
    spreadsOf(volume.pages)
      .map((group) => {
        const cls = group.length === 1 ? "spread solo" : "spread";
        return `<div class="${cls}">${group
          .map((p) => pageHtml(spec, p, outDir, resolveFile, srcFor, captionFor, photoName, opts.reliefFor))
          .join("")}</div>`;
      })
      .join("");

  // Bare: one strip for the whole book. A second volume is a page-count
  // accident, not something to swipe past a heading for — and two strips
  // would make the frame twice as tall as the one spread it is sized for.
  const volumes = bare
    ? `<section><div class="spreads">${book.volumes.map(spreadsFor).join("")}</div></section>`
    : book.volumes
        .map(
          (volume: BookVolume) =>
            `<section><h2>${escape(volume.title)} — ${volume.interiorPages} pages, ` +
            `spine ${volume.spineWidthMm.toFixed(1)} mm</h2>` +
            `<div class="spreads">${spreadsFor(volume)}</div></section>`,
        )
        .join("");

  // Folded away by default. They matter, but a list of forty is not what you
  // opened this page to look at.
  const warnings = bare
    ? ""
    : book.warnings.length
    ? `<details class="warnings"><summary>${book.warnings.length} warning(s)</summary>` +
      `<ul>${book.warnings
        .map((w) => `<li><code>${escape(w.code)}</code> ${escape(w.detail)}</li>`)
        .join("")}</ul></details>`
    : `<p class="muted nowarn">No warnings.</p>`;

  const header = `<header>
  <h1>${escape(book.title)}</h1>
  <p class="muted">${book.volumes.length} volume(s) · ${book.photoCount} photographs ·
     ${escape(spec.size.name)} · ${spec.bleedMm} mm bleed · ${spec.dpi} DPI target</p>
  <p class="muted">Dashed line is the trim. Everything outside it is bleed and gets cut off.</p>
  <p class="muted">Page one is a recto and sits alone; after that pages face each other across
     the fold, which is how the book is actually read.</p>
  <div class="viewToggle">
    <button type="button" id="view-toggle">Single pages</button>
  </div>
</header>`;

  // B1980. Applied to the finished document rather than threaded through the
  // five functions that emit an `<img>`: there is exactly one shape of image
  // tag in this file, they are all photographs of the book, and the same
  // attribute belongs on every one of them.
  const withLazy = (html: string) =>
    opts.lazyImages === true ? html.replaceAll("<img src=", '<img loading="lazy" src=') : html;

  return withLazy(`<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escape(book.title)} — photobook preview</title>
<style>
  /* Three of these are the printed inks and are read from the one palette
     rather than written again — B702. This block used to hardcode
     \`--accent:#2c5c85\`, which was not even the same blue the PDF was drawing
     beside it, so the composer showed a page in a colour the press was never
     asked for. \`--paper\` and \`--bg\` are the screen's own, not the book's. */
  :root { color-scheme: light dark; --ink:${cssTone("ink")}; --muted:${cssTone("muted")};
          --accent:${cssTone("accent")}; --paper:#fff; --bg:#e7e5e1; }
  @media (prefers-color-scheme: dark) { :root { --bg:#17181a; } }
  * { box-sizing: border-box; }
  body { margin:0; padding:2rem; background:var(--bg); color:var(--ink);
         font:14px/1.5 ui-sans-serif,system-ui,-apple-system,"Helvetica Neue",sans-serif; }
  header { max-width:70ch; margin:0 auto 2rem; }
  h1 { margin:0 0 .25rem; }
  .warnings, .nowarn { max-width:70ch; margin:0 auto 2rem; }
  .warnings summary { cursor:pointer; color:var(--muted); }
  .warnings ul { padding-left:1.2rem; margin:.5rem 0 0; }
  .warnings li { margin:.25rem 0; font-size:.9em; }
  .warnings code { background:#0001; padding:0 .25em; border-radius:3px; }
  section { max-width:1400px; margin:0 auto 3rem; }
  section > h2 { font-size:1rem; font-weight:600; color:var(--muted); }
  figure { margin:0; min-width:0; }
  figcaption { font-size:11px; color:var(--muted); margin-top:.35rem; }
  .sheet { position:relative; aspect-ratio:${ratio.toFixed(4)}; background:var(--paper);
           container-type:size; overflow:hidden; box-shadow:0 1px 3px #0003,0 8px 24px #0002; }
  /* One layer holding everything printed on the page, so a pinch has one
     thing to move and the sheet stays the window — B1421. Untransformed by
     default, which is every reader who never pinches. */
  .zoom { position:absolute; inset:0; transform-origin:center center; }
  .page.left .sheet { box-shadow:inset 6px 0 12px -10px #0006,0 1px 3px #0003; }
  .page.right .sheet { box-shadow:inset -6px 0 12px -10px #0006,0 1px 3px #0003; }

  /* Single-page view: the flat grid this preview always had. The .spread
     wrapper added for the spread view is unwrapped with display:contents so
     every page still lands as its own grid cell. */
  body[data-view="pages"] .spreads { display:grid; grid-template-columns:repeat(auto-fill,minmax(230px,1fr)); gap:1.25rem; }
  body[data-view="pages"] .spread { display:contents; }

  /* Spread view: pages stacked as facing pairs, page one alone because there
     is no page zero to face it. The fold is drawn once per pair rather than
     simulated per photo — a shaded band at the seam, over both halves, which
     is the cheapest thing that reads as a gutter. */
  body[data-view="spreads"] .spreads { display:flex; flex-direction:column; align-items:center; gap:2.5rem; }
  body[data-view="spreads"] .spread { display:flex; width:min(920px,100%); }
  body[data-view="spreads"] .spread.solo { width:min(460px,50%); }
  body[data-view="spreads"] .spread figure { flex:1 1 0; }
  body[data-view="spreads"] .spread:not(.solo) { position:relative; }
  body[data-view="spreads"] .spread:not(.solo)::before {
    content:""; position:absolute; top:0; bottom:0; left:50%; width:16px; margin-left:-8px;
    background:linear-gradient(90deg,transparent,#0002 40%,#0005 50%,#0002 60%,transparent);
    pointer-events:none; z-index:1;
  }

  .viewToggle { margin-top:.75rem; }
  .viewToggle button { font:inherit; padding:.35em .8em; border:1px solid #0002; border-radius:6px;
                        background:var(--paper); color:var(--ink); cursor:pointer; }
  .trim { position:absolute; outline:1px dashed #d33a; pointer-events:none; }
  .copy { position:absolute; display:flex; flex-direction:column; justify-content:flex-start;
          gap:.15em; overflow:visible; color:var(--ink); }
  .copy .stack { margin-top:auto; margin-bottom:20%; }
  /* "fullbleed" reverses its title onto the ink band the renderer draws
     under it — B1896, the same swap drawTitleTextBlock makes for that style.
     (No backticks in here: this block is inside a template literal.) */
  .copy.reversed { color:var(--paper); }
  .copy.reversed .muted { color:#c7c9cd; }
  /* A party standing on the block it belongs to — B756, B764.
     align-self, because .copy is a flex column: without it the svg box is
     stretched to the full column width and preserveAspectRatio centres the
     drawing inside it, so the preview put the figures in the middle of a page
     the PDF draws them at the margin of. The preview is evidence about paper
     or it is nothing. (No backticks in here: this block is inside a template
     literal, and one closed it — a 500 on every preview.) */
  .copy .stack > svg, .copy > svg { margin-bottom:0.6em; align-self:flex-start; }
  .copy h1 { font-weight:700; line-height:1.12; margin:0; }
  .copy h2 { font-weight:700; margin:0 0 .35em; }
  .copy p { margin:0 0 .3em; line-height:1.5; }
  .copy hr { border:0; border-top:2px solid var(--accent); width:40%; margin:.6em 0; }
  .copy table { width:100%; border-collapse:collapse; font-size:.9em; }
  .copy td { border-bottom:1px solid #0001; padding:.15em 0; }
  .copy td:last-child { text-align:right; color:var(--muted); }
  .muted { color:var(--muted); }
  .accent { color:var(--accent); }
  .eyebrow { letter-spacing:.18em; text-transform:uppercase; }
  .caption { font-style:italic; }
  .slot { position:absolute; overflow:hidden; background:#0000000a; }
  .slot img { object-fit:fill; }
  .cap { position:absolute; color:var(--muted); font-style:italic; overflow:hidden;
         display:flex; align-items:flex-end; }
  .chart { position:absolute; inset:0; width:100%; height:100%; }
  /* The book's own face, so a chart page previews as the page it will be
     rather than in the browser's UI font. */
  .chart text { font-family:"Helvetica Neue",Helvetica,Arial,sans-serif; }
  .map { position:absolute; inset:0; width:100%; height:100%; }
  .map .land { fill:#eceae7; stroke:#d6d3ce; stroke-width:.3; }
  .map .graticule { fill:none; stroke:#dedbd6; stroke-width:.25; }
  .map .route { fill:none; stroke:var(--accent); stroke-width:1.6;
                stroke-linecap:round; stroke-linejoin:round; }
  .map .stop { fill:var(--accent); stroke:#fff; stroke-width:.5; }
  /* Paint-order so the halo sits behind the glyphs rather than over them. */
  .map .stopname { fill:#1f2937; stroke:#fff; stroke-width:.6; paint-order:stroke;
                   font-weight:600; }
  .mapcap { position:absolute; right:6%; bottom:5%; font-size:2.6cqh; font-style:italic;
            color:var(--muted); }
  .blank { position:absolute; inset:0; display:grid; place-items:center; color:#0000001a; }
  /* Drillable pages — B534. Only pages the composer can open a level-2 view
     for get the affordance; a page nobody can drill into (a "blank", or any
     front matter — title, route, costs, colophon — which has no controls of
     its own; those live in the whole-book settings, one tap from level 1;
     B563) stays inert. */
  figure.drillable .sheet { cursor:pointer; }
  figure.drillable .sheet:hover { outline:2px solid var(--accent); outline-offset:2px; }
  figure.drillable:focus-visible { outline:2px solid var(--accent); outline-offset:2px; }

  /* Dealt in, not blinked in — B1982. Every option change replaces this
     whole document, so a page arriving *is* the fact that the book has been
     re-planned; without it the strip simply flickered. One short slide, once,
     and the reduced-motion query below leaves every page exactly where it
     ends up. (No backticks in this comment: it is inside a template
     literal.) */
  @keyframes deal { from { opacity:0; transform:translateX(18px); } to { opacity:1; transform:none; } }
  /* On the figure rather than on the spread: below 640px a spread is
     display:contents and generates no box, so an animation on it would
     simply not run in the one view this matters most in. */
  body.bare figure.page { animation:deal .28s ease-out 1 both; }
  body.bare .spread:nth-child(2) figure.page { animation-delay:.04s; }
  body.bare .spread:nth-child(3) figure.page { animation-delay:.08s; }
  body.bare .spread:nth-child(n+4) figure.page { animation-delay:.12s; }
  @media (prefers-reduced-motion: reduce) {
    body.bare figure.page { animation:none; }
  }

  /* Bare — the composer's frame, B548. One spread wide, one spread tall, and
     the next one peeping in at the edge so it reads as something to swipe.
     The scrollbar is hidden rather than the overflow: the strip *is* the
     navigation, and a visible bar under the book at 390px is the letterbox
     look this ticket exists to remove. */
  body.bare { padding:0; background:transparent; }
  body.bare section { margin:0; max-width:none; }
  /* A height to centre in is the symmetric-spacing fix — B561. The frame is one spread
     tall at *full* width, but a spread is 96% of it and the strip is padded,
     so the pages are a little shorter than the frame. Without a height to
     centre in, the flex line sat at the top and every one of those spare
     pixels fell below the book: no gap above it, a visible one under it, and
     a composition that reads as broken. */
  body.bare[data-view="spreads"] .spreads {
    flex-direction:row; align-items:center; gap:.5rem; padding:0 .375rem;
    min-height:100svh;
    overflow-x:auto; overscroll-behavior-x:contain;
    scroll-snap-type:x mandatory; scrollbar-width:none;
  }
  body.bare[data-view="spreads"] .spreads::-webkit-scrollbar { display:none; }
  /* The pass's own slice (B2046) is sized to its content by the frame
     around it, not to a screen of height — every stop but the composer's
     own strip carries this class, so only that strip keeps the floor above. */
  body.bare.pass[data-view="spreads"] .spreads { min-height:0; }
  /* 96% scaled down by how this trim compares to the largest one on offer —
     B1932. Two shapes with the same aspect ratio (both squares, say) used to
     draw pixel-identical regardless of which was chosen; this is the number
     that tells them apart on screen. */
  body.bare[data-view="spreads"] .spread { flex:0 0 calc(96% * ${bookScale.toFixed(3)}); width:auto; scroll-snap-align:center; }
  /* Page one still stands alone, but it takes a whole snap step: every stop
     on the strip shows one thing, and half a cover beside a spread reads as a
     layout accident rather than as the recto it is. */
  body.bare[data-view="spreads"] .spread.solo { justify-content:center; }
  body.bare[data-view="spreads"] .spread.solo figure { flex:0 0 50%; }
  /**
   * Wide enough for the whole book at once — B1486.
   *
   * The composer's frame is as wide as its column — about 745px inside a 1280
   * screen — so the query is about the *frame* rather than the screen: below
   * it the strip is right (one spread at a time, swiped, snapping), and above
   * it a person can see the shape of the book instead of twenty-three swipes.
   * B1482 argued for keeping the strip everywhere and was overruled by the
   * drawing this was built to, which is the correct order of those two.
   *
   * The min-height and the snap go with the row direction: a wrapped grid
   * that still claims a viewport of height leaves a screen of cream under
   * three rows of book.
   */
  /* Not(.read) on every one of these — B1524. The reading view is the same
     document with one class added, and it sets the direction back to a column
     but never touched the wrap: a wrapping column with a viewport of height
     puts the rest of the book in fresh columns to the *right*, so a 32-page
     book was 15,800px wide, scrolled sideways, and the arrow keys pushed a
     scroller whose scrollHeight equalled its clientHeight and moved nothing.
     Reading is down the page; the grid below belongs to the composer alone.
     (No backticks in this comment: it is inside a template literal, and one
     closed it — a 500 on every preview, which is the same trap the copy
     block above warns about.) */
  @media (min-width:641px) {
    body.bare:not(.read)[data-view="spreads"] .spreads {
      flex-wrap:wrap; align-items:flex-start; align-content:flex-start;
      justify-content:flex-start;
      min-height:0; gap:1rem; padding:.75rem;
      overflow-x:hidden; overflow-y:auto; scroll-snap-type:none;
    }
    /* Scaled by the same bookScale as the mobile strip — B1932. (No
       backticks in here: this block is inside a template literal.) */
    body.bare:not(.read)[data-view="spreads"] .spread { flex:0 0 calc((50% - .5rem) * ${bookScale.toFixed(3)}); scroll-snap-align:none; }
    /* Page one alone still takes half a row rather than a whole one: in a
       grid there is no snap step for it to own. */
    body.bare:not(.read)[data-view="spreads"] .spread.solo { flex:0 0 calc((25% - .5rem) * ${bookScale.toFixed(3)}); }
    /* The mobile rule above halves the lone figure again inside a container
       already sized to one interior page (B1812) — override it here, beside
       the rule it belongs with, so the title page fills the width it was
       given rather than a quarter of the row's area. */
    body.bare:not(.read)[data-view="spreads"] .spread.solo figure { flex:1 1 0; }
    /* The label under each day's page, which is what the drawing labels the
       grid with — B1982. data-name rather than data-date: the date
       attribute is a raw ISO string ("2026-07-15"), stamped for
       extractSpreads to match on, and was never meant to be read by a
       person. data-name is the same caption captionFor already built for
       the figure's own accessible name ("Day 3 — Budapest"), so this reuses
       it rather than reformatting the date a second way. Front matter has
       neither attribute and gets no label rather than an invented one.
       (No backticks in this comment either: it is inside the same template
       literal the note two screens up warns about.) */
    /* The pencil says the spread is a door — B1984. A tap on a day's page
       opens that day's editor (the drill-in message below), and nothing on
       the page said so; the badge is the affordance, on the caption the
       spread already carries. */
    body.bare:not(.read)[data-view="spreads"] figure[data-date]::after {
      content:"✎ " attr(data-name);
      display:block; text-align:center; padding-top:.35rem;
      font:500 11px/1.2 ui-sans-serif,system-ui,sans-serif; color:#5a6a80;
    }
  }
  body.bare figcaption { display:none; }
  /* The one caption that survives bare mode — B1524. Every other figcaption
     here is a print technician's readout and is hidden, but "front cover" and
     "back cover" are the answer to a question the owner actually asked, and
     the strip has nowhere else to say it. Drawn as ::after so it is there in
     the composer and in the CLI's copy alike.
     Not in the reading view — B1982. body.bare.read figcaption below turns
     the *real* figcaption back on for every page, this cover included, so a
     read-mode cover used to carry both: the pseudo-element's "FRONT COVER"
     and the figcaption's own "Front cover" stacked on the same line. One
     label, whichever mode is showing it. */
  figure[data-label]::after {
    content:attr(data-label);
    display:block; text-align:center; padding-top:.35rem;
    font:600 11px/1.2 ui-sans-serif,system-ui,sans-serif; color:#5a6a80;
    letter-spacing:.06em; text-transform:uppercase;
  }
  body:not(.bare) figure[data-label]::after,
  body.bare.read figure[data-label]::after { display:none; }
  /* The dashed trim rectangle is a pre-press guide, and the sentence that
     explained it went with the header. Left on, it is a red dashed box
     around every page of somebody's holiday. The CLI's copy keeps both. */
  body.bare .trim { display:none; }
  /* And the word "blank" watermarked on an empty page: English whatever the
     book's language, and the warning above the frame already says in the
     reader's own words that the book ends with empty pages. */
  body.bare .blank { color:transparent; }
  /* Except the one B550 marks: a facing page that belongs to another day is
     dimmed, and this is the word that says why. */
  body.bare figure[data-other] figcaption { display:block; text-align:center; }
  /* B2215: the other half of a shared spread reads plainly as this stop's
     own otherwise, which is how "Tag 3" and "Tag 4" read as one day. Dimmed
     here; never in Enlarge (always carries .zoom), which is the one place
     somebody asked to look at that exact page closely. */
  /* !important: the page-arrival "deal" animation below ends every figure
     at opacity:1 with fill-mode both, which otherwise wins over a plain
     rule for the property it animates regardless of specificity. */
  body.bare:not(.zoom) figure[data-other] { opacity: .45 !important; }

  /* Reading the book — B561. The same document as the strip, one class
     different: the spreads unwrap into a column and are scrolled rather than
     swiped, at the full width of whatever is showing them. This is the last
     look somebody takes before spending money, so it is also the one place a
     caption is worth the room — where each page came from, in the reader's
     own words (B562).

     Not a second preview: the composer already holds this HTML, and asking
     the server again for the same book laid out differently would be a
     second request shape to keep in step with the first. */
  body.bare.read[data-view="spreads"] .spreads {
    flex-direction:column; align-items:center; gap:1.5rem;
    min-height:0; height:100svh; padding:1rem .75rem 3rem;
    overflow-x:hidden; overflow-y:auto; overscroll-behavior-y:contain;
    scroll-snap-type:y proximity;
  }
  /* Never taller than the screen showing it — a spread you cannot see the
     whole of is not a spread. The cap is written from the book's own shape,
     which is the same number the composer sizes its frame from. */
  body.bare.read[data-view="spreads"] .spread {
    flex:0 0 auto; width:100%; max-width:calc(76svh * ${(ratio * 2).toFixed(4)});
    scroll-snap-align:center;
  }
  body.bare.read[data-view="spreads"] .spread.solo { width:min(50%, calc(38svh * ${(ratio * 2).toFixed(4)})); }
  /* The composer strip hides its scrollbar because the strip is the
     navigation; reading is a page, and a page with more of the book below
     it needs the cue back — B2046. */
  body.bare.read[data-view="spreads"] .spreads { scrollbar-width:thin; }
  body.bare.read[data-view="spreads"] .spreads::-webkit-scrollbar { display:block; }
  body.bare.read[data-view="spreads"] .spread.solo figure { flex:1 1 auto; }
  body.bare.read figcaption { display:block; text-align:center; }
  /* Reading, not arranging: a tap here must not swap the level underneath
     the reader. The drill-in belongs to the strip. The script below also
     declines to bind the drill listener in this document at all, which is
     what lets the phone rules give a page its taps back for zooming. */
  body.bare.read figure { pointer-events:none; }

  /* A phone is not wide enough for two pages — B1421.
     640px and under, a stop is one page: the spread unwraps with the
     same display:contents the single-page view has always used, and each page
     takes the full width. A square page goes from about 190px to 390px on a
     phone, four times the area, and this is the last look somebody takes
     before paying for a printed object.

     The fold band is drawn down the middle of a spread and goes with it —
     but the seam is not lost. .page.left / .page.right keep the inset
     shadow on the gutter edge, so a split page still says which side of the
     fold it is on and B518's class of fault (a route map in the gutter) is
     still visible one page at a time. Above this width nothing changes:
     facing pages, band and all. */
  /* A day's sheets, one under the other — B2043. The pass used to show one
     sheet behind a row of tabs; now the whole day stands in a column at
     every width, each sheet whole (no single-page split below 640px, the
     same exception the example frame asks for), and the frame grows to fit.
     Specificity beats both the strip and the wide grid above; the reading
     view (.read) is untouched. (No backticks in this comment: it is inside
     a template literal.) */
  body.bare.stack:not(.read)[data-view="spreads"] .spreads {
    flex-direction:column; flex-wrap:nowrap; align-items:center; align-content:flex-start;
    gap:1rem; padding:.5rem .375rem; min-height:0;
    overflow:visible; scroll-snap-type:none;
  }
  body.bare.stack:not(.read)[data-view="spreads"] .spread { flex:0 0 auto; width:100%; scroll-snap-align:none; }
  @media (max-width:640px) {
    /* Not in the example frame — B1982 final QA. "More about the book"
       shows one page of this book beside the style chips, and three of the
       five route styles are drawn across the fold: split into single pages
       that example was the left half of a map, which is a worse answer to
       "what does Numbered look like" than no example at all. A frame asking
       for a whole sheet says so with the example class, and keeps it. */
    body.bare:not(.example):not(.stack)[data-view="spreads"] .spread,
    body.bare:not(.example):not(.stack)[data-view="spreads"] .spread.solo { display:contents; }
    body.bare.example[data-view="spreads"] .spread { flex:0 0 100%; }
    /* The band is drawn down the middle of a spread, and a display:contents
       element still generates its pseudo — with position:relative no longer
       having any effect on it, so the absolute box escapes to the viewport
       and paints a dark stripe down the whole screen. Seen at 390px before
       it was removed. The gutter shadow on the page is what carries the
       seam here. */
    body.bare[data-view="spreads"] .spread::before { display:none; }
    /* A book opens at its front — B1982 final QA. The cover is one printed
       sheet with the back panel on the left of the fold and the front on
       the right, which is right above this width and wrong below it: split
       into single pages, the first thing anybody swiped to was the back of
       their own book. The order property puts the front panel first and the
       back panel
       last, where a reader expects them, without touching the sheet the
       printer is sent. Every other page keeps the default order, so they
       stay in printed sequence between the two.
       (No backticks in this comment: it is inside a template literal.) */
    body.bare[data-view="spreads"] .spread.cover .page.right { order:-1; }
    body.bare[data-view="spreads"] .spread.cover .page.left { order:1; }
    /* Arranging, one page at a time — B1982. The strip above stops on a
       spread, which at 390px is two pages about 130px wide each: the
       thumbnail of a thumbnail, and the composer's whole job is judging what
       is on a page. Below this width a stop is one page here too, and the
       page is never narrower than 340px — the floor is deliberately above
       what this trim's own bookScale would give a pocket book, because a
       page too small to read is not an honest drawing of a small book, it is
       an unreadable one. The scale still tells the trims apart above the
       floor.
       (No backticks in this comment: it is inside a template literal.) */
    body.bare:not(.read)[data-view="spreads"] .page {
      flex:0 0 min(100%, max(340px, calc(96% * ${bookScale.toFixed(3)})));
      width:auto; scroll-snap-align:center;
    }
    /* The lone cover used to take half a stop of its own; on a strip of
       single pages it is simply the first page. Its own slice never has a
       neighbour to scroll to, so once the 340px floor above wins over the
       strip's own width — B2040 — margin:auto is safe here in a way it
       is not on the strip generally: a lone item centres, a scrollable
       one would only start clipped. */
    body.bare:not(.read)[data-view="spreads"] .spread.solo .page {
      flex-basis:min(100%, max(340px, calc(96% * ${bookScale.toFixed(3)})));
      margin-left:auto; margin-right:auto;
    }
    /* A stacked day keeps facing pages side by side at every width — B2043:
       the sheet is the unit somebody is reading, and half of it clipped off
       the right edge is not a sheet. Two pages share the spread's width.
       (No backticks in this comment: it is inside a template literal.) */
    body.bare.stack:not(.read)[data-view="spreads"] .page {
      flex:1 1 0; width:auto; max-width:none; scroll-snap-align:none;
    }
    body.bare.stack:not(.read)[data-view="spreads"] .spread.solo .page { flex:0 0 50%; }
    /* The example frame (the pass's route map, B2722) asks for a whole
       sheet, and the 340px page floor above split it again: two 340px pages
       in a 390px frame, the strip scrolled to one of them. Both pages share
       the frame's width here, as on a stacked day.
       (No backticks in this comment: it is inside a template literal.) */
    body.bare.example:not(.read)[data-view="spreads"] .page {
      flex:1 1 0; width:auto; max-width:none; scroll-snap-align:none;
    }
    body.bare.read[data-view="spreads"] .page {
      flex:0 0 auto; width:100%; max-width:calc(76svh * ${ratio.toFixed(4)});
      scroll-snap-align:center;
      /* Zoomable, and only here. pan-y leaves the one-finger swipe to the
         scroller — the book still scrolls — and hands two-finger gestures to
         the script, which is the only way to have both. */
      pointer-events:auto; touch-action:pan-y;
    }
  }

  /* One page, as wide as whatever is showing it — B2007's "Vergrössern".
     A 21 cm page is drawn at about 180px inside the pass and at half a frame
     in the reading view, and no browser zooms an iframe's contents, so this
     is the only way in closer. The reading document with one more class:
     every spread unwraps and every page takes the full width, at *every*
     screen width — which is why these rules come last in the file rather
     than beside the reading view's own, where the width queries above would
     have overridden them. */
  body.bare.zoom[data-view="spreads"] .spreads {
    flex-direction:column; align-items:center; gap:1rem;
    min-height:0; height:100svh; padding:.5rem;
    overflow-x:hidden; overflow-y:auto; overscroll-behavior-y:contain;
    scroll-snap-type:none;
  }
  body.bare.zoom[data-view="spreads"] .spread,
  body.bare.zoom[data-view="spreads"] .spread.solo { display:contents; }
  /* A display:contents element still generates its pseudo, and the fold band
     is absolutely positioned — left in, it paints a stripe down the screen
     (seen at 390px before the phone rules removed it). */
  body.bare.zoom[data-view="spreads"] .spread::before { display:none; }
  body.bare.zoom[data-view="spreads"] .page,
  body.bare.zoom[data-view="spreads"] .spread.solo .page {
    flex:0 0 auto; width:100%; max-width:none;
  }
  /* A book opens at its front, here as on a phone: the cover is one sheet
     with the back panel on the left of the fold, and a column of single
     pages must not start with the back of somebody's own book. */
  body.bare.zoom[data-view="spreads"] .spread.cover .page.right { order:-1; }
  body.bare.zoom[data-view="spreads"] .spread.cover .page.left { order:1; }
</style></head><body${bare ? ' class="bare"' : ""} data-view="spreads">
${bare ? "" : header}${warnings}
${volumes}
<script>
  // The only script in the file, and it does one thing: flip which of the two
  // CSS layouts above applies. No framework and no build step — this has to
  // open from a file:// URL with nothing else running. Absent in bare mode,
  // where there is no toggle to bind to.
  var toggle = document.getElementById("view-toggle");
  if (toggle) toggle.addEventListener("click", function () {
    var spreads = document.body.dataset.view === "spreads";
    document.body.dataset.view = spreads ? "pages" : "spreads";
    this.textContent = spreads ? "Spreads" : "Single pages";
  });
  // B534's drill-in: tell whoever is embedding this (the composer, in an
  // iframe) which spread was tapped. Posted rather than navigated, because
  // this document has no idea it is inside one — opened straight from a
  // folder, as the CLI leaves it, nothing is listening and this is a no-op.
  //
  // Not in the reading view. That document is the same string with one class
  // added, and a tap in it must not swap the level underneath the reader —
  // which used to be guaranteed by pointer-events:none on the figure alone.
  // B1421 gives a page its taps back on a phone so it can be pinched, so the
  // guarantee moves here, where it is stronger: the listener is never bound.
  var READING = document.body.classList.contains("read");
  var DRILLABLE = ["day", "photos"];
  if (!READING) document.querySelectorAll("figure[data-kind]").forEach(function (fig) {
    var kind = fig.dataset.kind;
    if (DRILLABLE.indexOf(kind) === -1) return;
    fig.classList.add("drillable");
    // B1926: a drillable spread is a real control, not a click handler on a
    // figure — reachable by Tab, named for what it opens, activated by Enter
    // and Space the way any button is.
    fig.setAttribute("role", "button");
    fig.tabIndex = 0;
    if (fig.dataset.name) fig.setAttribute("aria-label", fig.dataset.name);
    var open = function () {
      parent.postMessage(
        { source: "fernscout-photobook-preview", kind: kind, date: fig.dataset.date || null },
        "*",
      );
    };
    fig.addEventListener("click", open);
    fig.addEventListener("keydown", function (e) {
      if (e.key !== "Enter" && e.key !== " " && e.key !== "Spacebar") return;
      e.preventDefault();
      open();
    });
  });

  // Pinch and double-tap one page — B1421.
  //
  // A phone shows one page at a time and it is still a 21 cm object at about
  // 390px, so the last look before paying for print needs a way in closer.
  // The book is an iframe, and no browser zooms an iframe's contents on their
  // own — a pinch inside one scales the whole dialog, Order button and all —
  // so the gesture is handled here or not at all.
  //
  // Bound in the reading document only; at wider widths the CSS above leaves
  // pointer-events:none in place and none of this can fire, which is the
  // intended shape rather than an accident: a desktop spread is already large.
  if (READING) document.querySelectorAll("figure.page").forEach(function (fig) {
    var layer = fig.querySelector(".zoom");
    if (!layer) return;
    var MAX = 3, scale = 1, tx = 0, ty = 0, pts = {}, n = 0, start = null, lastTap = 0;

    function apply() {
      // Panning is clamped to the sheet, so a zoomed page cannot be dragged
      // off its own paper and left showing the ground behind it.
      var lim = (fig.getBoundingClientRect().width * (scale - 1)) / 2;
      tx = Math.max(-lim, Math.min(lim, tx));
      ty = Math.max(-lim, Math.min(lim, ty));
      layer.style.transform = scale === 1 ? "" : "translate(" + tx + "px," + ty + "px) scale(" + scale + ")";
    }

    function spanOfTwo() {
      var a = null, b = null;
      for (var id in pts) { if (!a) a = pts[id]; else if (!b) b = pts[id]; }
      return Math.sqrt(Math.pow(a.x - b.x, 2) + Math.pow(a.y - b.y, 2));
    }

    fig.addEventListener("pointerdown", function (e) {
      if (!pts[e.pointerId]) n++;
      pts[e.pointerId] = { x: e.clientX, y: e.clientY };
      if (n === 2) start = { d: spanOfTwo(), s: scale };
      else if (n === 1 && scale > 1) {
        fig.setPointerCapture(e.pointerId);
        start = { x: e.clientX, y: e.clientY, tx: tx, ty: ty };
      }
    });

    fig.addEventListener("pointermove", function (e) {
      if (!pts[e.pointerId]) return;
      pts[e.pointerId] = { x: e.clientX, y: e.clientY };
      if (n === 2 && start) {
        e.preventDefault();
        scale = Math.max(1, Math.min(MAX, start.s * (spanOfTwo() / start.d)));
        apply();
      } else if (n === 1 && scale > 1 && start && start.tx !== undefined) {
        e.preventDefault();
        tx = start.tx + (e.clientX - start.x);
        ty = start.ty + (e.clientY - start.y);
        apply();
      }
    });

    function release(e) {
      if (pts[e.pointerId]) { delete pts[e.pointerId]; n--; }
      if (n < 2) start = null;
      // Anything within a hair of life size goes back to exactly life size,
      // so a page is never left a per cent off and slightly soft.
      if (scale <= 1.02) { scale = 1; tx = ty = 0; apply(); }
    }
    fig.addEventListener("pointerup", release);
    fig.addEventListener("pointercancel", release);

    // The same gesture on a phone and on a trackpad, and the way back out.
    // Zooms toward the tap rather than the middle, because what somebody
    // wants a closer look at is rarely in the centre of the page.
    fig.addEventListener("click", function (e) {
      var gap = e.timeStamp - lastTap;
      lastTap = e.timeStamp;
      if (gap >= 350) return;
      // A tap that has been acted on is not half of the next pair, or three
      // taps in a row zoom in and straight back out again.
      lastTap = 0;
      if (scale > 1) { scale = 1; tx = ty = 0; }
      else {
        var box = fig.getBoundingClientRect();
        scale = 2.5;
        tx = (box.left + box.width / 2 - e.clientX) * (scale - 1);
        ty = (box.top + box.height / 2 - e.clientY) * (scale - 1);
      }
      apply();
    });
  });
</script>
</body></html>
`);
}
