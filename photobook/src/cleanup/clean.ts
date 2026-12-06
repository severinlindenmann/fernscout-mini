import fs from "node:fs";
import path from "node:path";
import { hammingDistance } from "../app/ingest/hash.ts";
import { selectDayPhotos, type Candidate, type PhotoOmission } from "../engine/select.ts";
import type { FolderPhoto, PhotoFolder } from "../folder/read.ts";
import { measureAll, workDir, type PhotoFacts } from "./measure.ts";

/**
 * The clean-up: which photos of a folder are candidates for the book.
 *
 * Fernscout's rules, unchanged and per day (`engine/select.ts`): screenshots,
 * more than one photographed document a day, dark and flat, too small to
 * print, near-duplicates (12 bits of dHash). Added for a phone's camera roll,
 * which Fernscout never saw:
 *
 * - **bursts**: frames taken within `BURST_SECONDS` of each other that look
 *   alike keep only the best (favourite, captioned, then the sharpest);
 * - **blurry**: only a frame far softer than any sharp photo can be
 *   (`BLUR_FLOOR`). Measured on Fernscout's example photographs: a sharp but
 *   plain one (sky, snow) scores as low as 54, so softness is otherwise only
 *   used to choose within a burst. A blurry photo goes only when its day
 *   keeps a sharp one.
 *
 * Nothing is deleted. `.photobook/cleanup.json` lists the candidates and every
 * photo left out with its reason; a photo named in `.photobook/keep.json`,
 * marked favourite by the source or carrying the owner's note is never left out.
 */

export const CLEANUP_VERSION = 1;
export const BURST_SECONDS = 3;
/** dHash bits within which two burst frames count as the same shot (looser than a duplicate). */
export const BURST_BITS = 22;
/** Laplacian variance (512 px preview) under which a photo is blurry whatever it shows. */
export const BLUR_FLOOR = 12;

export type LeftOutCode = PhotoOmission["code"] | "left-out-burst" | "left-out-blurry" | "left-out-unreadable";
export type LeftOut = { file: string; code: LeftOutCode; detail: string };

export type Cleanup = {
  version: number;
  photos: number;
  candidates: string[];
  leftOut: LeftOut[];
  counts: Partial<Record<LeftOutCode, number>>;
};

/** Phone, tablet and laptop screen sizes in pixels (either way round). */
const SCREENS = new Set(
  [
    [750, 1334], [828, 1792], [1080, 1920], [1080, 2340], [1080, 2400], [1125, 2436], [1170, 2532], [1179, 2556],
    [1206, 2622], [1242, 2208], [1242, 2688], [1284, 2778], [1290, 2796], [1320, 2868], [1440, 3088], [1440, 3200],
    [1640, 2360], [1668, 2388], [2048, 2732], [1920, 1080], [2560, 1440], [2560, 1600], [2880, 1800], [3024, 1964],
    [3456, 2234], [5120, 2880],
  ].flatMap(([a, b]) => [`${a}x${b}`, `${b}x${a}`]),
);
const SCREENSHOT_NAME = /screenshot|screen shot|bildschirmfoto|capture d.écran/i;

/** A screen, not a photograph: no camera and no place, and a screen's size or name. */
export function isScreenshot(photo: FolderPhoto, facts: PhotoFacts): boolean {
  if (facts.make || facts.model || photo.lat !== undefined) return false;
  return SCREENSHOT_NAME.test(photo.file) || SCREENS.has(`${photo.width}x${photo.height}`);
}

const seconds = (taken: string) => Date.parse(`${taken}Z`) / 1000;

/** Better frame of a burst: favourite, captioned, then the sharper. */
function better(a: FolderPhoto, af: PhotoFacts, b: FolderPhoto, bf: PhotoFacts): boolean {
  if (Boolean(a.favorite) !== Boolean(b.favorite)) return Boolean(a.favorite);
  if (Boolean(a.caption) !== Boolean(b.caption)) return Boolean(a.caption);
  return af.blur > bf.blur;
}

export function readKeep(folder: string): Set<string> {
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(workDir(folder), "keep.json"), "utf8"));
    return new Set(Array.isArray(raw) ? raw.filter((f) => typeof f === "string") : []);
  } catch {
    return new Set();
  }
}

/** Bring photos back: they are kept from now on, whatever the rules say. */
export function keepPhotos(folder: string, files: string[]): Set<string> {
  const keep = readKeep(folder);
  for (const f of files) keep.add(f);
  fs.mkdirSync(workDir(folder), { recursive: true });
  fs.writeFileSync(path.join(workDir(folder), "keep.json"), JSON.stringify([...keep].sort(), null, 1) + "\n");
  return keep;
}

/** The rules, on photos whose facts are known. Pure: the tests call it directly. */
export function selectCandidates(
  photos: FolderPhoto[],
  facts: Record<string, PhotoFacts>,
  keep: ReadonlySet<string>,
): { candidates: string[]; leftOut: LeftOut[] } {
  const leftOut: LeftOut[] = [];
  // Kept whatever the rules say: brought back, hearted, or noted by the owner on the review page.
  const pinned = (p: FolderPhoto) => keep.has(p.file) || Boolean(p.favorite) || Boolean(p.note);
  const measured = photos.filter((p) => {
    if (facts[p.file]) return true;
    leftOut.push({ file: p.file, code: "left-out-unreadable", detail: "could not be measured" });
    return false;
  });

  // Blurry, then bursts: both before the day rules, so a burst's loser is
  // reported as a burst frame rather than as a duplicate of its winner.
  // A soft photo of something that happened once still beats a gap: a blurry
  // one goes only when its day keeps a sharp one.
  const sharpDays = new Set(measured.filter((p) => facts[p.file].blur >= BLUR_FLOOR).map((p) => p.taken?.slice(0, 10) ?? ""));
  const sharpEnough = measured.filter((p) => {
    if (pinned(p) || facts[p.file].blur >= BLUR_FLOOR || !sharpDays.has(p.taken?.slice(0, 10) ?? "")) return true;
    leftOut.push({ file: p.file, code: "left-out-blurry", detail: `sharpness ${facts[p.file].blur.toFixed(1)}, under ${BLUR_FLOOR}` });
    return false;
  });
  const survivors: FolderPhoto[] = [];
  for (const p of sharpEnough) {
    const last = survivors[survivors.length - 1];
    const sameShot =
      last &&
      p.taken &&
      last.taken &&
      !p.timeApprox &&
      !last.timeApprox &&
      Math.abs(seconds(p.taken) - seconds(last.taken)) <= BURST_SECONDS &&
      hammingDistance(facts[p.file].phash.slice(0, 16), facts[last.file].phash.slice(0, 16)) <= BURST_BITS;
    if (!sameShot || (pinned(p) && pinned(last))) {
      survivors.push(p);
      continue;
    }
    const [winner, loser] =
      !pinned(last) && (pinned(p) || better(p, facts[p.file], last, facts[last.file])) ? [p, last] : [last, p];
    survivors[survivors.length - 1] = winner;
    leftOut.push({ file: loser.file, code: "left-out-burst", detail: `a frame of the same burst as ${winner.file}` });
  }

  // Fernscout's rules, one day at a time.
  const byDay = new Map<string, FolderPhoto[]>();
  for (const p of survivors) byDay.set(p.taken?.slice(0, 10) ?? "", [...(byDay.get(p.taken?.slice(0, 10) ?? "") ?? []), p]);
  const candidates = new Set<string>();
  const pins = new Set(survivors.filter(pinned).map((p) => p.file));
  for (const day of byDay.values()) {
    const list: Candidate[] = day.map((p) => ({
      photo: {
        file: p.file,
        webSrc: p.file,
        width: p.width,
        height: p.height,
        caption: p.caption,
        tags: isScreenshot(p, facts[p.file]) ? ["screenshot"] : [],
      },
      phash: facts[p.file].phash,
      brightness: facts[p.file].brightness,
      entropy: facts[p.file].entropy,
    }));
    const chosen = selectDayPhotos(list, pins);
    for (const p of chosen.photos) candidates.add(p.file);
    for (const o of chosen.omitted) leftOut.push({ file: o.src, code: o.code, detail: o.detail });
  }
  return { candidates: photos.map((p) => p.file).filter((f) => candidates.has(f)), leftOut };
}

/** Measure what is new, apply the rules and write `.photobook/cleanup.json`. */
export async function cleanFolder(
  folder: PhotoFolder,
  onProgress?: (done: number, total: number) => void,
): Promise<Cleanup> {
  const { facts, failed } = await measureAll(folder.dir, folder.photos.map((p) => p.file), onProgress);
  const { candidates, leftOut } = selectCandidates(folder.photos, facts, readKeep(folder.dir));
  for (const f of failed) {
    const entry = leftOut.find((l) => l.file === f.file);
    if (entry) entry.detail = f.problem;
  }
  const counts: Cleanup["counts"] = {};
  for (const l of leftOut) counts[l.code] = (counts[l.code] ?? 0) + 1;
  const result: Cleanup = { version: CLEANUP_VERSION, photos: folder.photos.length, candidates, leftOut, counts };
  fs.writeFileSync(path.join(workDir(folder.dir), "cleanup.json"), JSON.stringify(result, null, 1) + "\n");
  return result;
}

/** The last clean-up's candidates, plus anything kept since; null when it never ran. */
export function readCandidates(folder: string): Set<string> | null {
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(workDir(folder), "cleanup.json"), "utf8")) as Cleanup;
    if (raw.version !== CLEANUP_VERSION) return null;
    return new Set([...raw.candidates, ...readKeep(folder)]);
  } catch {
    return null;
  }
}

/** "1,184 photos -> 182 candidates (412 duplicates, 61 screenshots, ...)" */
export function cleanupLine(c: Cleanup): string {
  const words: Record<LeftOutCode, string> = {
    "left-out-duplicate": "near-duplicates",
    "left-out-burst": "burst frames",
    "left-out-blurry": "blurry",
    "left-out-screenshot": "screenshots",
    "left-out-document": "extra documents",
    "left-out-dark": "dark",
    "left-out-small": "too small",
    "left-out-unreadable": "unreadable",
  } as Record<LeftOutCode, string>;
  const parts = Object.entries(c.counts)
    .sort((a, b) => b[1]! - a[1]!)
    .map(([code, n]) => `${n!.toLocaleString("en")} ${words[code as LeftOutCode] ?? code}`);
  return (
    `${c.photos.toLocaleString("en")} photos -> ${c.candidates.length.toLocaleString("en")} candidates` +
    (parts.length ? ` (${parts.join(", ")})` : "")
  );
}
