import path from "node:path";
import { reverseGeocode } from "../app/ingest/geo.ts";
import type { BookDay, BookPhoto, BookSource, BookWarning, RoutePoint } from "../engine/plan.ts";
import type { FolderPhoto, PhotoFolder } from "./read.ts";

/**
 * A chapter of the book: one day of a trip, later one moment of a wedding.
 * The planner calls it a day; `key` is what it keys page options by.
 */
export type Chapter = {
  key: string;
  title: string;
  location: string;
  country: string;
  countryCode?: string;
  lat: number;
  lng: number;
  paragraphs: string[];
  photos: string[];
  transport?: BookDay["transport"];
};

export type SourceOptions = {
  /** Photo files to print; all photos when left out (the clean-up step narrows it). */
  selected?: ReadonlySet<string>;
  /** Chapters from the story step; one per date when left out. */
  chapters?: Chapter[];
  /** Per photo: caption and the AI description's signals, keyed by `file`. */
  photoExtras?: ReadonlyMap<string, Partial<BookPhoto>>;
  /** Printed in the colophon. Defaults to today; passed in by tests. */
  madeOn?: string;
};

/** Undated photos go in a chapter of their own at the end. */
export const UNDATED = "undated";

function middle(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
}

/** Where a set of photos was taken: the place nearest their middle point, from the offline place list. */
function placeOf(photos: FolderPhoto[], fallback?: string): Pick<Chapter, "location" | "country" | "countryCode" | "lat" | "lng"> {
  const located = photos.filter((p) => p.lat !== undefined && p.lng !== undefined);
  if (located.length === 0) return { location: fallback ?? "", country: "", lat: NaN, lng: NaN };
  const lat = middle(located.map((p) => p.lat!));
  const lng = middle(located.map((p) => p.lng!));
  const place = reverseGeocode(lat, lng, { townOnly: true });
  return {
    location: place?.name ?? fallback ?? "",
    country: place?.country ?? "",
    countryCode: place?.countryCode,
    lat,
    lng,
  };
}

/** One chapter per day the photos were taken on (trip mode without a story yet). */
export function chaptersByDate(folder: PhotoFolder, photos: FolderPhoto[]): Chapter[] {
  const byDate = new Map<string, FolderPhoto[]>();
  for (const p of photos) {
    const key = p.taken?.slice(0, 10) ?? UNDATED;
    byDate.set(key, [...(byDate.get(key) ?? []), p]);
  }
  return [...byDate.entries()].map(([key, list]) => {
    const own = folder.days?.[key];
    const where = placeOf(list, folder.book.place);
    return {
      key,
      title: own?.title || where.location,
      location: own?.location ?? where.location,
      country: own?.country ?? where.country,
      countryCode: own?.countryCode ?? where.countryCode,
      lat: own?.lat ?? where.lat,
      lng: own?.lng ?? where.lng,
      paragraphs: own?.paragraphs ?? [],
      photos: list.map((p) => p.file),
      transport: own?.transport,
    };
  });
}

/** The route: each chapter's place, without repeating the one before. */
function routeOf(chapters: Chapter[]): RoutePoint[] {
  const route: RoutePoint[] = [];
  for (const c of chapters) {
    if (!Number.isFinite(c.lat)) continue;
    const last = route[route.length - 1];
    if (last && last.location === c.location) continue;
    route.push({ location: c.location, country: c.country, countryCode: c.countryCode, lat: c.lat, lng: c.lng });
  }
  return route;
}

/** The engine's input (`BookSource`) from a photo folder. */
export function toBookSource(folder: PhotoFolder, options: SourceOptions = {}): BookSource {
  const { book } = folder;
  const photos = options.selected ? folder.photos.filter((p) => options.selected!.has(p.file)) : folder.photos;
  const byFile = new Map(folder.photos.map((p) => [p.file, p]));
  const chapters = options.chapters ?? chaptersByDate(folder, photos);
  const notes: BookWarning[] = folder.problems.map((p) => ({
    code: "folder-photo",
    photos: [p.file],
    detail: `${p.file} is not printed: ${p.problem}.`,
  }));

  const bookPhoto = (file: string): BookPhoto | null => {
    const p = byFile.get(file);
    if (!p) return null;
    // `webSrc` is what the planner matches the cover against, and what the editor serves.
    return { file: p.file, webSrc: p.file, width: p.width, height: p.height, caption: p.caption, ...options.photoExtras?.get(file) };
  };

  const days: BookDay[] = chapters.map((c) => ({
    date: c.key,
    title: c.title,
    location: c.location,
    country: c.country,
    countryCode: c.countryCode,
    lat: c.lat,
    lng: c.lng,
    paragraphs: c.paragraphs,
    photos: c.photos.map(bookPhoto).filter((p): p is BookPhoto => p !== null),
    transport: c.transport,
  }));

  const dated = photos.filter((p) => p.taken).map((p) => p.taken!.slice(0, 10));
  const start = book.start ?? dated[0] ?? options.madeOn ?? new Date().toISOString().slice(0, 10);
  const end = book.end ?? dated[dated.length - 1] ?? start;
  const cover = book.cover && byFile.has(book.cover) ? book.cover : undefined;

  return {
    trip: {
      id: path.basename(folder.dir),
      title: book.title,
      tagline: book.subtitle,
      start,
      end,
      intro: "",
      cover,
    },
    travellers: book.names,
    figures: [],
    days,
    titleCandidates: photos.filter((p) => p.width >= 1200).map((p) => bookPhoto(p.file)!),
    route: routeOf(chapters),
    madeOn: options.madeOn ?? new Date().toISOString().slice(0, 10),
    notes,
  };
}
