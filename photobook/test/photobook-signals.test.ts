import { describe, expect, test } from "vitest";
import {
  bigSlotScore,
  groupPhotos,
  planBook,
  slotsFor,
  subjectFitsSlot,
  type BookDay,
  type BookPhoto,
  type BookSource,
} from "../src/engine/plan";
import { BOOK_SIZES, defaultSpec } from "../src/engine/spec";

const SPEC = defaultSpec(BOOK_SIZES["square"]);
const tall = (over: Partial<BookPhoto> = {}): BookPhoto => ({ file: "t.jpg", width: 3000, height: 4000, ...over });

describe("a subject box against a slot", () => {
  // `contentBoxMm` is not `trim − 2·margin` — the gutter and the outer safe
  // margin differ — so the trio's real aspect comes from `slotsFor` itself
  // rather than a re-derived constant that could drift from it (B2032).
  const trioSlot = slotsFor("trio-portrait", SPEC, "right")[0];
  const trioAspect = trioSlot.width / trioSlot.height;

  test("no subject means it fits, which is today's behaviour", () => {
    expect(subjectFitsSlot(tall(), trioAspect)).toBe(true);
  });

  test("one face in the middle fits a column", () => {
    expect(subjectFitsSlot(tall({ subject: { x: 0.4, y: 0.1, width: 0.2, height: 0.2 } }), trioAspect)).toBe(true);
  });

  test("two heads across the frame do not fit a column", () => {
    expect(subjectFitsSlot(tall({ subject: { x: 0.1, y: 0.1, width: 0.8, height: 0.25 } }), trioAspect)).toBe(false);
  });
});

describe("grouping keeps a wide subject out of the trio", () => {
  const wideSubject = { x: 0.1, y: 0.1, width: 0.8, height: 0.25 };
  test("three portraits, one with two heads, become a pair and a single", () => {
    const groups = groupPhotos([tall(), tall({ file: "two.jpg", subject: wideSubject }), tall({ file: "c.jpg" })], SPEC);
    expect(groups.map((g) => g.layout)).not.toContain("trio-portrait");
    expect(groups.flatMap((g) => g.photos).map((p) => p.file)).toEqual(["t.jpg", "two.jpg", "c.jpg"]);
  });
  test("three portraits with no subject data still make a trio", () => {
    expect(groupPhotos([tall(), tall(), tall()], SPEC)[0].layout).toBe("trio-portrait");
  });
});

describe("the print score joins the big-slot score", () => {
  test("a landscape rated 5 beats a landscape rated 2", () => {
    const a = tall({ tags: ["landscape"], printworthiness: 5 });
    const b = tall({ tags: ["landscape"], printworthiness: 2 });
    expect(bigSlotScore(a)!).toBeGreaterThan(bigSlotScore(b)!);
  });
  test("a photo with tags but no score scores exactly as before", () => {
    expect(bigSlotScore(tall({ tags: ["landscape"] }))).toBe(3);
  });
});

/**
 * B2051 — what the crop dialog seeds itself with, absent a manual tap.
 *
 * `photo.focal` (set by `signalsFor` in `source.ts`, before `withFocal` ever
 * runs) is already the subject's own centre; `planBook` reads it back keyed
 * by `webSrc` rather than recomputing it, so the two cannot disagree.
 */
describe("subjectFocalPoints — the book's own crop, read back for the composer", () => {
  function source(days: BookDay[]): BookSource {
    return {
      trip: { id: "t", title: "A trip", start: days[0].date, end: days[0].date, intro: "" },
      travellers: ["A"],
      figures: [],
      days,
      route: [],
      madeOn: "2026-12-24",
      siteUrl: "https://example.test",
    };
  }

  test("a described subject's centre, keyed by webSrc", () => {
    // `focal` is what `signalsFor` (source.ts) already derives from `subject`
    // before this ever runs — set by hand here since this fixture skips
    // `buildBookSource` entirely, the same way every other `BookPhoto`
    // fixture in this file does.
    const p = tall({
      webSrc: "/a/media/t/1.jpg",
      subject: { x: 0.2, y: 0.3, width: 0.2, height: 0.2 },
      focal: { x: 0.3, y: 0.4 },
    });
    const day: BookDay = {
      date: "2026-01-01",
      title: "Day 1",
      location: "Somewhere",
      country: "Thailand",
      lat: 1,
      lng: 1,
      paragraphs: [],
      photos: [p],
    };
    const book = planBook(source([day]), SPEC);
    expect(book.subjectFocalPoints["/a/media/t/1.jpg"]).toEqual({ x: 0.3, y: 0.4 });
  });

  test("no described subject: no entry, so the dialog falls back to {0.5, 0.5}", () => {
    const p = tall({ webSrc: "/a/media/t/2.jpg" });
    const day: BookDay = {
      date: "2026-01-01",
      title: "Day 1",
      location: "Somewhere",
      country: "Thailand",
      lat: 1,
      lng: 1,
      paragraphs: [],
      photos: [p],
    };
    const book = planBook(source([day]), SPEC);
    expect(book.subjectFocalPoints["/a/media/t/2.jpg"]).toBeUndefined();
  });
});
