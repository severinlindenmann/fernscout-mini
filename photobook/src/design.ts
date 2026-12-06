import fs from "node:fs";
import path from "node:path";
import { workDir } from "./cleanup/measure.ts";
import { kindOptions } from "./assemble.ts";
import { readEdits } from "./editor/edits.ts";
import type { PhotoFolder } from "./folder/read.ts";
import {
  BACK_STYLES,
  CHAPTER_STYLES,
  MAP_STYLES,
  PHOTO_BUDGETS,
  TITLE_STYLES,
  parseOptions,
  type BookOptions,
} from "./engine/options.ts";
import { BOOK_SIZES, productUidFor, type CoverType } from "./engine/spec.ts";
import { specFor } from "./engine/build.ts";
import { checkLayout, type FreeLayout } from "./engine/free.ts";

/**
 * A book's design, written by the helper (an agent), not fixed by the tool.
 *
 * Fernscout had to ship one fixed look; here an agent makes each book, so the
 * design is free: any of the engine's options (title, chapter and back styles,
 * maps, terrain, photo density, which pages, cover photo, focal points, day
 * plans ...) in `.photobook/designs/<name>.json`. The one that prints is
 * `.photobook/design.json`. What is not free is the print format: every design
 * is checked against the engine's own option rules and must name a size and
 * cover Gelato makes; `prepare-order` then checks pages, spine and cover as
 * before.
 *
 * Order, last wins: the kind's defaults (trip / wedding), the design, the
 * owner's size and cover from the editor.
 */
export type Design = {
  /** Short name, also the file name under designs/. */
  name: string;
  /** One or two sentences for the owner: the idea of this design. */
  idea?: string;
  /** Any `BookOptions` fields; left out means the kind's default. */
  options: Partial<BookOptions>;
  /**
   * Optional: the helper's own pages and cover (engine/free.ts) — every photo,
   * text, colour field, line and map placed by hand in millimetres. Replaces
   * the planned pages; the format (size, cover, page count, spine) stays the
   * engine's.
   */
  layout?: FreeLayout;
};

/** The vocabulary an agent can design with, printed by `photobook design options`. */
export const DESIGN_VOCABULARY = {
  size: Object.fromEntries(Object.values(BOOK_SIZES).map((s) => [s.id, `${s.name}; covers: ${Object.keys(s.covers).join(", ")}`])),
  titleStyle: TITLE_STYLES,
  chapterStyle: CHAPTER_STYLES,
  backStyle: BACK_STYLES,
  mapStyle: MAP_STYLES,
  photoBudget: PHOTO_BUDGETS,
  switches: [
    "includeText", "includeMap", "mapPlaces", "mapTerrain", "includeChapters", "includeNames", "includeFollowers",
    "includeTransport", "includeCosts", "includeCharts", "includeFigureMarks", "includeVehicles", "introOnTitle",
  ],
  photos: ["cover", "titlePhoto", "titlePhotos (4, grid)", "backPhoto", "excludePhotos", "focalPoints", "spineText"],
  perDay: "days: { <chapter key>: DayPlan } (see src/engine/options.ts)",
  layout:
    "Free layout (src/engine/free.ts): design.layout = {pages: [{background, elements}], cover: {background, front, back, spine {text, color, background, elements in spine mm}}}. " +
    "Elements in mm from the top-left of the trimmed page or cover panel (y down), may run into the 3 mm bleed: " +
    "photo {file, x, y, w, h, focal?, zoom?, shape rect|circle}; " +
    "text {text, x, y, w, size pt, font regular|bold|italic, color, align, leading, caps, tracking, leader {to, color, width, dash, gap}}; " +
    "rect {x, y, w, h, color?, stroke?, strokeWidth?}; line {x1, y1, x2, y2, width pt, color, dash [on, off] mm}; " +
    "map {x, y, w, h, color, land, countries [ISO], background, dots, labels, labelSize, labelColor, lineWidth, highlight [place], highlightColor, rename {place: name}}. " +
    "Colours #rrggbb. Design an even number of pages, at least 28. Check every design with: photobook design lint <folder> <name>.",
} as const;

const designsDir = (dir: string) => path.join(workDir(dir), "designs");
const activePath = (dir: string) => path.join(workDir(dir), "design.json");

/** Problems with a design, one plain sentence each; empty when it can print. */
export function checkDesign(folder: PhotoFolder, design: unknown): string[] {
  if (!design || typeof design !== "object") return ["a design is a JSON object with name and options"];
  const d = design as Design;
  const problems: string[] = [];
  if (typeof d.name !== "string" || !/^[a-z0-9][a-z0-9-]{0,39}$/.test(d.name)) problems.push("name: lowercase letters, digits and dashes");
  if (!d.options || typeof d.options !== "object") return [...problems, "options: an object of book options"];
  const base = kindOptions(folder);
  const sizes = Object.keys(BOOK_SIZES);
  // One key at a time, so the problem names the field.
  for (const [key, value] of Object.entries(d.options)) {
    if (!(key in base) && !OPTIONAL_KEYS.has(key)) {
      problems.push(`${key}: not a book option`);
      continue;
    }
    if (!parseOptions({ ...base, [key]: value }, sizes)) problems.push(`${key}: ${JSON.stringify(value)} is not allowed`);
  }
  if (!problems.length) {
    const merged = { ...base, ...d.options };
    if (!parseOptions(merged, sizes)) problems.push("options: these fields do not go together");
    else if (!productUidFor(merged.size, merged.coverType)) {
      problems.push(`size ${merged.size} with a ${merged.coverType} cover is not a Gelato product`);
    }
  }
  if (d.layout !== undefined) {
    // Checked against the size the book will really print at (the owner's choice wins).
    const options = designedOptions(folder, { ...d, layout: undefined });
    problems.push(...checkLayout(d.layout, specFor(options), new Set(folder.photos.map((p) => p.file))));
  }
  return problems;
}

/** Optional `BookOptions` fields that the defaults leave out. */
const OPTIONAL_KEYS = new Set([
  "photoBudget", "mapStyle", "cover", "spineText", "titleStyle", "introOnTitle", "titlePhoto", "titlePhotos",
  "chapterStyle", "backStyle", "backPhoto",
]);

function readJson(file: string): unknown {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return undefined;
  }
}

export function listDesigns(dir: string): Design[] {
  if (!fs.existsSync(designsDir(dir))) return [];
  return fs
    .readdirSync(designsDir(dir))
    .filter((f) => f.endsWith(".json"))
    .sort()
    .map((f) => readJson(path.join(designsDir(dir), f)) as Design)
    .filter((d) => d && typeof d.name === "string");
}

export function readDesign(dir: string, name: string): Design | undefined {
  return listDesigns(dir).find((d) => d.name === name);
}

/** The design that prints, if one was chosen. */
export function activeDesign(dir: string): Design | undefined {
  const d = readJson(activePath(dir)) as Design | undefined;
  return d && typeof d.name === "string" && d.options ? d : undefined;
}

/** Keep a design under designs/<name>.json after checking it; returns its problems (nothing kept when any). */
export function saveDesign(folder: PhotoFolder, design: unknown): string[] {
  const problems = checkDesign(folder, design);
  if (problems.length) return problems;
  fs.mkdirSync(designsDir(folder.dir), { recursive: true });
  fs.writeFileSync(path.join(designsDir(folder.dir), `${(design as Design).name}.json`), JSON.stringify(design, null, 1) + "\n");
  return [];
}

/** Make a kept design the one that prints. */
export function useDesign(folder: PhotoFolder, name: string): Design {
  const design = readDesign(folder.dir, name);
  if (!design) throw new Error(`no design "${name}"; kept: ${listDesigns(folder.dir).map((d) => d.name).join(", ") || "none"}`);
  fs.writeFileSync(activePath(folder.dir), JSON.stringify(design, null, 1) + "\n");
  return design;
}

/**
 * The options a book prints with: the kind's defaults, then the design (the
 * active one, or `design` when given), then the owner's size and cover. A size
 * and cover pair Gelato does not make falls back to the other cover.
 */
export function designedOptions(folder: PhotoFolder, design?: Design): BookOptions {
  const chosen = design ?? activeDesign(folder.dir);
  const edits = readEdits(folder.dir);
  const base = { ...kindOptions(folder), ...(chosen?.options ?? {}) } as BookOptions;
  const size = edits.size && BOOK_SIZES[edits.size] ? edits.size : BOOK_SIZES[base.size] ? base.size : "square";
  let cover: CoverType = edits.cover ?? base.coverType ?? "soft";
  if (!productUidFor(size, cover)) cover = cover === "soft" ? "hard" : "soft";
  return { ...base, size, coverType: cover, ...(chosen?.layout ? { free: chosen.layout } : {}) };
}
