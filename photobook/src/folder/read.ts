import fs from "node:fs";
import path from "node:path";
import sharp from "sharp";
import { readExif, isoDate, isoTime } from "../app/ingest/exif.ts";
import { parseBookMeta, parsePhotosJson, type BookMeta, type PhotoMeta } from "./format.ts";

/** One photo as the rest of the skill sees it, whichever source it came from. */
export type FolderPhoto = {
  /** Relative to the folder ("photos/IMG_0001.jpg"); also the photo's id everywhere. */
  file: string;
  /** Pixels as displayed (EXIF orientation applied). */
  width: number;
  height: number;
  /** Local wall-clock time "YYYY-MM-DDTHH:MM:SS", when known. */
  taken?: string;
  lat?: number;
  lng?: number;
  caption?: string;
  favorite?: boolean;
  album?: string;
  by?: string;
  /** The owner's own note from the review page; kept by the clean-up, read by the story. */
  note?: string;
  /** The time is a stand-in (a trip entry's one time), good for order and day but not for bursts. */
  timeApprox?: boolean;
  /** fernscout-mini trips only: the day's entry the photo belongs to. */
  entry?: string;
};

export type FolderProblem = { file: string; problem: string };

export type PhotoFolder = {
  dir: string;
  book: BookMeta;
  /** Sorted by time; photos without a time last, by file name. */
  photos: FolderPhoto[];
  /** Photos that could not be used, and why. */
  problems: FolderProblem[];
  /** The owner's note for the whole book (`review-notes.md` in the folder), read by the story. */
  notes?: string;
  /** fernscout-mini trips only: each day's own text, by date. */
  days?: Record<string, { title: string; location?: string; country?: string; countryCode?: string; lat?: number; lng?: number; paragraphs: string[]; transport?: { mode: string; from: string; to: string } }>;
};

const JPEG = /\.jpe?g$/i;
const SKIP = /^\./;

/** Every file below `photos/`, relative to the folder, "/"-separated, sorted. */
function listPhotos(dir: string): string[] {
  const out: string[] = [];
  const walk = (rel: string) => {
    for (const name of fs.readdirSync(path.join(dir, rel)).sort()) {
      if (SKIP.test(name)) continue;
      const child = rel ? `${rel}/${name}` : name;
      const stat = fs.statSync(path.join(dir, child));
      if (stat.isDirectory()) walk(child);
      else out.push(child);
    }
  };
  walk("photos");
  return out;
}

/**
 * A time from photos.json as local wall-clock time. An offset is dropped (the
 * wall clock is what a book prints); a "Z" time is moved into `timezone` when
 * the book names one.
 */
export function localTime(taken: string, timezone?: string): string {
  const m = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2})(:\d{2})?/.exec(taken);
  if (!m) return taken;
  const wall = m[1] + (m[2] ?? ":00");
  if (!taken.endsWith("Z") || !timezone) return wall;
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  }).formatToParts(new Date(taken));
  const get = (t: string) => parts.find((p) => p.type === t)!.value;
  return `${get("year")}-${get("month")}-${get("day")}T${get("hour")}:${get("minute")}:${get("second")}`;
}

export async function measure(file: string): Promise<{ width: number; height: number } | null> {
  try {
    const m = await sharp(file).metadata();
    if (!m.width || !m.height) return null;
    const turned = (m.orientation ?? 1) >= 5;
    return turned ? { width: m.height, height: m.width } : { width: m.width, height: m.height };
  } catch {
    return null;
  }
}

function fromExif(file: string): Pick<FolderPhoto, "taken" | "lat" | "lng"> {
  try {
    // The EXIF block sits in the first 64 KB of a JPEG.
    const fd = fs.openSync(file, "r");
    const head = Buffer.alloc(128 * 1024);
    const n = fs.readSync(fd, head, 0, head.length, 0);
    fs.closeSync(fd);
    const exif = readExif(new Uint8Array(head.subarray(0, n)));
    return {
      taken: exif.takenAt ? `${isoDate(exif.takenAt)}T${isoTime(exif.takenAt)}:${String(exif.takenAt.second).padStart(2, "0")}` : undefined,
      lat: exif.lat,
      lng: exif.lng,
    };
  } catch {
    return {};
  }
}

export function byTime(a: FolderPhoto, b: FolderPhoto): number {
  if (a.taken && b.taken && a.taken !== b.taken) return a.taken < b.taken ? -1 : 1;
  if (a.taken && !b.taken) return -1;
  if (!a.taken && b.taken) return 1;
  return a.file < b.file ? -1 : a.file > b.file ? 1 : 0;
}

/** Read a standard photo folder. Throws only when book.json or photos.json is unusable. */
export async function readFolder(dir: string): Promise<PhotoFolder> {
  const bookFile = path.join(dir, "book.json");
  if (!fs.existsSync(bookFile)) throw new Error(`${dir} has no book.json`);
  if (!fs.existsSync(path.join(dir, "photos"))) throw new Error(`${dir} has no photos/ folder`);
  const book = parseBookMeta(JSON.parse(fs.readFileSync(bookFile, "utf8")));

  const metaFile = path.join(dir, "photos.json");
  const metas = new Map<string, PhotoMeta>();
  if (fs.existsSync(metaFile)) {
    for (const m of parsePhotosJson(JSON.parse(fs.readFileSync(metaFile, "utf8")))) metas.set(`photos/${m.file}`, m);
  }

  const photos: FolderPhoto[] = [];
  const problems: FolderProblem[] = [];
  const files = listPhotos(dir);
  const present = new Set(files);
  for (const file of metas.keys()) {
    if (!present.has(file)) problems.push({ file, problem: "listed in photos.json but not in photos/" });
  }
  for (const file of files) {
    if (!JPEG.test(file)) {
      problems.push({ file, problem: "not a JPEG (the exporter converts HEIC and PNG to JPEG)" });
      continue;
    }
    const abs = path.join(dir, file);
    const size = await measure(abs);
    if (!size) {
      problems.push({ file, problem: "could not be read as an image" });
      continue;
    }
    const meta = metas.get(file);
    const exif = meta?.taken && meta.lat !== undefined ? {} : fromExif(abs);
    photos.push({
      file,
      ...size,
      taken: meta?.taken ? localTime(meta.taken, book.timezone) : exif.taken,
      lat: meta?.lat ?? exif.lat,
      lng: meta?.lng ?? exif.lng,
      caption: meta?.caption,
      favorite: meta?.favorite,
      album: meta?.album,
      by: meta?.by,
      note: meta?.note,
    });
  }
  photos.sort(byTime);
  const notesFile = path.join(dir, "review-notes.md");
  const notes = fs.existsSync(notesFile) ? fs.readFileSync(notesFile, "utf8").trim().slice(0, 4000) || undefined : undefined;
  return { dir, book, photos, problems, notes };
}
