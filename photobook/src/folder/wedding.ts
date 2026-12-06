import type { FolderPhoto, PhotoFolder } from "./read.ts";
import { chaptersByDate, type Chapter } from "./source.ts";

/**
 * Wedding mode: chapters by the moments of the day instead of by days and
 * places. Found from the photo times alone:
 *
 * - a pause of more than `GAP_MINUTES` without a photo starts a new moment;
 * - each moment is named by the hour it starts in (getting ready before noon,
 *   the ceremony around midday, then photos and apéro, dinner, the party);
 * - next moments with the same name join, so a long ceremony stays one;
 * - a wedding over two days (civil and church) names each day's moments.
 *
 * These names are a start: the story step (Sonnet) words them from what the
 * photos show, and the owner can rename any chapter in the editor. The key is
 * the date and start time ("2027-06-12T14:05"), unique and still a date the
 * book prints.
 */

export const GAP_MINUTES = 40;

const MOMENTS: Record<string, [number, string][]> = {
  // [from hour, name]: the moment a photo belongs to by the hour its moment starts.
  de: [[0, "Vorbereitung"], [12, "Trauung"], [15, "Apéro und Fotos"], [18, "Abendessen"], [22, "Fest"]],
  en: [[0, "Getting ready"], [12, "The ceremony"], [15, "Photos and drinks"], [18, "Dinner"], [22, "The party"]],
  hu: [[0, "Készülődés"], [12, "Szertartás"], [15, "Fotózás és koccintás"], [18, "Vacsora"], [22, "Buli"]],
};

export function momentName(hour: number, language: string): string {
  const table = MOMENTS[language] ?? MOMENTS.en;
  let name = table[0][1];
  for (const [from, label] of table) if (hour >= from) name = label;
  return name;
}

const minutes = (taken: string) => Date.parse(`${taken.slice(0, 19)}Z`) / 60_000;

export function chaptersByMoment(folder: PhotoFolder, photos: FolderPhoto[]): Chapter[] {
  const dated = photos.filter((p) => p.taken && !p.timeApprox);
  const undated = photos.filter((p) => !p.taken || p.timeApprox);
  const groups: FolderPhoto[][] = [];
  for (const p of dated) {
    const last = groups[groups.length - 1];
    const prev = last?.[last.length - 1];
    if (!prev || minutes(p.taken!) - minutes(prev.taken!) > GAP_MINUTES) groups.push([p]);
    else last.push(p);
  }
  const days = new Set(dated.map((p) => p.taken!.slice(0, 10)));
  const named: { key: string; title: string; photos: FolderPhoto[] }[] = [];
  for (const group of groups) {
    const start = group[0].taken!;
    const day = days.size > 1 ? `${start.slice(8, 10)}.${start.slice(5, 7)}. ` : "";
    const title = day + momentName(Number(start.slice(11, 13)), folder.book.language);
    const last = named[named.length - 1];
    if (last && last.title === title) last.photos.push(...group);
    else named.push({ key: start.slice(0, 16), title, photos: [...group] });
  }

  // Place and coordinates as a trip chapter would have them: the venue from GPS or book.json's "place".
  const chapters: Chapter[] = named.map((m) => {
    const [base] = chaptersByDate(folder, m.photos);
    return { ...base, key: m.key, title: m.title, paragraphs: [] };
  });
  if (undated.length) {
    const [base] = chaptersByDate(folder, undated);
    const more = { de: "Weitere Bilder", en: "More photos", hu: "További képek" }[folder.book.language] ?? "More photos";
    chapters.push({ ...base, key: `${folder.book.start ?? "undated"}T23:59`, title: more, paragraphs: [] });
  }
  return chapters;
}
