/**
 * The standard photo folder: what any source (the iCloud export skill, a
 * camera card, a fernscout-mini trip) hands the photobook skill.
 *
 *     <folder>/
 *       book.json      what the book is (required)
 *       photos/        the photos, JPEG (required; subfolders are read too)
 *       photos.json    what the exporter knows about each photo (optional)
 *       .photobook/    the skill's own work: previews, descriptions, story, PDFs
 *
 * The written spec for exporters is photobook/docs/photo-folder.md; keep both in step.
 */

export const FOLDER_VERSION = 1;

export type BookKind = "trip" | "wedding";

/** `book.json`. Only `kind` and `title` are required. */
export type BookMeta = {
  version: number;
  kind: BookKind;
  title: string;
  subtitle?: string;
  /** ISO dates. Derived from the photos when left out. */
  start?: string;
  end?: string;
  /** Travellers, or the couple. Printed on the title page (and the cover in wedding mode). */
  names: string[];
  /** The book's language: "de", "en" or "hu" (the languages the engine's strings cover). */
  language: string;
  /** IANA zone for photos whose time carries no offset, e.g. "Europe/Zurich". */
  timezone?: string;
  /** Wedding mode: the words on the dedication page. */
  dedication?: string;
  /** A place name for photos without GPS, e.g. the wedding venue. */
  place?: string;
  /** A photo (path below photos/) for the cover; chosen later when left out. */
  cover?: string;
};

/** One entry of `photos.json`. Only `file` is required; the reader fills the rest from EXIF. */
export type PhotoMeta = {
  /** Path below photos/, with "/" separators. */
  file: string;
  /** When it was taken: ISO 8601 local time, with its offset when known ("2027-06-12T14:03:00+02:00"). */
  taken?: string;
  lat?: number;
  lng?: number;
  /** The exporter's own caption or title for the photo. */
  caption?: string;
  /** Marked as a favourite in the source (iCloud heart). */
  favorite?: boolean;
  /** The source album name, if it came from several. */
  album?: string;
  /** Who took it (a wedding guest's shared album). */
  by?: string;
  /** The owner's own note on this photo from the review page ("big page"). Never printed. */
  note?: string;
};

const LANGUAGES = new Set(["de", "en", "hu"]);
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const TAKEN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?(\.\d+)?(Z|[+-]\d{2}:\d{2})?$/;

/** Read `book.json`. Throws one plain sentence that names the field when it is wrong. */
export function parseBookMeta(raw: unknown): BookMeta {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("book.json must be a JSON object");
  const r = raw as Record<string, unknown>;
  const str = (k: string, required = false): string | undefined => {
    const v = r[k];
    if (v === undefined || v === null || v === "") {
      if (required) throw new Error(`book.json needs "${k}"`);
      return undefined;
    }
    if (typeof v !== "string") throw new Error(`book.json "${k}" must be text`);
    return v.trim();
  };
  const version = r.version === undefined ? FOLDER_VERSION : r.version;
  if (version !== FOLDER_VERSION) throw new Error(`book.json "version" ${String(version)} is not ${FOLDER_VERSION}`);
  const kind = str("kind", true);
  if (kind !== "trip" && kind !== "wedding") throw new Error(`book.json "kind" must be "trip" or "wedding"`);
  const language = str("language") ?? "de";
  if (!LANGUAGES.has(language)) throw new Error(`book.json "language" must be one of ${[...LANGUAGES].join(", ")}`);
  // An exporter may write {"dates": {"from", "to"}} (PER-93's first draft): the same as start and end.
  const dates = r.dates && typeof r.dates === "object" ? (r.dates as Record<string, unknown>) : {};
  if (r.start === undefined && typeof dates.from === "string") r.start = dates.from;
  if (r.end === undefined && typeof dates.to === "string") r.end = dates.to;
  for (const k of ["start", "end"]) {
    const v = str(k);
    if (v && !DATE.test(v)) throw new Error(`book.json "${k}" must be a date like 2027-06-12`);
  }
  const names = r.names === undefined ? [] : r.names;
  if (!Array.isArray(names) || names.some((n) => typeof n !== "string")) {
    throw new Error(`book.json "names" must be a list of names`);
  }
  const timezone = str("timezone");
  if (timezone) {
    try {
      new Intl.DateTimeFormat("en", { timeZone: timezone });
    } catch {
      throw new Error(`book.json "timezone" ${timezone} is not a time zone like Europe/Zurich`);
    }
  }
  return {
    version: FOLDER_VERSION,
    kind,
    title: str("title", true)!,
    subtitle: str("subtitle"),
    start: str("start"),
    end: str("end"),
    names: (names as string[]).map((n) => n.trim()).filter(Boolean),
    language,
    timezone,
    dedication: str("dedication"),
    place: str("place"),
    cover: str("cover"),
  };
}

/** Read `photos.json`: a list of `PhotoMeta`. Bad entries throw, naming the entry. */
export function parsePhotosJson(raw: unknown): PhotoMeta[] {
  if (!Array.isArray(raw)) throw new Error("photos.json must be a list");
  return raw.map((item, i) => {
    const where = `photos.json entry ${i + 1}`;
    if (!item || typeof item !== "object") throw new Error(`${where} must be an object`);
    const r = item as Record<string, unknown>;
    if (typeof r.file !== "string" || !r.file) throw new Error(`${where} needs "file"`);
    if (r.file.startsWith("/") || r.file.split("/").includes("..")) throw new Error(`${where} "file" must stay inside photos/`);
    if (r.taken !== undefined && (typeof r.taken !== "string" || !TAKEN.test(r.taken))) {
      throw new Error(`${where} "taken" must be ISO time like 2027-06-12T14:03:00+02:00`);
    }
    for (const k of ["lat", "lng"]) {
      if (r[k] !== undefined && (typeof r[k] !== "number" || !Number.isFinite(r[k]))) {
        throw new Error(`${where} "${k}" must be a number`);
      }
    }
    if ((r.lat === undefined) !== (r.lng === undefined)) throw new Error(`${where} needs both "lat" and "lng"`);
    const text = (k: string) => (typeof r[k] === "string" && r[k] ? (r[k] as string) : undefined);
    return {
      file: r.file,
      taken: r.taken as string | undefined,
      lat: r.lat as number | undefined,
      lng: r.lng as number | undefined,
      caption: text("caption"),
      favorite: r.favorite === true ? true : undefined,
      album: text("album"),
      by: text("by"),
      note: text("note"),
    };
  });
}
