import fs from "node:fs";
import path from "node:path";
import { readCandidates } from "./cleanup/clean.ts";
import { readFacts, workDir } from "./cleanup/measure.ts";
import { descriptionsFor, signalsOf } from "./ai/describe.ts";
import { readStory, withStory } from "./ai/story.ts";
import type { BookPhoto, BookSource } from "./engine/plan.ts";
import type { PhotoFolder } from "./folder/read.ts";
import { chaptersByDate, toBookSource, type Chapter } from "./folder/source.ts";
import { applyEdits, readEdits } from "./editor/edits.ts";
import { DEFAULT_OPTIONS, type BookOptions } from "./engine/options.ts";
import { chaptersByMoment } from "./folder/wedding.ts";

/**
 * Everything the steps left in `.photobook/`, put together into the engine's
 * input: the clean-up's candidates, the AI descriptions (as layout signals and
 * caption suggestions) and the story (chapter titles, intros, captions).
 * Each part is optional; with none of them it is the plain folder. The
 * owner's edits from the editor (`.photobook/edits.json`) go on top.
 */

/** The clean-up's candidates (all photos without a clean-up), plus photos the editor brought back. */
export function selectedPhotos(folder: PhotoFolder) {
  const selected = readCandidates(folder.dir);
  const moved = new Set(Object.keys(readEdits(folder.dir).moved));
  return selected ? folder.photos.filter((p) => selected.has(p.file) || moved.has(p.file)) : folder.photos;
}

/** The chapters as the steps made them (by day for a trip, by moment for a wedding), before the story and the owner's edits. */
export function chaptersFor(folder: PhotoFolder): Chapter[] {
  const photos = selectedPhotos(folder);
  return folder.book.kind === "wedding" ? chaptersByMoment(folder, photos) : chaptersByDate(folder, photos);
}

/**
 * The engine's options for this kind of book. A wedding has no map, no costs
 * or charts, no travel legs and no followers page, and its dedication gets a
 * page of its own.
 */
export function kindOptions(folder: PhotoFolder): BookOptions {
  const base = { ...DEFAULT_OPTIONS, locale: folder.book.language };
  if (folder.book.kind !== "wedding") return base;
  return {
    ...base,
    includeMap: false,
    includeCosts: false,
    includeCharts: false,
    includeTransport: false,
    includeFollowers: false,
    includeVehicles: false,
    includeFigureMarks: false,
    mapPlaces: false,
    mapTerrain: false,
    introOnTitle: false,
  };
}

/** The chapters as they will print: story wording, then the owner's edits. */
export function bookChapters(folder: PhotoFolder): Chapter[] {
  return applyEdits(withStory(chaptersFor(folder), readStory(folder.dir)), readEdits(folder.dir));
}

export function assembleSource(folder: PhotoFolder, options: { madeOn?: string } = {}): BookSource {
  const edits = readEdits(folder.dir);
  const story = readStory(folder.dir);
  const chapters = bookChapters(folder);
  const photos = selectedPhotos(folder).filter((p) => !edits.removed.includes(p.file));
  const described = descriptionsFor(folder.dir, readFacts(folder.dir), folder.book.language);
  const extras = new Map<string, Partial<BookPhoto>>();
  for (const p of photos) {
    const d = described.get(p.file);
    // The editor's caption, the source's own, the story's, then the description's suggestion.
    const edited = edits.captions[p.file];
    const caption = edited !== undefined ? edited || undefined : p.caption ?? story?.captions[p.file] ?? (d?.caption || undefined);
    extras.set(p.file, { ...(d ? signalsOf(d) : {}), ...(caption ? { caption } : {}) });
  }
  const source = toBookSource(folder, {
    selected: new Set(photos.map((p) => p.file)),
    chapters,
    photoExtras: extras,
    madeOn: options.madeOn,
  });
  if (!source.trip.tagline && story?.subtitle) source.trip.tagline = story.subtitle;
  if (folder.book.kind === "wedding") {
    // The dedication on a page of its own, without a heading; the couple's names on the cover.
    source.trip.intro = folder.book.dedication ?? "";
    source.trip.introHeading = "";
    const names = folder.book.names.join(" & ");
    if (names && !source.trip.title.includes(folder.book.names[0]) && !source.trip.tagline) source.trip.tagline = names;
  }
  if (edits.title) source.trip.title = edits.title;
  if (edits.subtitle !== undefined) source.trip.tagline = edits.subtitle || undefined;
  return source;
}

/** The owner's OK to send this book's previews to Anthropic, recorded once per book. */
export function aiAllowed(folder: string): boolean {
  return fs.existsSync(path.join(workDir(folder), "ai-ok.json"));
}

export function allowAi(folder: string, note: string): void {
  fs.mkdirSync(workDir(folder), { recursive: true });
  fs.writeFileSync(path.join(workDir(folder), "ai-ok.json"), JSON.stringify({ at: new Date().toISOString(), note }, null, 1) + "\n");
}
