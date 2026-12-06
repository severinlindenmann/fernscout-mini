/**
 * Free layout: the helper places every element of every page itself.
 *
 * The planned layouts (title styles, day pages, photo grids) come from
 * Fernscout, which had to ship one look to everybody. A book made by an agent
 * does not need that: a design may carry its own `layout`, and then each page
 * is exactly the photos, words, colour fields, lines and maps the agent put
 * there. What stays fixed is the part Gelato checks: the trim and bleed of
 * every page, the page count (padded with blank pages to the product's rule),
 * the cover sheet with its real spine and wrap, the two end leaves and the
 * PDF settings. `planBook` turns a layout into ordinary book pages ("free"),
 * so the renderer, the preview, the price and the order check all see one book.
 *
 * Coordinates are millimetres from the top-left corner of the trimmed page (or
 * of a cover panel), x to the right, y down — the way a designer measures.
 * An element may run past the trim into the bleed; anything past the bleed is
 * cut off.
 */
import { measure, toWinAnsi, wrap, type FontWeight } from "./text.ts";
import { PdfBuilder, type FontName, type JpegImage, type Page } from "./pdf.ts";
import { mm } from "./postcardSpec.ts";
import { countryPaths, toPdfPath } from "./worldland.ts";
import type { BookSpec } from "./spec.ts";

export type FreeColor = string;
export type FreeBox = { x: number; y: number; w: number; h: number };
export type FreeFont = "regular" | "bold" | "italic";

export type FreeElement =
  | ({ type: "photo"; file: string; focal?: { x: number; y: number }; zoom?: number; shape?: "rect" | "circle" } & FreeBox)
  | {
      type: "text";
      text: string;
      x: number;
      y: number;
      w: number;
      /** Points. */
      size: number;
      font?: FreeFont;
      color?: FreeColor;
      align?: "left" | "center" | "right";
      /** Line height as a multiple of the size. */
      leading?: number;
      /** Upper case, with letter spacing 0.15 unless `tracking` says otherwise. */
      caps?: boolean;
      /** Letter spacing as a share of the size (0.1 = a tenth of an em), -0.05 to 1. */
      tracking?: number;
      /** A line from where the last line of text really ends to x = `to` mm (a menu leader), at the text's middle. */
      leader?: { to: number; color?: FreeColor; width?: number; dash?: [number, number]; gap?: number };
    }
  | ({ type: "rect"; color?: FreeColor; stroke?: FreeColor; strokeWidth?: number } & FreeBox)
  | { type: "line"; x1: number; y1: number; x2: number; y2: number; width?: number; color?: FreeColor; dash?: [number, number] }
  | ({
      type: "map";
      /** The route line and stops. */
      color?: FreeColor;
      /** Fill of the country shapes the trip touches (ISO-2 codes in `countries`), when given. */
      land?: FreeColor;
      countries?: string[];
      /** Background of the map box; none leaves the page showing. */
      background?: FreeColor;
      dots?: boolean;
      labels?: boolean;
      labelSize?: number;
      labelColor?: FreeColor;
      /** Points. */
      lineWidth?: number;
      /** Stops (by their place name) drawn as a larger marker, e.g. the day's own stop. */
      highlight?: string[];
      highlightColor?: FreeColor;
      /** Place name -> the words printed for it ("Balaton-felvidéki Nemzeti Park" -> "Balaton"); "" hides that label. */
      rename?: Record<string, string>;
    } & FreeBox);

export type FreePage = { background?: FreeColor; elements: FreeElement[] };
export type FreeCover = {
  background?: FreeColor;
  front: FreeElement[];
  back: FreeElement[];
  /** The spine: a ground, its words (set on their side), and any elements in spine mm (x across the spine, y down its length). */
  spine?: { text?: string; color?: FreeColor; background?: FreeColor; size?: number; elements?: FreeElement[] };
};
export type FreeLayout = { pages: FreePage[]; cover: FreeCover };

/** A stop on the trip, for map elements. */
export type FreeStop = { lat: number; lng: number; label: string };

type Rgb = { r: number; g: number; b: number };
const PT_MM = 0.352778;
const HEX = /^#[0-9a-fA-F]{6}$/;

export function rgb(color: FreeColor | undefined, fallback: Rgb): Rgb {
  if (!color || !HEX.test(color)) return fallback;
  const n = (i: number) => Math.round((parseInt(color.slice(i, i + 2), 16) / 255) * 1000) / 1000;
  return { r: n(1), g: n(3), b: n(5) };
}

// ---------------------------------------------------------------------------
// Checks: one plain sentence per problem, naming the page and the element.
// ---------------------------------------------------------------------------

const num = (v: unknown) => typeof v === "number" && Number.isFinite(v);
const isDash = (v: unknown) => Array.isArray(v) && v.length === 2 && v.every((n) => num(n) && n >= 0) && (v[0] as number) > 0;
const MAX_PAGES = 200;

function checkElement(e: unknown, where: string, photos: ReadonlySet<string>, limit: { w: number; h: number }): string[] {
  if (!e || typeof e !== "object") return [`${where}: not an element`];
  const el = e as Record<string, unknown>;
  const out: string[] = [];
  const box = () => {
    for (const k of ["x", "y", "w", "h"]) if (!num(el[k])) out.push(`${where}: ${k} must be a number of millimetres`);
    if (num(el.w) && (el.w as number) <= 0) out.push(`${where}: w must be more than 0`);
    if (num(el.h) && (el.h as number) <= 0) out.push(`${where}: h must be more than 0`);
    if (num(el.x) && num(el.w) && ((el.x as number) > limit.w || (el.x as number) + (el.w as number) < 0)) out.push(`${where}: lies off the page`);
    if (num(el.y) && num(el.h) && ((el.y as number) > limit.h || (el.y as number) + (el.h as number) < 0)) out.push(`${where}: lies off the page`);
  };
  const color = (k: string, required = false) => {
    if (el[k] === undefined && !required) return;
    if (typeof el[k] !== "string" || !HEX.test(el[k] as string)) out.push(`${where}: ${k} is a colour like "#1b2129"`);
  };
  switch (el.type) {
    case "photo":
      box();
      if (typeof el.file !== "string" || !photos.has(el.file)) out.push(`${where}: photo ${JSON.stringify(el.file)} is not in this book's folder`);
      if (el.focal !== undefined) {
        const f = el.focal as Record<string, unknown>;
        if (!f || !num(f.x) || !num(f.y) || (f.x as number) < 0 || (f.x as number) > 1 || (f.y as number) < 0 || (f.y as number) > 1) {
          out.push(`${where}: focal is {x, y} between 0 and 1`);
        }
      }
      if (el.zoom !== undefined && (!num(el.zoom) || (el.zoom as number) < 1 || (el.zoom as number) > 4)) out.push(`${where}: zoom is between 1 and 4`);
      if (el.shape !== undefined && el.shape !== "rect" && el.shape !== "circle") out.push(`${where}: shape is rect or circle`);
      break;
    case "text":
      for (const k of ["x", "y", "w"]) if (!num(el[k])) out.push(`${where}: ${k} must be a number of millimetres`);
      if (typeof el.text !== "string" || !el.text.trim()) out.push(`${where}: text is empty`);
      if (!num(el.size) || (el.size as number) < 5 || (el.size as number) > 300) out.push(`${where}: size is points, 5 to 300 (under 6 pt is hard to read in print)`);
      if (el.font !== undefined && !["regular", "bold", "italic"].includes(el.font as string)) out.push(`${where}: font is regular, bold or italic`);
      if (el.align !== undefined && !["left", "center", "right"].includes(el.align as string)) out.push(`${where}: align is left, center or right`);
      if (el.leading !== undefined && (!num(el.leading) || (el.leading as number) < 0.8 || (el.leading as number) > 3)) out.push(`${where}: leading is 0.8 to 3`);
      if (el.tracking !== undefined && (!num(el.tracking) || (el.tracking as number) < -0.05 || (el.tracking as number) > 1)) out.push(`${where}: tracking is -0.05 to 1`);
      if (el.leader !== undefined) {
        const l = el.leader as Record<string, unknown>;
        if (!l || !num(l.to)) out.push(`${where}: leader is {to: x in mm, color?, width?, dash?: [on, off] mm, gap?}`);
        else if (l.dash !== undefined && !isDash(l.dash)) out.push(`${where}: leader.dash is [on, off] in mm`);
        else if (l.color !== undefined && (typeof l.color !== "string" || !HEX.test(l.color))) out.push(`${where}: leader.color is a colour`);
      }
      color("color");
      break;
    case "rect":
      box();
      color("color");
      color("stroke");
      if (el.color === undefined && el.stroke === undefined) out.push(`${where}: a rect needs a color (fill) or a stroke`);
      if (el.strokeWidth !== undefined && (!num(el.strokeWidth) || (el.strokeWidth as number) <= 0 || (el.strokeWidth as number) > 20)) out.push(`${where}: strokeWidth is points, up to 20`);
      break;
    case "line":
      for (const k of ["x1", "y1", "x2", "y2"]) if (!num(el[k])) out.push(`${where}: ${k} must be a number of millimetres`);
      if (el.width !== undefined && (!num(el.width) || (el.width as number) <= 0 || (el.width as number) > 20)) out.push(`${where}: width is points, up to 20`);
      if (el.dash !== undefined && !isDash(el.dash)) out.push(`${where}: dash is [on, off] in mm`);
      color("color");
      break;
    case "map":
      box();
      for (const k of ["color", "land", "background", "labelColor"]) color(k);
      if (el.highlight !== undefined && (!Array.isArray(el.highlight) || el.highlight.some((h) => typeof h !== "string"))) out.push(`${where}: highlight is a list of place names`);
      if (el.rename !== undefined && (typeof el.rename !== "object" || Object.values(el.rename as object).some((v) => typeof v !== "string"))) out.push(`${where}: rename is {"place name": "printed name"}`);
      color("highlightColor");
      if (el.countries !== undefined && (!Array.isArray(el.countries) || el.countries.some((c) => typeof c !== "string" || !/^[A-Z]{2}$/.test(c)))) {
        out.push(`${where}: countries is a list of ISO codes like ["HU"]`);
      }
      break;
    default:
      out.push(`${where}: type is photo, text, rect, line or map`);
  }
  return out;
}

/**
 * Problems with a layout for this book: every page and cover element checked,
 * photos looked up in the folder. Empty when it can print.
 */
export function checkLayout(layout: unknown, spec: BookSpec, photos: ReadonlySet<string>): string[] {
  if (!layout || typeof layout !== "object") return ["layout: an object with pages and cover"];
  const l = layout as Record<string, unknown>;
  const out: string[] = [];
  const page = { w: spec.size.trimWidthMm, h: spec.size.trimHeightMm };
  if (!Array.isArray(l.pages) || l.pages.length === 0) out.push("layout.pages: a list of pages");
  else if (l.pages.length > MAX_PAGES) out.push(`layout.pages: at most ${MAX_PAGES} pages`);
  else {
    l.pages.forEach((p, i) => {
      const pg = p as Record<string, unknown>;
      if (!pg || !Array.isArray(pg.elements)) return out.push(`page ${i + 1}: elements is a list`);
      if (pg.background !== undefined && (typeof pg.background !== "string" || !HEX.test(pg.background))) out.push(`page ${i + 1}: background is a colour like "#f6efe4"`);
      pg.elements.forEach((e, j) => out.push(...checkElement(e, `page ${i + 1}, element ${j + 1}`, photos, page)));
    });
  }
  const c = l.cover as Record<string, unknown> | undefined;
  if (!c || typeof c !== "object") out.push("layout.cover: front and back element lists");
  else {
    for (const side of ["front", "back"] as const) {
      if (!Array.isArray(c[side])) out.push(`cover.${side}: a list of elements`);
      else (c[side] as unknown[]).forEach((e, j) => out.push(...checkElement(e, `cover ${side}, element ${j + 1}`, photos, page)));
    }
    if (c.background !== undefined && (typeof c.background !== "string" || !HEX.test(c.background))) out.push(`cover: background is a colour like "#1b2129"`);
    const s = c.spine as Record<string, unknown> | undefined;
    if (s !== undefined) {
      if (typeof s !== "object") out.push("cover.spine: {text, color, background, size}");
      else {
        for (const k of ["color", "background"]) if (s[k] !== undefined && (typeof s[k] !== "string" || !HEX.test(s[k] as string))) out.push(`cover.spine: ${k} is a colour`);
        if (s.text !== undefined && typeof s.text !== "string") out.push("cover.spine: text is words");
        if (s.elements !== undefined) {
          if (!Array.isArray(s.elements)) out.push("cover.spine: elements is a list");
          else s.elements.forEach((e, j) => out.push(...checkElement(e, `cover spine, element ${j + 1}`, photos, { w: 40, h: page.h })));
        }
      }
    }
  }
  return out;
}

/** Every photo a layout prints, with the widest size it prints at (mm), for print-ready images. */
export function layoutPhotoSizes(pages: readonly FreePage[], cover: FreeCover | undefined): Map<string, number> {
  const out = new Map<string, number>();
  const note = (els: readonly FreeElement[]) => {
    for (const e of els) {
      if (e.type !== "photo") continue;
      const size = Math.max(e.w, e.h) * (e.zoom ?? 1);
      out.set(e.file, Math.max(out.get(e.file) ?? 0, size));
    }
  };
  for (const p of pages) note(p.elements);
  if (cover) {
    note(cover.front);
    note(cover.back);
    note(cover.spine?.elements ?? []);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Drawing. `origin` maps designer millimetres (top-left, y down) of a panel
// to PDF points; `clip` is the area (in the same designer mm) nothing may
// pass — the bleed of the page or panel.
// ---------------------------------------------------------------------------

export type FreeSurface = {
  page: Page;
  /** Designer mm → PDF points. */
  px: (xMm: number) => number;
  py: (yMm: number) => number;
  clip: FreeBox;
  images: Map<string, JpegImage | null>;
  stops: readonly FreeStop[];
};

const FONT: Record<FreeFont, FontName> = { regular: "F1", bold: "F2", italic: "F3" };
const WEIGHT: Record<FreeFont, FontWeight> = { regular: "regular", bold: "bold", italic: "regular" };
const INK: Rgb = { r: 0.106, g: 0.129, b: 0.161 };
const ACCENT: Rgb = { r: 0.62, g: 0.42, b: 0.12 };

function intersect(a: FreeBox, b: FreeBox): FreeBox | null {
  const x = Math.max(a.x, b.x);
  const y = Math.max(a.y, b.y);
  const w = Math.min(a.x + a.w, b.x + b.w) - x;
  const h = Math.min(a.y + a.h, b.y + b.h) - y;
  return w > 0 && h > 0 ? { x, y, w, h } : null;
}

/** A designer box as a PDF rectangle (bottom-left origin). */
function pdfRect(s: FreeSurface, b: FreeBox) {
  const x0 = s.px(b.x);
  const y0 = s.py(b.y + b.h);
  return { x: x0, y: y0, width: s.px(b.x + b.w) - x0, height: s.py(b.y) - y0 };
}

/** The image rectangle that fills `box` (cover crop), keeping `focal` as close to its place as the crop allows. */
export function coverCrop(imgW: number, imgH: number, box: FreeBox, focal = { x: 0.5, y: 0.5 }, zoom = 1): FreeBox {
  const scale = Math.max(box.w / imgW, box.h / imgH) * zoom;
  const w = imgW * scale;
  const h = imgH * scale;
  const x = Math.min(box.x, Math.max(box.x + box.w - w, box.x + box.w / 2 - focal.x * w));
  const y = Math.min(box.y, Math.max(box.y + box.h - h, box.y + box.h / 2 - focal.y * h));
  return { x, y, w, h };
}

function drawPhotoEl(s: FreeSurface, e: Extract<FreeElement, { type: "photo" }>) {
  const clip = intersect(e, s.clip);
  if (!clip) return;
  const image = s.images.get(e.file);
  if (!image) {
    const r = pdfRect(s, clip);
    PdfBuilder.drawRect(s.page, r.x, r.y, r.width, r.height, { r: 0.93, g: 0.93, b: 0.93 });
    return;
  }
  const draw = coverCrop(image.width, image.height, e, e.focal, e.zoom);
  if (e.shape === "circle") {
    // An ellipse in the box (a circle in a square box) as the clip, then the photo as usual inside it.
    const r = pdfRect(s, e);
    const [cx, cy, rx, ry] = [r.x + r.width / 2, r.y + r.height / 2, r.width / 2, r.height / 2];
    const k = 0.5523;
    const f = (n: number) => n.toFixed(3);
    s.page.operations.push(
      `q ${f(cx + rx)} ${f(cy)} m ${f(cx + rx)} ${f(cy + ry * k)} ${f(cx + rx * k)} ${f(cy + ry)} ${f(cx)} ${f(cy + ry)} c ` +
        `${f(cx - rx * k)} ${f(cy + ry)} ${f(cx - rx)} ${f(cy + ry * k)} ${f(cx - rx)} ${f(cy)} c ` +
        `${f(cx - rx)} ${f(cy - ry * k)} ${f(cx - rx * k)} ${f(cy - ry)} ${f(cx)} ${f(cy - ry)} c ` +
        `${f(cx + rx * k)} ${f(cy - ry)} ${f(cx + rx)} ${f(cy - ry * k)} ${f(cx + rx)} ${f(cy)} c h W n`,
    );
    PdfBuilder.drawImageClipped(s.page, image, pdfRect(s, clip), pdfRect(s, draw));
    s.page.operations.push("Q");
    return;
  }
  PdfBuilder.drawImageClipped(s.page, image, pdfRect(s, clip), pdfRect(s, draw));
}

/** Width of a line in points with `track` points after every character but the last. */
function trackedWidth(line: string, size: number, weight: FontWeight, track: number): number {
  return measure(line, size, weight) + track * Math.max(line.length - 1, 0);
}

/** Lines that fit `maxPt`, word by word, counting the letter spacing; word gaps are kept. */
function wrapTracked(text: string, size: number, maxPt: number, weight: FontWeight, track: number): string[] {
  if (!track) return wrap(text, size, maxPt, weight);
  const lines: string[] = [];
  for (const paragraph of text.split(/\n/)) {
    let line = "";
    for (const word of paragraph.split(/\s+/).filter(Boolean)) {
      const candidate = line ? `${line} ${word}` : word;
      if (!line || trackedWidth(candidate, size, weight, track) <= maxPt) line = candidate;
      else {
        lines.push(line);
        line = word;
      }
    }
    lines.push(line);
  }
  return lines;
}

/** Letter spacing in points for a text element. */
export function trackingPt(e: Extract<FreeElement, { type: "text" }>): number {
  return (e.tracking ?? (e.caps ? 0.15 : 0)) * e.size;
}

export type TextLayout = {
  lines: { text: string; x: number; baseline: number; w: number }[];
  /** The ink box the text really takes, in designer mm. */
  box: FreeBox;
  /** Where the leader starts and ends, when the text has one. */
  leader?: { x1: number; x2: number; y: number };
};

/** Where every line of a text element goes and how much room it really takes — the renderer, the preview and the lint all use this. */
export function layoutText(e: Extract<FreeElement, { type: "text" }>): TextLayout {
  const font = e.font ?? "regular";
  const value = e.caps ? e.text.toUpperCase() : e.text;
  const track = trackingPt(e);
  const lineMm = e.size * PT_MM * (e.leading ?? 1.3);
  const capMm = e.size * PT_MM * 0.78;
  const lines: TextLayout["lines"] = [];
  let baseline = e.y + capMm;
  for (const line of wrapTracked(value, e.size, e.w / PT_MM, WEIGHT[font], track)) {
    const w = trackedWidth(line, e.size, WEIGHT[font], track) * PT_MM;
    const x = e.align === "center" ? e.x + (e.w - w) / 2 : e.align === "right" ? e.x + e.w - w : e.x;
    lines.push({ text: line, x, baseline, w });
    baseline += lineMm;
  }
  const shown = lines.filter((l) => l.text);
  const left = shown.length ? Math.min(...shown.map((l) => l.x)) : e.x;
  const right = shown.length ? Math.max(...shown.map((l) => l.x + l.w)) : e.x;
  // Below the last baseline only as deep as its letters go: g, j, p, q, y and commas descend; digits and capitals do not.
  const lastText = lines.length ? lines[lines.length - 1].text : "";
  const descent = e.size * PT_MM * (/[gjpqyQ,;()\[\]]/.test(lastText) ? 0.22 : 0.02);
  const box = { x: left, y: e.y, w: right - left, h: lines.length ? lines[lines.length - 1].baseline + descent - e.y : 0 };
  let leader: TextLayout["leader"];
  const last = lines[lines.length - 1];
  if (e.leader && last) {
    const x1 = last.x + last.w + (e.leader.gap ?? 1.5);
    if (e.leader.to > x1) leader = { x1, x2: e.leader.to, y: last.baseline - e.size * PT_MM * 0.3 };
  }
  return { lines, box, leader };
}

function dashOp(dash: [number, number] | undefined): string {
  return dash ? `[${mm(dash[0]).toFixed(2)} ${mm(dash[1]).toFixed(2)}] 0 d ` : "";
}

function drawLineMm(s: FreeSurface, x1: number, y1: number, x2: number, y2: number, width: number, color: Rgb, dash?: [number, number]) {
  s.page.operations.push(
    `q ${color.r} ${color.g} ${color.b} RG ${width.toFixed(3)} w ${dashOp(dash)}` +
      `${s.px(x1).toFixed(3)} ${s.py(y1).toFixed(3)} m ${s.px(x2).toFixed(3)} ${s.py(y2).toFixed(3)} l S Q`,
  );
}

function drawTextEl(s: FreeSurface, e: Extract<FreeElement, { type: "text" }>) {
  const font = e.font ?? "regular";
  const color = rgb(e.color, INK);
  const track = trackingPt(e);
  const laid = layoutText(e);
  for (const line of laid.lines) {
    if (line.text) PdfBuilder.drawText(s.page, toWinAnsi(line.text), s.px(line.x), s.py(line.baseline), e.size, color, FONT[font], track);
  }
  if (laid.leader && e.leader) {
    drawLineMm(s, laid.leader.x1, laid.leader.y, laid.leader.x2, laid.leader.y, e.leader.width ?? 0.4, rgb(e.leader.color ?? e.color, INK), e.leader.dash);
  }
}

/**
 * Where a map element puts the trip: the stops and the countries named, in the
 * 1000x500 equirectangular space of worldCountries.json, widened by
 * cos(latitude) so a country keeps its shape, fitted into the box with a
 * margin. Shared by the PDF and the HTML preview so both show the same map.
 */
export function mapGeometry(e: Extract<FreeElement, { type: "map" }>, stops: readonly FreeStop[]) {
  const toSpace = (lat: number, lng: number): [number, number] => [((lng + 180) / 360) * 1000, ((90 - lat) / 180) * 500];
  const shapes = e.countries?.length ? countryPaths().filter((c) => e.countries!.includes(c.code)) : [];
  const xs: number[] = [];
  const ys: number[] = [];
  for (const stop of stops) {
    const [x, y] = toSpace(stop.lat, stop.lng);
    xs.push(x);
    ys.push(y);
  }
  for (const c of shapes) {
    for (const m of c.d.matchAll(/(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)/g)) {
      xs.push(Number(m[1]));
      ys.push(Number(m[2]));
    }
  }
  if (!xs.length) return null;
  const midLat = 90 - ((Math.min(...ys) + Math.max(...ys)) / 2 / 500) * 180;
  const stretch = Math.cos((midLat * Math.PI) / 180) || 1;
  const minX = Math.min(...xs);
  const minY = Math.min(...ys);
  const spanX = Math.max((Math.max(...xs) - minX) * stretch, 0.05);
  const spanY = Math.max(Math.max(...ys) - minY, 0.05);
  const pad = Math.min(e.w, e.h) * 0.1;
  const k = Math.min((e.w - pad * 2) / spanX, (e.h - pad * 2) / spanY);
  const offX = e.x + (e.w - spanX * k) / 2;
  const offY = e.y + (e.h - spanY * k) / 2;
  /** Map space → designer mm. */
  const toMm = (x: number, y: number): [number, number] => [offX + (x - minX) * stretch * k, offY + (y - minY) * k];
  const points = stops.map((p) => toMm(...toSpace(p.lat, p.lng)));
  // Which stops get a label: each name once, and none closer than two label
  // heights to one already placed (close stops would print on top of each other).
  const gap = (e.labelSize ?? 7) * PT_MM * 2;
  const labelled: number[] = [];
  const names = new Set<string>();
  const nameOf = (i: number) => e.rename?.[stops[i].label] ?? stops[i].label;
  // Highlighted stops are labelled first, so a neighbour never takes their place.
  const order = stops.map((_s, i) => i).sort((a, b) => Number(e.highlight?.includes(stops[b].label) ?? 0) - Number(e.highlight?.includes(stops[a].label) ?? 0));
  for (const i of order) {
    const name = nameOf(i);
    if (!name || names.has(name)) continue;
    if (labelled.some((j) => Math.hypot(points[j][0] - points[i][0], points[j][1] - points[i][1]) < gap)) continue;
    names.add(name);
    labelled.push(i);
  }
  const highlighted = stops.map((_s, i) => i).filter((i) => e.highlight?.includes(stops[i].label));
  return { shapes, toMm, points, labelled, nameOf, highlighted };
}

function drawMapEl(s: FreeSurface, e: Extract<FreeElement, { type: "map" }>) {
  const clip = intersect(e, s.clip);
  if (!clip) return;
  const r = pdfRect(s, clip);
  if (e.background) PdfBuilder.drawRect(s.page, r.x, r.y, r.width, r.height, rgb(e.background, INK));
  const geo = mapGeometry(e, s.stops);
  if (!geo) return;
  const toPt = (x: number, y: number): [number, number] => {
    const [a, b] = geo.toMm(x, y);
    return [s.px(a), s.py(b)];
  };

  PdfBuilder.pushClip(s.page, r.x, r.y, r.width, r.height);
  const land = rgb(e.land, { r: 0.85, g: 0.8, b: 0.7 });
  for (const c of geo.shapes) PdfBuilder.drawPath(s.page, toPdfPath(c.d, toPt), { fill: land });
  const line = rgb(e.color, ACCENT);
  const width = e.lineWidth ?? 1.2;
  const pts = geo.points.map(([x, y]) => [s.px(x), s.py(y)] as [number, number]);
  for (let i = 1; i < pts.length; i++) PdfBuilder.drawLine(s.page, pts[i - 1][0], pts[i - 1][1], pts[i][0], pts[i][1], width, line);
  if (e.dots !== false) for (const [x, y] of pts) PdfBuilder.drawCircle(s.page, x, y, width * 1.8, line);
  if (e.labels) {
    const size = e.labelSize ?? 7;
    const color = rgb(e.labelColor, INK);
    for (const i of geo.labelled) {
      PdfBuilder.drawText(s.page, toWinAnsi(geo.nameOf(i)), pts[i][0] + width * 3, pts[i][1] - size * 0.3, size, color, "F1");
    }
  }
  for (const i of geo.highlighted) PdfBuilder.drawCircle(s.page, pts[i][0], pts[i][1], width * 4, rgb(e.highlightColor, line));
  PdfBuilder.popClip(s.page);
}

export function drawFreeElements(s: FreeSurface, elements: readonly FreeElement[]) {
  for (const e of elements) {
    switch (e.type) {
      case "photo":
        drawPhotoEl(s, e);
        break;
      case "text":
        drawTextEl(s, e);
        break;
      case "rect": {
        const b = intersect(e, s.clip);
        if (b) {
          const r = pdfRect(s, b);
          if (e.color) PdfBuilder.drawRect(s.page, r.x, r.y, r.width, r.height, rgb(e.color, INK));
          if (e.stroke) {
            // Inset by half the line, so the outline sits inside the box like a border.
            const half = (e.strokeWidth ?? 0.6) / 2;
            PdfBuilder.drawPath(s.page, `${(r.x + half).toFixed(3)} ${(r.y + half).toFixed(3)} ${(r.width - 2 * half).toFixed(3)} ${(r.height - 2 * half).toFixed(3)} re`, {
              stroke: rgb(e.stroke, INK),
              lineWidth: e.strokeWidth ?? 0.6,
            });
          }
        }
        break;
      }
      case "line":
        drawLineMm(s, e.x1, e.y1, e.x2, e.y2, e.width ?? 0.6, rgb(e.color, INK), e.dash);
        break;
      case "map":
        drawMapEl(s, e);
        break;
    }
  }
}

/** A designer-mm surface for an interior page: origin at the trim's top-left. */
export function pageSurface(page: Page, spec: BookSpec, images: Map<string, JpegImage | null>, stops: readonly FreeStop[]): FreeSurface {
  const b = spec.bleedMm;
  const h = spec.size.trimHeightMm;
  return {
    page,
    px: (x) => mm(b + x),
    py: (y) => mm(b + h - y),
    clip: { x: -b, y: -b, w: spec.size.trimWidthMm + 2 * b, h: h + 2 * b },
    images,
    stops,
  };
}

// ---------------------------------------------------------------------------
// HTML, for the preview and the editor: the same elements as absolutely
// placed boxes in a container that is `frame` millimetres wide and high, with
// designer (0, 0) at `origin` inside it.
// ---------------------------------------------------------------------------

let clipSeq = 0;
const esc = (v: string) => v.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

export function freeHtml(
  elements: readonly FreeElement[],
  frame: { w: number; h: number; originX: number; originY: number },
  stops: readonly FreeStop[],
  srcOf: (file: string) => string,
  background?: FreeColor,
): string {
  const pctX = (v: number) => `${(((v + frame.originX) / frame.w) * 100).toFixed(3)}%`;
  const pctY = (v: number) => `${(((v + frame.originY) / frame.h) * 100).toFixed(3)}%`;
  const len = (v: number, of: number) => `${((v / of) * 100).toFixed(3)}%`;
  const box = (b: FreeBox) => `left:${pctX(b.x)};top:${pctY(b.y)};width:${len(b.w, frame.w)};height:${len(b.h, frame.h)}`;
  const font = (pt: number) => `font-size:${((pt * PT_MM) / frame.h * 100).toFixed(3)}cqh`;
  const parts: string[] = [];
  if (background && HEX.test(background)) parts.push(`<div style="position:absolute;inset:0;background:${background}"></div>`);
  for (const e of elements) {
    switch (e.type) {
      case "photo": {
        const f = e.focal ?? { x: 0.5, y: 0.5 };
        const zoom = e.zoom ?? 1;
        parts.push(
          `<div style="position:absolute;overflow:hidden;${box(e)}${e.shape === "circle" ? ";border-radius:50%" : ""}"><img src="${esc(srcOf(e.file))}" alt="" ` +
            `style="position:absolute;inset:0;width:100%;height:100%;object-fit:cover;object-position:${f.x * 100}% ${f.y * 100}%;` +
            `transform:scale(${zoom});transform-origin:${f.x * 100}% ${f.y * 100}%"></div>`,
        );
        break;
      }
      case "text": {
        // The engine's own line breaks and positions, so the preview breaks exactly where the PDF does.
        const weight = e.font === "bold" ? "font-weight:700;" : e.font === "italic" ? "font-style:italic;" : "";
        const spacing = `letter-spacing:${e.tracking ?? (e.caps ? 0.15 : 0)}em;`;
        const color = e.color && HEX.test(e.color) ? e.color : "#1b2129";
        const laid = layoutText(e);
        for (const line of laid.lines) {
          if (!line.text) continue;
          parts.push(
            `<div style="position:absolute;left:${pctX(line.x)};top:${pctY(line.baseline - e.size * PT_MM * 0.78)};${font(e.size)};` +
              `line-height:1;color:${color};${weight}${spacing}font-family:'Liberation Sans',Arial,sans-serif;white-space:nowrap">${esc(line.text)}</div>`,
          );
        }
        if (laid.leader && e.leader) {
          const l = laid.leader;
          const dash = e.leader.dash ? ` stroke-dasharray="${e.leader.dash.join(" ")}"` : "";
          parts.push(
            `<svg style="position:absolute;inset:0;width:100%;height:100%;overflow:visible" viewBox="0 0 ${frame.w} ${frame.h}" preserveAspectRatio="none">` +
              `<line x1="${l.x1 + frame.originX}" y1="${l.y + frame.originY}" x2="${l.x2 + frame.originX}" y2="${l.y + frame.originY}" ` +
              `stroke="${e.leader.color ?? color}" stroke-width="${(e.leader.width ?? 0.4) * PT_MM}"${dash}/></svg>`,
          );
        }
        break;
      }
      case "rect": {
        const fill = e.color && HEX.test(e.color) ? `background:${e.color};` : "";
        const border = e.stroke && HEX.test(e.stroke) ? `box-shadow:inset 0 0 0 ${(e.strokeWidth ?? 0.6) * PT_MM / frame.h * 100}cqh ${e.stroke};` : "";
        parts.push(`<div style="position:absolute;${box(e)};${fill}${border}"></div>`);
        break;
      }
      case "line":
        parts.push(
          `<svg style="position:absolute;inset:0;width:100%;height:100%;overflow:visible" viewBox="0 0 ${frame.w} ${frame.h}" preserveAspectRatio="none">` +
            `<line x1="${e.x1 + frame.originX}" y1="${e.y1 + frame.originY}" x2="${e.x2 + frame.originX}" y2="${e.y2 + frame.originY}" ` +
            `stroke="${e.color ?? "#1b2129"}" stroke-width="${(e.width ?? 0.6) * PT_MM}"${e.dash ? ` stroke-dasharray="${e.dash.join(" ")}"` : ""}/></svg>`,
        );
        break;
      case "map": {
        const geo = mapGeometry(e, stops);
        const svg: string[] = [];
        const clipId = `free-map-${++clipSeq}`;
        if (e.background) svg.push(`<rect x="${e.x + frame.originX}" y="${e.y + frame.originY}" width="${e.w}" height="${e.h}" fill="${e.background}"/>`);
        if (geo) {
          const at = (x: number, y: number) => {
            const [a, b] = geo.toMm(x, y);
            return `${(a + frame.originX).toFixed(2)},${(b + frame.originY).toFixed(2)}`;
          };
          for (const c of geo.shapes) {
            const d = c.d.replace(/(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)/g, (_m, x, y) => at(Number(x), Number(y)));
            svg.push(`<path d="${d}" fill="${e.land ?? "#d9ccb3"}"/>`);
          }
          const pts = geo.points.map(([x, y]) => `${(x + frame.originX).toFixed(2)},${(y + frame.originY).toFixed(2)}`);
          const width = (e.lineWidth ?? 1.2) * PT_MM;
          svg.push(`<polyline points="${pts.join(" ")}" fill="none" stroke="${e.color ?? "#9e6b1f"}" stroke-width="${width}"/>`);
          for (const i of geo.highlighted) svg.push(`<circle cx="${pts[i].split(",")[0]}" cy="${pts[i].split(",")[1]}" r="${width * 4}" fill="${e.highlightColor ?? e.color ?? "#9e6b1f"}"/>`);
          if (e.dots !== false) for (const p of pts) svg.push(`<circle cx="${p.split(",")[0]}" cy="${p.split(",")[1]}" r="${width * 1.8}" fill="${e.color ?? "#9e6b1f"}"/>`);
          if (e.labels) {
            geo.labelled.forEach((i) => {
              const stop = { label: geo.nameOf(i) };
              const [x, y] = pts[i].split(",").map(Number);
              svg.push(`<text x="${x + width * 3}" y="${y + (e.labelSize ?? 7) * PT_MM * 0.3}" font-size="${(e.labelSize ?? 7) * PT_MM}" fill="${e.labelColor ?? "#1b2129"}" font-family="Arial">${esc(stop.label)}</text>`);
            });
          }
        }
        parts.push(
          `<svg style="position:absolute;inset:0;width:100%;height:100%" viewBox="0 0 ${frame.w} ${frame.h}" preserveAspectRatio="none">` +
            `<clipPath id="${clipId}"><rect x="${e.x + frame.originX}" y="${e.y + frame.originY}" width="${e.w}" height="${e.h}"/></clipPath>` +
            `<g clip-path="url(#${clipId})">${svg.join("")}</g></svg>`,
        );
        break;
      }
    }
  }
  return parts.join("");
}

export { PT_MM };

// ---------------------------------------------------------------------------
// Lint: the visual problems a designer cannot see in the JSON, measured with
// the renderer's own text layout. Run it on every design before showing it.
// ---------------------------------------------------------------------------

export type LintIssue = { where: string; severity: "high" | "medium" | "low"; problem: string };

const SAFE_MM = 8;
const GUTTER_MM = 15;

function overlap(a: FreeBox, b: FreeBox): number {
  const r = intersect(a, b);
  return r ? Math.min(r.w, r.h) : 0;
}

function contains(outer: FreeBox, inner: FreeBox): boolean {
  return inner.x >= outer.x - 0.01 && inner.y >= outer.y - 0.01 && inner.x + inner.w <= outer.x + outer.w + 0.01 && inner.y + inner.h <= outer.y + outer.h + 0.01;
}

function label(e: FreeElement, i: number): string {
  const what = e.type === "text" ? `text "${e.text.length > 24 ? `${e.text.slice(0, 24)}...` : e.text}"` : e.type === "photo" ? `photo ${e.file.split("/").pop()}` : e.type;
  return `element ${i + 1} (${what})`;
}

/** One surface (a page or a cover panel): what overlaps, what leaves the safe area, what sits in the gutter. */
function lintSurface(
  elements: readonly FreeElement[],
  where: string,
  size: { w: number; h: number },
  inner: "left" | "right" | null,
): LintIssue[] {
  const out: LintIssue[] = [];
  const texts = elements.map((e, i) => (e.type === "text" ? { i, e, laid: layoutText(e) } : null)).filter((t): t is NonNullable<typeof t> => t !== null);
  for (const t of texts) {
    const at = `${where}, ${label(t.e, t.i)}`;
    const b = t.laid.box;
    if (b.w <= 0) continue;
    if (b.y + b.h > size.h || b.x < 0 || b.x + b.w > size.w || b.y < 0) out.push({ where: at, severity: "high", problem: `runs off the page (text box ${fmt(b)})` });
    else if (b.x < SAFE_MM || b.y < SAFE_MM || b.x + b.w > size.w - SAFE_MM || b.y + b.h > size.h - SAFE_MM) {
      out.push({ where: at, severity: "medium", problem: `closer than ${SAFE_MM} mm to the trim, may be cut (text box ${fmt(b)})` });
    }
    if (inner === "left" && b.x < GUTTER_MM) out.push({ where: at, severity: "medium", problem: `in the gutter: starts ${b.x.toFixed(1)} mm from the binding, keep ${GUTTER_MM} mm` });
    if (inner === "right" && b.x + b.w > size.w - GUTTER_MM) out.push({ where: at, severity: "medium", problem: `in the gutter: ends ${(size.w - b.x - b.w).toFixed(1)} mm from the binding, keep ${GUTTER_MM} mm` });
    if (t.e.leader && !t.laid.leader) out.push({ where: at, severity: "medium", problem: `leader.to ${t.e.leader.to} mm is left of where the text ends; nothing is drawn` });
    if (t.laid.lines.length > 1 && t.laid.lines[t.laid.lines.length - 1].text.split(" ").length === 1 && t.laid.lines.length <= 4) {
      out.push({ where: at, severity: "low", problem: `last line is a single word ("${t.laid.lines[t.laid.lines.length - 1].text}"); widen or rewrap` });
    }
    // Everything drawn on the same page: text vs text, text vs lines, text vs photo edges, text hidden under a later element.
    elements.forEach((o, j) => {
      if (j === t.i) return;
      const other = `${label(o, j)}`;
      if (o.type === "text" && j > t.i) {
        const ob = layoutText(o).box;
        const d = overlap(b, ob);
        if (d > 0.3) out.push({ where: at, severity: "high", problem: `collides with ${other} by ${d.toFixed(1)} mm` });
      }
      if (o.type === "line") {
        const lb = { x: Math.min(o.x1, o.x2), y: Math.min(o.y1, o.y2) - 0.2, w: Math.abs(o.x2 - o.x1) || 0.4, h: Math.abs(o.y2 - o.y1) + 0.4 };
        if (overlap(b, lb) > 0) out.push({ where: at, severity: "high", problem: `a line (${other}) runs through the text` });
      }
      if (t.laid.leader) {
        // The text's own leader against other text on the line.
        const l = t.laid.leader;
        if (o.type === "text") {
          const ob = layoutText(o).box;
          if (overlap({ x: l.x1, y: l.y - 0.2, w: l.x2 - l.x1, h: 0.4 }, ob) > 0) out.push({ where: at, severity: "high", problem: `its leader runs into ${other}` });
        }
      }
      if ((o.type === "photo" || o.type === "rect" || o.type === "map") && overlap(b, o) > 0) {
        if (j > t.i) out.push({ where: at, severity: "high", problem: `hidden: ${other} is drawn on top of it` });
        else if (!contains(o, b)) out.push({ where: at, severity: "medium", problem: `runs over the edge of ${other}` });
      }
    });
  }
  return out;
}

const fmt = (b: FreeBox) => `x ${b.x.toFixed(1)}, y ${b.y.toFixed(1)}, w ${b.w.toFixed(1)}, h ${b.h.toFixed(1)} mm`;

/**
 * Everything a layout gets visibly wrong that can be measured: collisions,
 * the safe area and the gutter, leaders, hidden text, single-word last lines,
 * photos printed twice and photos under the resolution floor. `photos` gives
 * each file's pixel size.
 */
export function lintLayout(layout: FreeLayout, spec: BookSpec, photos: ReadonlyMap<string, { width: number; height: number }>): LintIssue[] {
  const size = { w: spec.size.trimWidthMm, h: spec.size.trimHeightMm };
  const out: LintIssue[] = [];
  layout.pages.forEach((p, i) => {
    const number = i + 1;
    // Page 1 is a right-hand page: its binding is on the left.
    out.push(...lintSurface(p.elements, `page ${number}`, size, number % 2 === 1 ? "left" : "right"));
  });
  out.push(...lintSurface(layout.cover.front, "cover front", size, "left"));
  out.push(...lintSurface(layout.cover.back, "cover back", size, "right"));

  const uses = new Map<string, string[]>();
  const note = (els: readonly FreeElement[], where: string) => {
    for (const e of els) {
      if (e.type !== "photo") continue;
      uses.set(e.file, [...(uses.get(e.file) ?? []), where]);
      const px = photos.get(e.file);
      if (px) {
        const scale = Math.max(e.w / px.width, e.h / px.height) * (e.zoom ?? 1);
        const dpi = Math.round(25.4 / scale);
        if (dpi < 200) out.push({ where: `${where}, photo ${e.file.split("/").pop()}`, severity: "medium", problem: `prints at ${dpi} dpi (under 200 looks soft); make it smaller or pick a sharper photo` });
      }
    }
  };
  layout.pages.forEach((p, i) => note(p.elements, `page ${i + 1}`));
  note(layout.cover.front, "cover front");
  note(layout.cover.back, "cover back");
  for (const [file, where] of uses) {
    if (where.length > 1) out.push({ where: where.join(" + "), severity: "low", problem: `the same photo ${file.split("/").pop()} is printed ${where.length} times` });
  }
  const blanks = normalisePages(layout.pages.length, spec) - layout.pages.length;
  if (blanks > 0) out.push({ where: "book", severity: "low", problem: `${blanks} blank page(s) will be added to reach Gelato's count; design ${layout.pages.length + blanks} pages instead` });
  const order = { high: 0, medium: 1, low: 2 };
  return out.sort((a, b) => order[a.severity] - order[b.severity]);
}

function normalisePages(n: number, spec: BookSpec): number {
  const atLeast = Math.max(n, spec.pageCount.min);
  return Math.ceil(atLeast / spec.pageCount.multipleOf) * spec.pageCount.multipleOf;
}
