import { describe, expect, test } from "vitest";
import {
  outline,
  photosIn,
  planBook,
  type BookDay,
  type BookPhoto,
  type BookSource,
  type BookVolume,
} from "../src/engine/plan";
import { BOOK_SIZES, defaultSpec } from "../src/engine/spec";
import { DEFAULT_OPTIONS, type DayPlan } from "../src/engine/options";

/**
 * B2027 — the gap solver.
 *
 * The planner used to insert a blank leaf the moment a page asked for a side
 * it would not get. On the owner's own Ungarn 2026 that put a white page 3
 * between the introduction and the map; a four-chapter book could carry three
 * of them mid-book. The owner's decision: as few blanks as possible, and a
 * blank only where a printed book would have one anyway, every one explained.
 *
 * One test per move, plus the three rules that ride on them.
 */

const SPEC = defaultSpec(BOOK_SIZES["square"]);

function photo(n: number, over: Partial<BookPhoto> = {}): BookPhoto {
  return {
    file: `p${n}.jpg`,
    webSrc: `/@alex/media/test-trip/day/${n}.jpg`,
    width: 4000,
    height: 3000,
    ...over,
  };
}

function day(index: number, photos: BookPhoto[], over: Partial<BookDay> = {}): BookDay {
  return {
    date: new Date(Date.UTC(2026, 0, 1 + index)).toISOString().slice(0, 10),
    title: `Day ${index + 1}`,
    location: "Somewhere",
    country: "Hungary",
    countryCode: "HU",
    lat: 47.5,
    lng: 19 + index,
    // Long enough that B2033's short-day rule never folds a day's second
    // photograph into its own page — these fixtures are about the gap
    // solver's page count, and a day short enough to grow a second foot
    // photograph would change it out from under them.
    paragraphs: [
      "A day that happened, and was written down, in more than a sentence or two so that it never reads as short.",
      "There was a second thing worth saying about it as well, so the words fill their column properly.",
      "And a third, because a day worth a page is worth more than one line about it either way.",
      "And a fourth, long enough that the words alone would never be mistaken for a short day.",
    ],
    photos,
    ...over,
  };
}

function source(days: BookDay[], over: Partial<BookSource> = {}): BookSource {
  return {
    trip: {
      id: "test-trip",
      title: "A test trip",
      start: days[0].date,
      end: days[days.length - 1].date,
      // Long enough that it keeps its own page: a short one now sits on the
      // title page (B2028), and these fixtures are about the page.
      intro: Array.from({ length: 12 }, () => "The plan was simple, and then it was not, and we went anyway.").join(" "),
    },
    travellers: ["A"],
    figures: [],
    days,
    route: days.map((d) => ({ location: d.location, country: d.country, lat: d.lat, lng: d.lng })),
    madeOn: "2026-12-24",
    siteUrl: "https://example.test",
    ...over,
  };
}

/** A route too wide for one square page, so the map takes a spread. */
function wideRoute(days: BookDay[]) {
  return days.map((d, i) => ({ location: d.location, country: d.country, lat: 47.5, lng: -8 + i * 6 }));
}

const blanksIn = (volume: BookVolume) => volume.pages.filter((p) => p.kind === "blank");

/** The blanks alignment demanded, as against the padding at the end of a book
 *  too short for its binding — B1908's business, not the solver's. */
function gapBlanks(volume: BookVolume) {
  const last = volume.pages.map((p) => p.kind).lastIndexOf("colophon");
  return blanksIn(volume).filter((p) => p.number - 1 < last);
}

/** Which day a page belongs to, or nothing for a page that belongs to none. */
function dateOf(page: BookVolume["pages"][number] | undefined): string | undefined {
  if (!page) return undefined;
  if (page.kind === "day") return page.date;
  if (page.kind === "photos") return page.date;
  return undefined;
}

/** The rule every fixture in this file has to satisfy, whatever else it proves. */
function neverInsideADay(volume: BookVolume) {
  volume.pages.forEach((page, i) => {
    if (page.kind !== "blank") return;
    const before = dateOf(volume.pages[i - 1]);
    const after = dateOf(volume.pages[i + 1]);
    expect(before === undefined || after === undefined || before !== after).toBe(true);
  });
}

describe("move 1 — a flexible page hops across the obstacle", () => {
  const days = Array.from({ length: 6 }, (_, i) => day(i, [photo(i * 10), photo(i * 10 + 1)]));
  const book = planBook(source(days, { route: wideRoute(days) }), SPEC);
  const [volume] = book.volumes;
  const kinds = volume.pages.map((p) => p.kind);

  test("the map still takes a spread, left half on a left-hand page", () => {
    const route = volume.pages.filter((p) => p.kind === "route");
    expect(route).toHaveLength(2);
    expect(route[0].side).toBe("left");
    expect(route[1].number).toBe(route[0].number + 1);
  });

  test("and the introduction crosses it rather than a blank page being bought", () => {
    // The Ungarn 2026 case exactly: title, introduction, map-left on a recto.
    // The introduction is one page, so it can change the hand of everything
    // after it by moving; a blank would have done the same for the price of a
    // leaf. See `outline(volume)` when this fails — it reads the book aloud.
    expect(gapBlanks(volume), outline(volume).join("\n")).toHaveLength(0);
    expect(kinds.indexOf("intro")).toBeGreaterThan(kinds.lastIndexOf("route"));
  });

  test("no blank ever lands inside a day", () => neverInsideADay(volume));
});

describe("move 2 — the last day before a chapter splits a photo page", () => {
  // Two chapters, no flexible page next to the second opener, and every
  // photograph in the book (no budget, so move 3 has nothing to offer):
  // splitting a photo page of the previous day is the only move left.
  const small = (n: number) => photo(n, { width: 1600, height: 1200 });
  const days = [
    ...Array.from({ length: 3 }, (_, i) => day(i, [photo(i * 10), photo(i * 10 + 1)])),
    day(3, Array.from({ length: 8 }, (_, n) => small(60 + n))),
    ...Array.from({ length: 4 }, (_, i) =>
      day(4 + i, [photo(100 + i * 10), photo(101 + i * 10)], {
        country: "Austria",
        countryCode: "AT",
      }),
    ),
  ];
  const book = planBook(source(days), SPEC);
  const [volume] = book.volumes;

  test("every chapter opens on a right-hand page", () => {
    const openers = volume.pages.filter((p) => p.kind === "chapter");
    expect(openers.length).toBeGreaterThan(1);
    for (const opener of openers) expect(opener.side).toBe("right");
  });

  test("without a blank, and without leaving a photograph out to do it", () => {
    expect(gapBlanks(volume), outline(volume).join("\n")).toHaveLength(0);
    expect(book.photoCount).toBe(days.reduce((n, d) => n + d.photos.length, 0));
    expect(book.warnings.some((w) => w.code === "blank-page")).toBe(false);
  });

  test("the page came out of the day before the opener, not out of the front matter", () => {
    // What move 1 would have done instead: pushed a page of front matter
    // across the opener, so that a chapter began with something other than
    // its own first day. Every opener here is followed by its day, and no
    // photograph was brought back (nothing was left out to bring), so the
    // page that fixed the hand came from splitting one of the day's own.
    for (const [i, page] of volume.pages.entries()) {
      if (page.kind === "chapter") expect(volume.pages[i + 1].kind).toBe("day");
    }
    expect(book.warnings.some((w) => w.code === "brought-back-for-gap")).toBe(false);
  });

  test("no blank ever lands inside a day", () => neverInsideADay(volume));
});

describe("move 3 — a left-out photograph comes back instead", () => {
  // A budget the trip overruns, so the planner leaves photographs out and the
  // solver has a pool to draw on.
  // Every day paced down to its floor of two photographs, so no page of the
  // day before the chapter can be split either: bringing one back is the
  // only move left before a blank.
  const days = [
    ...Array.from({ length: 8 }, (_, i) =>
      day(i, Array.from({ length: 14 }, (_, n) => photo(i * 100 + n))),
    ),
    ...Array.from({ length: 9 }, (_, i) =>
      day(8 + i, Array.from({ length: 14 }, (_, n) => photo(800 + i * 100 + n)), {
        country: "Austria",
        countryCode: "AT",
      }),
    ),
  ];
  const book = planBook(source(days), SPEC, { ...DEFAULT_OPTIONS, photoBudget: "highlights" });
  const [volume] = book.volumes;

  test("the photograph is printed, and says why it is back", () => {
    const back = book.warnings.filter((w) => w.code === "brought-back-for-gap");
    expect(back.length, outline(volume).join("\n")).toBeGreaterThan(0);
    const printed = new Set(photosIn(volume).map((p) => p.photo.webSrc));
    for (const warning of back) {
      for (const src of warning.photos ?? []) expect(printed.has(src)).toBe(true);
    }
  });

  test("and it is no longer counted as left out", () => {
    const back = book.warnings.flatMap((w) => (w.code === "brought-back-for-gap" ? w.photos ?? [] : []));
    const out = book.warnings.flatMap((w) => (w.code.startsWith("left-out-") ? w.photos ?? [] : []));
    for (const src of back) expect(out).not.toContain(src);
  });

  test("no blank ever lands inside a day", () => neverInsideADay(volume));
});

describe("move 4 — a blank, where a printed book would have one", () => {
  // Every day arranged by hand, so no photo page may be split, and every
  // photograph printed, so nothing can come back: the solver runs out of
  // moves and has to spend a leaf.
  const days = [
    ...Array.from({ length: 3 }, (_, i) => day(i, [photo(i * 10), photo(i * 10 + 1)])),
    ...Array.from({ length: 3 }, (_, i) =>
      day(3 + i, [photo(100 + i * 10), photo(101 + i * 10)], { country: "Austria", countryCode: "AT" }),
    ),
    ...Array.from({ length: 3 }, (_, i) =>
      day(6 + i, [photo(200 + i * 10), photo(201 + i * 10)], { country: "Slovakia", countryCode: "SK" }),
    ),
  ];
  const arranged: Record<string, DayPlan> = {};
  for (const d of days) arranged[d.date] = { photos: d.photos.map((p) => p.webSrc as string) };
  const book = planBook(source(days), SPEC, { ...DEFAULT_OPTIONS, days: arranged });
  const [volume] = book.volumes;

  test("it sits behind the title page or behind a chapter opener", () => {
    const blanks = blanksIn(volume);
    // Padding at the end of a short book is B1908's business, not a gap.
    const last = volume.pages.map((p) => p.kind).lastIndexOf("colophon");
    const gaps = blanks.filter((b) => b.number - 1 < last);
    expect(gaps.length, outline(volume).join("\n")).toBeGreaterThan(0);
    for (const blank of gaps) {
      expect(volume.pages[blank.number - 2].kind).toMatch(/^(title|chapter)$/);
    }
  });

  test("and the book says which page it is and why", () => {
    const blanks = book.warnings.filter((w) => w.code === "blank-page");
    expect(blanks.length).toBeGreaterThan(0);
    for (const warning of blanks) {
      expect(volume.pages[(warning.page ?? 0) - 1].kind).toBe("blank");
      expect(["map", "chapter", "binding"]).toContain(warning.reason);
    }
  });

  test("no blank ever lands inside a day", () => neverInsideADay(volume));
});

describe("the two chart pages face each other", () => {
  const days = Array.from({ length: 6 }, (_, i) =>
    day(i, [photo(i * 10), photo(i * 10 + 1)], {
      transport: { mode: "car", from: "Here", to: "There" },
    }),
  );
  const book = planBook(
    source(days, {
      costs: {
        baseCurrency: "CHF",
        total: 600,
        preparation: 0,
        onTheRoad: 600,
        perDay: 100,
        byCategory: [{ category: "food", amount: 600 }],
        byCountry: [{ country: "Hungary", amount: 600, nights: 6 }],
        byDay: days.map((d, i) => ({ date: d.date, amount: 100, cumulative: 100 * (i + 1) })),
      },
      weather: {
        measured: 6,
        missing: 0,
        byDay: days.map((d) => ({ date: d.date, tempMin: 8, tempMax: 21 })),
        sources: ["test"],
      },
    }),
    SPEC,
    { ...DEFAULT_OPTIONS, includeCharts: true },
  );
  const [volume] = book.volumes;

  test("the first of them is on a left-hand page, so the fold is not between them", () => {
    const charts = volume.pages.filter((p) => p.kind === "analytics");
    expect(charts).toHaveLength(2);
    expect(charts[0].side, outline(volume).join("\n")).toBe("left");
    expect(charts[1].number).toBe(charts[0].number + 1);
  });
});

describe("end padding", () => {
  // A short trip, a binder's minimum page count, and more photographs than
  // the budget prints: the leaves at the end go to the photographs before
  // they go to blank paper.
  const days = Array.from({ length: 4 }, (_, i) =>
    day(i, Array.from({ length: 20 }, (_, n) => photo(i * 100 + n))),
  );
  const book = planBook(source(days), SPEC, { ...DEFAULT_OPTIONS, photoBudget: "balanced" });
  const [volume] = book.volumes;

  test("brings photographs back before it pads with blanks", () => {
    expect(book.warnings.some((w) => w.code === "brought-back-for-gap")).toBe(true);
    expect(blanksIn(volume).length, outline(volume).join("\n")).toBe(0);
  });

  test("no blank ever lands inside a day", () => neverInsideADay(volume));
});
