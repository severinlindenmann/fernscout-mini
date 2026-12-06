import fs from "node:fs";
import path from "node:path";
import { workDir } from "../cleanup/measure.ts";
import type { Chapter } from "../folder/source.ts";

/**
 * What the owner changed in the editor, kept in `.photobook/edits.json`.
 * Edits sit on top of everything the steps produced (clean-up, descriptions,
 * story), so the steps can run again without losing a hand change: the
 * owner's word always wins.
 */
export type Edits = {
  version: 1;
  size?: string;
  cover?: "soft" | "hard";
  title?: string;
  subtitle?: string;
  /** Country the price is quoted for (ISO code). */
  country?: string;
  captions: Record<string, string>;
  chapterTitles: Record<string, string>;
  chapterIntros: Record<string, string>;
  /** Photos taken out of the book. */
  removed: string[];
  /** Photo -> chapter key it was moved to (also how a brought-back photo gets a place). */
  moved: Record<string, string>;
  /** Chapter key -> its photos in the owner's order (photos not listed keep their place after them). */
  order: Record<string, string[]>;
};

export function emptyEdits(): Edits {
  return { version: 1, captions: {}, chapterTitles: {}, chapterIntros: {}, removed: [], moved: {}, order: {} };
}

function editsPath(folder: string) {
  return path.join(workDir(folder), "edits.json");
}

export function readEdits(folder: string): Edits {
  try {
    const raw = JSON.parse(fs.readFileSync(editsPath(folder), "utf8")) as Edits;
    if (raw.version === 1) return { ...emptyEdits(), ...raw };
  } catch {
    // No edits yet.
  }
  return emptyEdits();
}

export function writeEdits(folder: string, edits: Edits): void {
  fs.mkdirSync(workDir(folder), { recursive: true });
  fs.writeFileSync(editsPath(folder), JSON.stringify(edits, null, 1) + "\n");
}

/** One change from the editor page. */
export type EditOp =
  | { op: "size"; size: string }
  | { op: "cover"; cover: "soft" | "hard" }
  | { op: "title"; title: string }
  | { op: "subtitle"; subtitle: string }
  | { op: "country"; country: string }
  | { op: "caption"; file: string; caption: string }
  | { op: "chapter-title"; key: string; title: string }
  | { op: "chapter-intro"; key: string; intro: string }
  | { op: "remove"; file: string }
  | { op: "bring-back"; file: string; chapter?: string; before?: string }
  | { op: "move"; file: string; chapter: string; before?: string }
  | { op: "swap"; file: string; with: string };

/**
 * Apply one change. `chapters` is the book as it stands (edits applied), so a
 * move or swap knows where things are. Throws one plain sentence when the
 * change names something the book does not have.
 */
export function applyOp(edits: Edits, op: EditOp, chapters: Chapter[], known: ReadonlySet<string>): Edits {
  const next: Edits = structuredClone(edits);
  const chapterOf = (file: string) => chapters.find((c) => c.photos.includes(file));
  const hasChapter = (key: string) => chapters.some((c) => c.key === key);
  const needPhoto = (file: string) => {
    if (!known.has(file)) throw new Error(`${file} is not a photo of this folder`);
  };
  const place = (file: string, key: string, before?: string) => {
    if (!hasChapter(key)) throw new Error(`there is no chapter ${key}`);
    next.removed = next.removed.filter((f) => f !== file);
    next.moved[file] = key;
    const current = chapters.find((c) => c.key === key)!.photos.filter((f) => f !== file);
    const at = before ? current.indexOf(before) : -1;
    current.splice(at >= 0 ? at : current.length, 0, file);
    next.order[key] = current;
    for (const [k, list] of Object.entries(next.order)) if (k !== key) next.order[k] = list.filter((f) => f !== file);
  };
  switch (op.op) {
    case "size":
      next.size = op.size;
      break;
    case "cover":
      next.cover = op.cover;
      break;
    case "title":
      next.title = op.title.trim();
      break;
    case "subtitle":
      next.subtitle = op.subtitle.trim();
      break;
    case "country":
      next.country = op.country.trim().toUpperCase();
      break;
    case "caption":
      needPhoto(op.file);
      next.captions[op.file] = op.caption.trim();
      break;
    case "chapter-title":
      if (!hasChapter(op.key)) throw new Error(`there is no chapter ${op.key}`);
      next.chapterTitles[op.key] = op.title.trim();
      break;
    case "chapter-intro":
      if (!hasChapter(op.key)) throw new Error(`there is no chapter ${op.key}`);
      next.chapterIntros[op.key] = op.intro.trim();
      break;
    case "remove":
      needPhoto(op.file);
      if (!next.removed.includes(op.file)) next.removed.push(op.file);
      break;
    case "bring-back": {
      needPhoto(op.file);
      const key = op.chapter ?? chapters[chapters.length - 1]?.key;
      if (!key) throw new Error("the book has no chapter to put it in");
      place(op.file, key, op.before);
      break;
    }
    case "move":
      needPhoto(op.file);
      place(op.file, op.chapter, op.before);
      break;
    case "swap": {
      needPhoto(op.file);
      needPhoto(op.with);
      const chapter = chapterOf(op.file);
      if (!chapter) throw new Error(`${op.file} is not in the book`);
      place(op.with, chapter.key, op.file);
      if (!next.removed.includes(op.file)) next.removed.push(op.file);
      next.order[chapter.key] = next.order[chapter.key].filter((f) => f !== op.file);
      break;
    }
  }
  return next;
}

/**
 * The chapters with the owner's edits: removed photos out, moved and
 * brought-back photos in their chapter, the owner's order, titles and intros.
 */
export function applyEdits(chapters: Chapter[], edits: Edits): Chapter[] {
  const removed = new Set(edits.removed);
  const moved = new Map(Object.entries(edits.moved));
  return chapters.map((c) => {
    let photos = c.photos.filter((f) => !removed.has(f) && (!moved.has(f) || moved.get(f) === c.key));
    for (const [file, key] of moved) if (key === c.key && !photos.includes(file) && !removed.has(file)) photos.push(file);
    const order = edits.order[c.key];
    if (order) {
      const ranked = order.filter((f) => photos.includes(f));
      photos = [...ranked, ...photos.filter((f) => !ranked.includes(f))];
    }
    const intro = edits.chapterIntros[c.key];
    return {
      ...c,
      photos,
      title: edits.chapterTitles[c.key] || c.title,
      paragraphs: intro !== undefined ? (intro ? [intro] : []) : c.paragraphs,
    };
  });
}
