import fs from "node:fs";
import path from "node:path";
import { readCandidates } from "./cleanup/clean.ts";
import { readFacts, workDir } from "./cleanup/measure.ts";
import { descriptionsFor, signalsOf } from "./ai/describe.ts";
import { readStory, withStory } from "./ai/story.ts";
import type { BookPhoto, BookSource } from "./engine/plan.ts";
import type { PhotoFolder } from "./folder/read.ts";
import { chaptersByDate, toBookSource, type Chapter } from "./folder/source.ts";

/**
 * Everything the steps left in `.photobook/`, put together into the engine's
 * input: the clean-up's candidates, the AI descriptions (as layout signals and
 * caption suggestions) and the story (chapter titles, intros, captions).
 * Each part is optional; with none of them it is the plain folder.
 */

export function selectedPhotos(folder: PhotoFolder) {
  const selected = readCandidates(folder.dir);
  return selected ? folder.photos.filter((p) => selected.has(p.file)) : folder.photos;
}

export function chaptersFor(folder: PhotoFolder): Chapter[] {
  return chaptersByDate(folder, selectedPhotos(folder));
}

export function assembleSource(folder: PhotoFolder, options: { madeOn?: string } = {}): BookSource {
  const photos = selectedPhotos(folder);
  const story = readStory(folder.dir);
  const chapters = withStory(chaptersFor(folder), story);
  const described = descriptionsFor(folder.dir, readFacts(folder.dir), folder.book.language);
  const extras = new Map<string, Partial<BookPhoto>>();
  for (const p of photos) {
    const d = described.get(p.file);
    // The owner's caption first, then the story's, then the description's suggestion.
    const caption = p.caption ?? story?.captions[p.file] ?? (d?.caption || undefined);
    extras.set(p.file, { ...(d ? signalsOf(d) : {}), ...(caption ? { caption } : {}) });
  }
  const source = toBookSource(folder, {
    selected: new Set(photos.map((p) => p.file)),
    chapters,
    photoExtras: extras,
    madeOn: options.madeOn,
  });
  if (!source.trip.tagline && story?.subtitle) source.trip.tagline = story.subtitle;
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
