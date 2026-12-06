import { describe, expect, test } from "vitest";
import { planBook, type BookDay, type BookPhoto, type BookSource } from "../src/engine/plan";
import { BOOK_SIZES, defaultSpec } from "../src/engine/spec";
import { DEFAULT_OPTIONS } from "../src/engine/options";

const SPEC = defaultSpec(BOOK_SIZES["square"]);

// 1400x1867 (portrait, 3:4): enough pixels to cover the foot's half-width
// slot at HERO_FLOOR_DPI, but short of what a full-trim hero page needs — so
// the day's own "every third day, or the first, gets a hero" rhythm
// (draftsForChapter's `wantsHero`) does not claim one of these two photos
// before the short-day check below ever runs. B2033.
function photo(n: number, over: Partial<BookPhoto> = {}): BookPhoto {
  return { file: `p${n}.jpg`, webSrc: `/@alex/media/algarve/day/${n}.jpg`, width: 1400, height: 1867, ...over };
}
function day(over: Partial<BookDay> = {}): BookDay {
  return {
    date: "2026-06-25", title: "Eine neue Sonnenbrille", location: "Portimão", country: "Portugal", countryCode: "PT",
    lat: 37.1, lng: -8.5,
    paragraphs: ["Sonnenbrillen-Shopping, mit Erfolg.", "Danach mexikanisch essen."],
    photos: [photo(1), photo(2)],
    ...over,
  };
}
function source(d: BookDay): BookSource {
  return {
    trip: { id: "t", title: "T", start: d.date, end: d.date, intro: "" },
    travellers: ["A"], figures: [], days: [d], route: [], madeOn: "2026-09-22", siteUrl: "https://example.test",
  } as BookSource;
}
const dayPages = (d: BookDay) =>
  planBook(source(d), SPEC, DEFAULT_OPTIONS).volumes[0].pages.filter((p) => p.kind === "day");

describe("a short day with two photographs", () => {
  test("prints both at the foot of the text page", () => {
    const [page] = dayPages(day());
    expect(page.kind === "day" && page.photo).toBeTruthy();
    expect(page.kind === "day" && page.secondPhoto).toBeTruthy();
    if (page.kind !== "day" || !page.photo || !page.secondPhoto) return;
    // Side by side: same top, same height, the second to the right.
    expect(page.secondPhoto.clip.y).toBe(page.photo.clip.y);
    expect(page.secondPhoto.clip.height).toBe(page.photo.clip.height);
    expect(page.secondPhoto.clip.x).toBeGreaterThan(page.photo.clip.x + page.photo.clip.width - 0.01);
  });

  test("and does not print the second one a second time", () => {
    const pages = planBook(source(day()), SPEC, DEFAULT_OPTIONS).volumes[0].pages;
    const printed = pages.flatMap((p) => p.kind === "photos" ? p.placements.map((x) => x.photo.file) : p.kind === "day" ? [p.photo?.photo.file, p.secondPhoto?.photo.file] : []);
    expect(printed.filter((f) => f === "p2.jpg")).toHaveLength(1);
  });

  test("a stored \"runon-auto\" plans identically to an untouched day", () => {
    // options.ts documents "runon-auto" as "now exactly what absence does" —
    // a name the composer can save without changing anything. B2033.
    const d = day();
    const options = { ...DEFAULT_OPTIONS, days: { [d.date]: { textForm: "runon-auto" as const } } };
    const page = planBook(source(d), SPEC, options).volumes[0].pages.find((p) => p.kind === "day");
    expect(page?.kind === "day" && page.secondPhoto).toBeTruthy();
  });

  test("a chosen \"single\" layout does not pull the second photo to the foot", () => {
    // B2050: the B2033 rule only fires for `layout === "auto"` — a day the
    // owner explicitly set to "single" keeps its one chosen photo, not a pair.
    const d = day();
    const options = { ...DEFAULT_OPTIONS, days: { [d.date]: { layout: "single" as const } } };
    const page = planBook(source(d), SPEC, options).volumes[0].pages.find((p) => p.kind === "day");
    expect(page?.kind === "day" && page.secondPhoto).toBeFalsy();
  });
});

describe("a long day keeps one photograph", () => {
  test("twelve paragraphs are not short", () => {
    const [page] = dayPages(day({ paragraphs: Array.from({ length: 12 }, (_, i) => `Absatz ${i} mit genug Wörtern, um eine Zeile zu füllen und noch etwas mehr.`) }));
    expect(page.kind === "day" && page.secondPhoto).toBeFalsy();
  });
  test("one photograph stays one photograph", () => {
    const [page] = dayPages(day({ photos: [photo(1)] }));
    expect(page.kind === "day" && page.secondPhoto).toBeFalsy();
  });
});
