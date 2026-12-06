import { describe, expect, test } from "vitest";
import {
  CAPTION_BAND_MM,
  INTRO_TOP_MM,
  clipToWidth,
  introFit,
  photoQuotas,
  planBook,
  typeScale,
  weatherLine,
  type BookDay,
  type BookPage,
  type BookPhoto,
  type BookSource,
} from "../src/engine/plan";
import { selectDayPhotos, BOOK_DUPLICATE_THRESHOLD } from "../src/engine/select";
import { BOOK_SIZES, contentBoxMm, defaultSpec, mm } from "../src/engine/spec";
import { DEFAULT_OPTIONS, PHOTO_BUDGET_TARGETS, parseOptions } from "../src/engine/options";
import { measure, wrap } from "../src/engine/text";

/**
 * B1978 — pacing, selection and the geometry the pacing exposed.
 *
 * The defect this file is written against is measurable rather than a matter
 * of taste: on the owner's own journal one Saturday carried forty photographs
 * and took seventeen of a fifty-page book, and fifteen of thirty trips gave a
 * single day more than a fifth of the whole thing. Nothing paced anything.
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
    country: "Portugal",
    countryCode: "PT",
    lat: 37.5,
    lng: -8.5,
    // Long enough that B2033's short-day rule never folds a day's next
    // photograph into its own page — these fixtures are about pacing and
    // grouping, and a day short enough to grow a second foot photograph
    // would change page counts and groupings out from under them.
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
      intro: "The plan was simple.",
    },
    travellers: ["A"],
    figures: [],
    days,
    route: [],
    madeOn: "2026-12-24",
    siteUrl: "https://example.test",
    ...over,
  };
}

// The real shape: one day with ten times the median, six ordinary ones.
const LOPSIDED = [
  day(0, Array.from({ length: 12 }, (_, i) => photo(100 + i))),
  day(1, [photo(200)]),
  day(2, Array.from({ length: 22 }, (_, i) => photo(300 + i))),
  day(3, Array.from({ length: 4 }, (_, i) => photo(400 + i))),
  day(4, Array.from({ length: 40 }, (_, i) => photo(500 + i))),
  day(5, Array.from({ length: 4 }, (_, i) => photo(600 + i))),
  day(6, [photo(700), photo(701)]),
];

describe("photoQuotas", () => {
  test("leaves a book alone when there is nothing to trim", () => {
    expect(photoQuotas([3, 4, 5], 60)).toEqual([3, 4, 5]);
  });

  test("adds up to the target, or to as much of it as the ceilings allow", () => {
    // Twelve even days: every seat can be filled, so the parts sum to the
    // whole and the largest-remainder pass is what makes them.
    expect(photoQuotas(Array(12).fill(10), 60).reduce((n, q) => n + q, 0)).toBe(60);
    // The lopsided trip cannot reach 60 without giving one day more than
    // twice its share, which is the thing the ceiling exists to refuse — so
    // it stops short rather than undoing itself, and the book is shorter.
    const sizes = LOPSIDED.map((d) => d.photos.length);
    const total = photoQuotas(sizes, 60).reduce((n, q) => n + q, 0);
    expect(total).toBeLessThanOrEqual(60);
    expect(total).toBeGreaterThan(40);
  });

  test("shares in proportion, and never takes a day below two", () => {
    const sizes = LOPSIDED.map((d) => d.photos.length);
    const quotas = photoQuotas(sizes, 60);
    // The forty-photograph day loses most; the one-photograph day keeps its
    // one, because a day cannot print a photograph it does not have.
    expect(quotas[4]).toBeLessThan(sizes[4]);
    expect(quotas[1]).toBe(1);
    expect(quotas[6]).toBe(2);
    for (const [i, q] of quotas.entries()) expect(q).toBeGreaterThanOrEqual(Math.min(2, sizes[i]));
  });

  test("no day takes more than twice its fair share", () => {
    const sizes = LOPSIDED.map((d) => d.photos.length);
    const target = 60;
    const quotas = photoQuotas(sizes, target);
    const ceiling = Math.floor((2 * target) / sizes.length);
    for (const [i, q] of quotas.entries()) expect(q).toBeLessThanOrEqual(Math.max(ceiling, Math.min(2, sizes[i])));
  });
});

describe("the budget paces the book", () => {
  const pagesFor = (budget?: "highlights" | "balanced" | "comprehensive") =>
    planBook(source(LOPSIDED), SPEC, {
      ...DEFAULT_OPTIONS,
      ...(budget ? { photoBudget: budget } : {}),
    }).volumes[0];

  test("comprehensive is what a book with no budget at all prints", () => {
    expect(JSON.stringify(pagesFor())).toBe(JSON.stringify(pagesFor("comprehensive")));
  });

  test("balanced prints fewer photographs than comprehensive, highlights fewer still", () => {
    const all = planBook(source(LOPSIDED), SPEC, DEFAULT_OPTIONS).photoCount;
    const balanced = planBook(source(LOPSIDED), SPEC, { ...DEFAULT_OPTIONS, photoBudget: "balanced" }).photoCount;
    const few = planBook(source(LOPSIDED), SPEC, { ...DEFAULT_OPTIONS, photoBudget: "highlights" }).photoCount;
    expect(all).toBe(85);
    expect(balanced).toBeLessThanOrEqual(PHOTO_BUDGET_TARGETS.balanced);
    expect(few).toBeLessThanOrEqual(PHOTO_BUDGET_TARGETS.highlights);
    expect(few).toBeLessThan(balanced);
  });

  test("no day takes a quarter of the book any more", () => {
    const share = (volume: ReturnType<typeof pagesFor>, date: string) =>
      volume.pages.filter((p) => (p.kind === "day" || p.kind === "photos") && p.date === date).length /
      volume.interiorPages;
    const worst = LOPSIDED[4].date;
    expect(share(pagesFor(), worst)).toBeGreaterThan(0.25);
    expect(share(pagesFor("balanced"), worst)).toBeLessThan(0.25);
  });

  test("every photograph left out is named, with a reason and its src", () => {
    const book = planBook(source(LOPSIDED), SPEC, { ...DEFAULT_OPTIONS, photoBudget: "balanced" });
    const room = book.warnings.filter((w) => w.code === "left-out-room");
    expect(room.length).toBe(85 - book.photoCount);
    for (const w of room) {
      expect(w.photos?.[0]).toMatch(/^\/@alex\/media\//);
      expect(w.date).toBeTruthy();
    }
  });

  test("a day the owner arranged by hand is not paced", () => {
    const pinned = LOPSIDED[4].photos.slice(0, 30).map((p) => p.webSrc!);
    const book = planBook(source(LOPSIDED), SPEC, {
      ...DEFAULT_OPTIONS,
      photoBudget: "balanced",
      days: { [LOPSIDED[4].date]: { photos: pinned } },
    });
    const printed = book.volumes[0].pages.flatMap((p) =>
      p.kind === "photos" ? p.placements.map((x) => x.photo.webSrc) : p.kind === "day" && p.photo ? [p.photo.photo.webSrc] : [],
    );
    for (const src of pinned) expect(printed).toContain(src);
  });

  /**
   * B1982 — "Keep this" on the receipt used to write the day's whole photo
   * list, which took the day out of the pacing altogether: one tap added
   * fourteen pages. `keep` pins one photograph and the day keeps its quota.
   */
  describe("a pinned photograph", () => {
    const worst = LOPSIDED[4];
    const budget = { ...DEFAULT_OPTIONS, photoBudget: "balanced" as const };
    const printedOf = (options: typeof budget) =>
      planBook(source(LOPSIDED), SPEC, options)
        .volumes[0].pages.flatMap((p) =>
          p.kind === "photos"
            ? p.placements.map((x) => x.photo.webSrc)
            : p.kind === "day" && p.photo
            ? [p.photo.photo.webSrc]
            : [],
        );

    // The last frame of the forty-photograph day: deep in the tail, so the
    // greedy pass has no reason to pick it.
    const tail = worst.photos[worst.photos.length - 1].webSrc!;

    test("survives a tight budget the day would otherwise have lost it to", () => {
      expect(printedOf(budget)).not.toContain(tail);
      const kept = printedOf({ ...budget, days: { [worst.date]: { keep: [tail] } } });
      expect(kept).toContain(tail);
    });

    test("counts against the day's quota, so the day still loses others", () => {
      const before = planBook(source(LOPSIDED), SPEC, budget);
      const after = planBook(source(LOPSIDED), SPEC, {
        ...budget,
        days: { [worst.date]: { keep: [tail] } },
      });
      // Same number of photographs in the book, and that day still leaves
      // most of its own out — the pin bought a place, it did not buy the day
      // its way out of the pacing.
      expect(after.photoCount).toBe(before.photoCount);
      const printed = printedOf({ ...budget, days: { [worst.date]: { keep: [tail] } } }).filter((src) =>
        worst.photos.some((p) => p.webSrc === src),
      );
      expect(printed.length).toBeLessThan(worst.photos.length);
      expect(after.volumes[0].interiorPages).toBeLessThanOrEqual(before.volumes[0].interiorPages + 2);
    });
  });

  test("the day's own order survives being trimmed", () => {
    const book = planBook(source(LOPSIDED), SPEC, { ...DEFAULT_OPTIONS, photoBudget: "balanced" });
    const printed = book.volumes[0].pages
      .filter((p) => p.kind === "photos" && p.date === LOPSIDED[2].date)
      .flatMap((p) => (p.kind === "photos" ? p.placements.map((x) => Number(x.photo.file.match(/\d+/)![0])) : []));
    // Every page of a day comes after the day's own page and in media order;
    // the hero and the shared photo are drawn from it, so this checks what is
    // left rather than the whole day.
    expect([...printed].sort((a, b) => a - b)).toEqual(printed);
  });
});

describe("selectDayPhotos", () => {
  const candidate = (n: number, over: Record<string, unknown> = {}) => ({
    photo: photo(n, (over.photo as Partial<BookPhoto>) ?? {}),
    ...(over.phash ? { phash: over.phash as string } : {}),
    ...(over.brightness !== undefined ? { brightness: over.brightness as number } : {}),
    ...(over.entropy !== undefined ? { entropy: over.entropy as number } : {}),
  });

  test("drops a screenshot and says so", () => {
    const out = selectDayPhotos([candidate(1, { photo: { tags: ["screenshot"] } }), candidate(2)]);
    expect(out.photos.map((p) => p.file)).toEqual(["p2.jpg"]);
    expect(out.omitted[0].code).toBe("left-out-screenshot");
    expect(out.omitted[0].src).toBe("/@alex/media/test-trip/day/1.jpg");
  });

  test("keeps the first piece of paper and drops the rest", () => {
    const out = selectDayPhotos([
      candidate(1, { photo: { tags: ["document"] } }),
      candidate(2, { photo: { tags: ["document"] } }),
      candidate(3, { photo: { tags: ["document"] } }),
    ]);
    expect(out.photos.map((p) => p.file)).toEqual(["p1.jpg"]);
    expect(out.omitted.map((o) => o.code)).toEqual(["left-out-document", "left-out-document"]);
  });

  test("dark alone and flat alone are both kept — only the conjunction goes", () => {
    const kept = selectDayPhotos([
      candidate(1, { brightness: 0.05, entropy: 7.5 }),
      candidate(2, { brightness: 0.4, entropy: 4.2 }),
    ]);
    expect(kept.omitted).toEqual([]);
    const gone = selectDayPhotos([candidate(3, { brightness: 0.05, entropy: 4.2 })]);
    expect(gone.omitted[0].code).toBe("left-out-dark");
  });

  test("a photograph under 1200px cannot print at any size here", () => {
    const out = selectDayPhotos([candidate(1, { photo: { width: 900, height: 1200 } })]);
    expect(out.photos).toEqual([]);
    expect(out.omitted[0].code).toBe("left-out-small");
  });

  /**
   * The threshold is measured, not chosen: over the owner's 1,563
   * photographs, within-day pairs have a 1st percentile of 28 bits and random
   * cross-day pairs one of 46, so 12 sits in a gap sixteen bits wide.
   */
  test("near-duplicates within a day keep one frame, and it is the captioned one", () => {
    const a = "0f1e3c78f0e1c387" + "1e3c78f0e1c3870f";
    // Two bits different on the first axis, none on the second.
    const b = "0f1e3c78f0e1c386" + "1e3c78f0e1c3870e";
    const out = selectDayPhotos([
      candidate(1, { phash: a }),
      candidate(2, { phash: b, photo: { caption: "The one we kept" } }),
    ]);
    expect(out.photos.map((p) => p.file)).toEqual(["p2.jpg"]);
    expect(out.omitted[0].code).toBe("left-out-duplicate");
    expect(BOOK_DUPLICATE_THRESHOLD).toBe(12);
  });

  test("a pinned photograph survives the junk rules and the twins — B1982", () => {
    const junk = selectDayPhotos(
      [candidate(1, { photo: { tags: ["screenshot"] } })],
      new Set(["/@alex/media/test-trip/day/1.jpg"]),
    );
    expect(junk.photos.map((p) => p.file)).toEqual(["p1.jpg"]);
    expect(junk.omitted).toEqual([]);

    const a = "0f1e3c78f0e1c378" + "1e3c78f0e1c3870f";
    const b = "0f1e3c78f0e1c378" + "1e3c78f0e1c3870e";
    const twins = selectDayPhotos(
      [candidate(1, { phash: a }), candidate(2, { phash: b, photo: { caption: "Better frame" } })],
      new Set(["/@alex/media/test-trip/day/1.jpg"]),
    );
    expect(twins.photos.map((p) => p.file)).toEqual(["p1.jpg"]);
    expect(twins.omitted.map((o) => o.src)).toEqual(["/@alex/media/test-trip/day/2.jpg"]);
  });

  test("a photograph with no hash takes part in no de-duplication", () => {
    const out = selectDayPhotos([candidate(1), candidate(2)]);
    expect(out.photos).toHaveLength(2);
  });
});

describe("the caption band", () => {
  const portrait = (n: number, over: Partial<BookPhoto> = {}) =>
    photo(n, { width: 3000, height: 4000, ...over });

  /**
   * Long enough that `expandToMinimum` is not the thing deciding the pages:
   * a short book is grown by splitting multi-photograph pages apart, which
   * takes every trio in it back to pairs and singles.
   */
  const bookWith = (captionOn: string | undefined) =>
    planBook(
      source(
        Array.from({ length: 14 }, (_, i) =>
          day(i, [
            portrait(i * 10 + 1),
            portrait(i * 10 + 2, i === 1 && captionOn ? { caption: captionOn } : {}),
            portrait(i * 10 + 3),
            portrait(i * 10 + 4),
          ]),
        ),
      ),
      SPEC,
      DEFAULT_OPTIONS,
    );

  const trioOf = (book: ReturnType<typeof planBook>) => {
    const page = book.volumes[0].pages.find(
      (p) => p.kind === "photos" && p.layout === "trio-portrait" && p.placements.some((x) => x.caption),
    );
    if (page?.kind !== "photos") throw new Error("no captioned trio page");
    return page;
  };

  test("a row of three has equal clip heights even though only one is captioned", () => {
    const trio = trioOf(bookWith("A caption"));
    const heights = trio.placements.map((p) => p.clip.height);
    expect(heights).toHaveLength(3);
    for (const h of heights) expect(h).toBeCloseTo(heights[0], 6);
  });

  test("and the band the row loses is five millimetres, not fifteen", () => {
    const trio = trioOf(bookWith("A caption"));
    const c = contentBoxMm(SPEC, trio.side);
    expect(CAPTION_BAND_MM).toBe(5);
    expect(trio.placements[0].captionBox?.height).toBe(CAPTION_BAND_MM);
    expect(trio.placements[0].clip.height).toBeCloseTo(c.height - CAPTION_BAND_MM, 6);
  });

  test("a caption too long for the band is warned about rather than cut in silence", () => {
    const long =
      "A caption so long that it cannot possibly be set on one line of the narrow band of paper " +
      "reserved above a photograph in this book, however small the type is";
    expect(bookWith(long).warnings.some((w) => w.code === "caption-truncated")).toBe(true);
    expect(bookWith("Short").warnings.some((w) => w.code === "caption-truncated")).toBe(false);
  });
});

describe("a feature page keeps the gutter on both sides of the fold", () => {
  test("a verso feature stops the gutter's width short of the spine", () => {
    const wide = Array.from({ length: 8 }, (_, i) => photo(i, { width: 4000, height: 3000 }));
    const book = planBook(source([day(0, wide.slice(0, 2)), day(1, [wide[2]]), day(2, [wide[3]])]), SPEC, {
      ...DEFAULT_OPTIONS,
      days: Object.fromEntries([0, 1, 2].map((i) => [day(i, []).date, { layout: "single" as const }])),
    });
    const features = book.volumes[0].pages.filter((p) => p.kind === "photos" && p.layout === "feature");
    expect(features.length).toBeGreaterThan(0);
    for (const page of features) {
      if (page.kind !== "photos") continue;
      const slot = page.placements[0].clip;
      const spineEdge = page.side === "left" ? slot.x + slot.width : SPEC.size.trimWidthMm - (slot.x + slot.width);
      const fromSpine = page.side === "left" ? SPEC.size.trimWidthMm - spineEdge : slot.x;
      expect(fromSpine).toBeCloseTo(SPEC.gutterMm, 6);
    }
  });
});

describe("the introduction runs on instead of off the paper", () => {
  const LONG = Array.from({ length: 101 }, (_, i) => `Line ${i + 1} of an introduction that somebody actually wrote.`).join("\n\n");

  test("a 101-line introduction is more than one page, and nothing is lost", () => {
    const book = planBook(source([day(0, [photo(1)]), day(1, [photo(2)])], { trip: { id: "t", title: "T", start: "2026-01-01", end: "2026-01-02", intro: LONG } }), SPEC, DEFAULT_OPTIONS);
    const intros = book.volumes[0].pages.filter((p) => p.kind === "intro");
    expect(intros.length).toBeGreaterThan(1);
    const drawn = intros.flatMap((p) => (p.kind === "intro" ? p.lines : []));
    const fit = introFit(LONG, SPEC);
    expect(drawn).toEqual(fit.lines);
  });

  test("and no page holds more lines than fit above the trim", () => {
    const book = planBook(source([day(0, [photo(1)]), day(1, [photo(2)])], { trip: { id: "t", title: "T", start: "2026-01-01", end: "2026-01-02", intro: LONG } }), SPEC, DEFAULT_OPTIONS);
    const c = contentBoxMm(SPEC, "right");
    const type = typeScale(SPEC);
    const lineMm = (type.body * type.leading) / mm(1);
    for (const page of book.volumes[0].pages) {
      if (page.kind !== "intro") continue;
      expect(INTRO_TOP_MM + page.lines.length * lineMm).toBeLessThanOrEqual(c.height + 0.001);
    }
  });
});

/**
 * The keeper the audit asked for: **no string this book draws unwrapped
 * leaves its page.** Every one of these was drawn from a fixed corner with
 * nothing measuring it, and the worst real case filled 53% of its column —
 * which is why nobody had noticed, and is no argument that the next one will
 * not be 153%.
 */
describe("no drawn text box leaves its page", () => {
  const LONG_TITLE = "A day with a title that simply refuses to end before the margin does";
  const BOOKS = [
    planBook(source(LOPSIDED), SPEC, { ...DEFAULT_OPTIONS, photoBudget: "balanced" }),
    planBook(source(LOPSIDED), SPEC, DEFAULT_OPTIONS),
    planBook(
      source([
        day(0, [photo(1)], { title: LONG_TITLE, location: "A place whose name goes on and on and on and on and on", country: "The United Arab Emirates" }),
        day(1, [photo(2)], { transport: { mode: "car", from: "Somewhere with a very long name indeed", to: "Somewhere else with an equally long one" } }),
        day(2, [photo(3)], { country: "Portugal" }),
        day(3, [photo(4), photo(5)], { country: "Spain", countryCode: "ES" }),
        day(4, [photo(6), photo(7)], { country: "Spain", countryCode: "ES" }),
      ]),
      SPEC,
      DEFAULT_OPTIONS,
    ),
  ];

  /** Every string the renderer draws on one line, with the size it draws at. */
  function singleLines(page: BookPage, type: ReturnType<typeof typeScale>): [string, number][] {
    switch (page.kind) {
      case "day":
        return [
          [page.dateLabel, type.caption],
          [page.location, type.caption],
          ...(page.weather ? ([[page.weather, type.caption]] as [string, number][]) : []),
          ...(page.leg ? ([[page.leg.text, type.caption]] as [string, number][]) : []),
          ...page.captions.map((c): [string, number] => [c, type.caption]),
        ];
      case "chapter":
        return [
          [page.label, type.caption],
          [page.country, type.display],
          [page.dates, type.caption],
          [page.stats, type.caption],
        ];
      case "colophon":
        return page.lines.map((l): [string, number] => [l, type.body]);
      case "followers":
        return page.names.map((n): [string, number] => [n, type.body]);
      default:
        return [];
    }
  }

  test("every single-line string fits the column it is drawn in", () => {
    const type = typeScale(SPEC);
    for (const book of BOOKS) {
      for (const volume of book.volumes) {
        for (const page of volume.pages) {
          const c = contentBoxMm(SPEC, page.side);
          for (const [text, size] of singleLines(page, type)) {
            expect(measure(text, size) / mm(1), `${page.kind} p${page.number}: ${text}`).toBeLessThanOrEqual(
              c.width + 0.001,
            );
          }
        }
      }
    }
  });

  test("every wrapped block ends above the bottom of its page", () => {
    const type = typeScale(SPEC);
    for (const book of BOOKS) {
      for (const volume of book.volumes) {
        for (const page of volume.pages) {
          if (page.kind !== "intro") continue;
          const c = contentBoxMm(SPEC, page.side);
          const lineMm = (type.body * type.leading) / mm(1);
          expect(INTRO_TOP_MM + page.lines.length * lineMm).toBeLessThanOrEqual(c.height + 0.001);
          for (const line of page.lines) {
            expect(wrap(line, type.body, mm(c.width)).length).toBeLessThanOrEqual(1);
          }
        }
      }
    }
  });
});

describe("clipToWidth", () => {
  test("leaves a string that fits exactly as it is", () => {
    expect(clipToWidth("Budapest", 9.6, 100)).toBe("Budapest");
  });

  test("clips with an ellipsis and never returns something wider", () => {
    const long = "A place name that has no intention of stopping any time soon at all";
    const out = clipToWidth(long, 9.6, 20);
    expect(out.endsWith("…")).toBe(true);
    expect(measure(out, 9.6) / mm(1)).toBeLessThanOrEqual(20.001);
  });
});

describe("the day page carries its own weather reading", () => {
  test("a range, rain only when it rained, and nothing at all when nobody measured", () => {
    expect(weatherLine({ tempMin: 17.4, tempMax: 24.2 })).toBe("17–24 °C");
    expect(weatherLine({ tempMin: 17, tempMax: 24, precipitation: 3.2 })).toBe("17–24 °C  ·  3 mm");
    expect(weatherLine({ tempMin: 17, tempMax: 24, precipitation: 0 })).toBe("17–24 °C");
    expect(weatherLine({})).toBeUndefined();
    expect(weatherLine(undefined)).toBeUndefined();
  });

  test("the page prints the reading of its own day and no other", () => {
    const days = [day(0, [photo(1)]), day(1, [photo(2)])];
    const book = planBook(
      source(days, {
        weather: {
          measured: 1,
          missing: 1,
          byDay: [{ date: days[0].date, tempMin: 12, tempMax: 21 }, { date: days[1].date }],
          sources: ["Open-Meteo"],
        },
      }),
      SPEC,
      DEFAULT_OPTIONS,
    );
    const pages = book.volumes[0].pages.filter((p) => p.kind === "day");
    const first = pages.find((p) => p.kind === "day" && p.date === days[0].date);
    const second = pages.find((p) => p.kind === "day" && p.date === days[1].date);
    expect(first?.kind === "day" && first.weather).toBe("12–21 °C");
    expect(second?.kind === "day" && second.weather).toBeUndefined();
  });
});

describe("photoBudget reads back", () => {
  const round = (options: Record<string, unknown>) => parseOptions(options, ["square"]);

  test("through parseOptions, and absent stays absent", () => {
    const base = { ...DEFAULT_OPTIONS, size: "square" } as unknown as Record<string, unknown>;
    expect(round(base)?.photoBudget).toBeUndefined();
    for (const budget of ["highlights", "balanced", "comprehensive"]) {
      expect(round({ ...base, photoBudget: budget })?.photoBudget).toBe(budget);
    }
  });

  test("and a budget nobody has heard of is refused rather than repaired", () => {
    const base = { ...DEFAULT_OPTIONS, size: "square" } as unknown as Record<string, unknown>;
    expect(round({ ...base, photoBudget: "everything" })).toBeNull();
    expect(round({ ...base, photoBudget: 3 })).toBeNull();
  });
});
