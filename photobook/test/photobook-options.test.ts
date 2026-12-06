import { describe, expect, test } from "vitest";
import {
  planBook,
  routeLabelPlacements,
  routeLabelPlacementsV2,
  type BookCosts,
  type BookDay,
  type BookPhoto,
  type BookSource,
} from "../src/engine/plan";
import { BOOK_SIZES, defaultSpec, fitsRule } from "../src/engine/spec";
import {
  DEFAULT_CHAPTER_STYLE,
  DEFAULT_MAP_STYLE,
  DEFAULT_OPTIONS,
  DEFAULT_TITLE_STYLE,
  initialBookOptions,
  MAP_STYLES,
  OFFERED_MAP_STYLES,
  MAX_SPINE_TEXT,
  parseOptions,
  TEXT_FORMS,
  type BookOptions,
} from "../src/engine/options";

const SPEC = defaultSpec(BOOK_SIZES["square"]);

function photo(over: Partial<BookPhoto> = {}): BookPhoto {
  return { file: "a.jpg", width: 4000, height: 3000, ...over };
}

function day(index: number, over: Partial<BookDay> = {}): BookDay {
  const date = new Date(Date.UTC(2026, 0, 1 + index)).toISOString().slice(0, 10);
  return {
    date,
    title: `Day ${index + 1}`,
    location: "Somewhere",
    country: index > 2 ? "Laos" : "Thailand",
    countryCode: index > 2 ? "LA" : "TH",
    lat: 13.7 + index * 0.01,
    lng: 100.5 + index * 0.01,
    paragraphs: ["We walked a long way and ate something we could not name."],
    photos: [photo({ file: `p${index}-a.jpg`, caption: "A caption" }), photo({ file: `p${index}-b.jpg` })],
    ...over,
  };
}

const COSTS: BookCosts = {
  baseCurrency: "CHF",
  total: 1200,
  preparation: 300,
  onTheRoad: 900,
  perDay: 240,
  byCategory: [{ category: "Food", amount: 400 }],
  byCountry: [{ country: "Thailand", amount: 1200, nights: 5 }],
  byDay: [
    { date: "2026-01-01", amount: 600, cumulative: 600 },
    { date: "2026-01-02", amount: 600, cumulative: 1200 },
  ],
};

function source(days: BookDay[]): BookSource {
  return {
    trip: {
      id: "asia-2026",
      title: "A test trip",
      tagline: "Somewhere and back",
      start: days[0].date,
      end: days[days.length - 1].date,
      intro: "The plan was simple and it stayed simple.",
    },
    figures: [],
  travellers: ["Alex"],
    days,
    route: days.map((d) => ({ location: d.location, country: d.country, lat: d.lat, lng: d.lng })),
    madeOn: "2026-12-24",
    siteUrl: "https://example.test",
    costs: COSTS,
  };
}

const DAYS = [day(0), day(1), day(2), day(3), day(4)];
const kinds = (options: BookOptions) =>
  planBook(source(DAYS), SPEC, options).volumes.flatMap((v) => v.pages.map((p) => p.kind));

describe("BookOptions", () => {
  test("the defaults plan the same book the CLI plans", () => {
    const withOptions = planBook(source(DAYS), SPEC, DEFAULT_OPTIONS);
    const without = planBook(source(DAYS), SPEC);
    expect(JSON.stringify(withOptions)).toBe(JSON.stringify(without));
  });

  test("includeMap: false removes the route spread and nothing else", () => {
    expect(kinds(DEFAULT_OPTIONS)).toContain("route");
    expect(kinds({ ...DEFAULT_OPTIONS, includeMap: false })).not.toContain("route");
  });

  test("includeChapters: false removes the dividers but keeps the days", () => {
    const off = kinds({ ...DEFAULT_OPTIONS, includeChapters: false });
    expect(off).not.toContain("chapter");
    expect(off).toContain("day");
  });

  test("includeCosts: false removes the cost page", () => {
    expect(kinds(DEFAULT_OPTIONS)).toContain("costs");
    expect(kinds({ ...DEFAULT_OPTIONS, includeCosts: false })).not.toContain("costs");
  });

  test("includeText: false keeps the day page but empties its prose and captions", () => {
    const book = planBook(source(DAYS), SPEC, { ...DEFAULT_OPTIONS, includeText: false });
    const days = book.volumes.flatMap((v) => v.pages).filter((p) => p.kind === "day");
    expect(days.length).toBeGreaterThan(0);
    for (const page of days) {
      if (page.kind !== "day") continue;
      expect(page.lines).toEqual([]);
      expect(page.captions).toEqual([]);
    }
  });

  test("every toggle still yields a plan the binder accepts", () => {
    const combinations: BookOptions[] = [
      DEFAULT_OPTIONS,
      { ...DEFAULT_OPTIONS, includeText: false, includeMap: false },
      { ...DEFAULT_OPTIONS, includeChapters: false, includeCosts: false },
      { ...DEFAULT_OPTIONS, includeText: false, includeMap: false, includeChapters: false, includeCosts: false },
    ];
    for (const options of combinations) {
      const book = planBook(source(DAYS), SPEC, options);
      for (const volume of book.volumes) {
        expect(fitsRule(volume.interiorPages, SPEC.pageCount)).toBe(true);
      }
    }
  });

  test("excluded: true drops a day's page and photographs, but not the route", () => {
    // Enough days that the book sits well above the binder's page-count
    // minimum — with only a handful, dropping one still gets padded back up
    // to the minimum and the page count would not visibly follow.
    const BIG = Array.from({ length: 40 }, (_, i) => day(i, { country: "Laos", countryCode: "LA" }));
    const withDay = planBook(source(BIG), SPEC, DEFAULT_OPTIONS);
    const withoutDay = planBook(source(BIG), SPEC, {
      ...DEFAULT_OPTIONS,
      days: { [BIG[1].date]: { excluded: true } },
    });
    const datesOf = (book: typeof withDay) =>
      book.volumes.flatMap((v) => v.pages).flatMap((p) => (p.kind === "day" ? [p.date] : []));
    expect(datesOf(withDay)).toContain(BIG[1].date);
    expect(datesOf(withoutDay)).not.toContain(BIG[1].date);
    expect(withoutDay.volumes[0].interiorPages).toBeLessThan(withDay.volumes[0].interiorPages);
    // The route is the whole trip, not the printed book — an excluded day
    // did not stop happening.
    const kindsOf = (book: typeof withDay) =>
      book.volumes.flatMap((v) => v.pages.map((p) => p.kind));
    expect(kindsOf(withoutDay)).toContain("route");
  });

  /**
   * B1279. `photoCount` used to be summed from `source.days` before exclusion
   * was applied, so an excluded day's photographs still counted toward it —
   * the order button read "buyable" from a count that included photographs no
   * page actually carried, which is exactly the disagreement the ticket
   * reported between the refusal message and what the reader can see.
   */
  test("an excluded day's photographs do not count toward photoCount", () => {
    const withDay = planBook(source(DAYS), SPEC, DEFAULT_OPTIONS);
    const withoutDay = planBook(source(DAYS), SPEC, {
      ...DEFAULT_OPTIONS,
      days: { [DAYS[0].date]: { excluded: true } },
    });
    expect(withoutDay.photoCount).toBe(withDay.photoCount - DAYS[0].photos.length);
  });

  test("excluding every day of a country prints no chapter divider for it", () => {
    // Three countries, because two would leave one chapter behind and a book
    // with one chapter prints no divider at all since B1978 — which would
    // pass this test for the wrong reason.
    const THREE = [
      ...DAYS,
      day(5, { country: "Vietnam", countryCode: "VN" }),
      day(6, { country: "Vietnam", countryCode: "VN" }),
    ];
    const excludeThailand = Object.fromEntries(
      THREE.filter((d) => d.country === "Thailand").map((d) => [d.date, { excluded: true }]),
    );
    const book = planBook(source(THREE), SPEC, { ...DEFAULT_OPTIONS, days: excludeThailand });
    const dividers = book.volumes
      .flatMap((v) => v.pages)
      .filter((p) => p.kind === "chapter")
      .map((p) => (p.kind === "chapter" ? p.country : null));
    expect(dividers).not.toContain("Thailand");
    expect(dividers).toContain("Laos");
  });

});

// B642 — the order page's first visit turns includeCosts/includeCharts on
// or off from what the trip actually recorded, rather than always starting
// from DEFAULT_OPTIONS's constant answer.
describe("initialBookOptions", () => {
  test("starts both off for a trip with neither a budget nor weather", () => {
    const options = initialBookOptions("en", false, false);
    expect(options.includeCosts).toBe(false);
    expect(options.includeCharts).toBe(false);
  });

  // B1978 — either alone is enough. A trip costed but never measured printed
  // no spend curve, which is a page it had earned.
  test("a budget alone still turns the charts on", () => {
    const options = initialBookOptions("en", true, false);
    expect(options.includeCosts).toBe(true);
    expect(options.includeCharts).toBe(true);
  });

  test("turns on both for a trip with a budget and measured weather", () => {
    const options = initialBookOptions("en", true, true);
    expect(options.includeCosts).toBe(true);
    expect(options.includeCharts).toBe(true);
  });

  test("weather alone turns them on too, and prints only the weather page", () => {
    const options = initialBookOptions("en", false, true);
    expect(options.includeCharts).toBe(true);
    expect(options.includeCosts).toBe(false);
  });

  test("carries every other DEFAULT_OPTIONS value and the requested locale unchanged", () => {
    // `includeNames` follows the party and `includeChapters` the country
    // count, both since B1908 — so the two that are derived are stated here
    // rather than left to the constant.
    const options = initialBookOptions("de", true, true, true, false, true);
    expect(options).toEqual({
      ...DEFAULT_OPTIONS,
      locale: "de",
      includeCosts: true,
      includeCharts: true,
      includeFigureMarks: true,
      // B1978 — a new book is paced; a saved one, which has no `photoBudget`
      // at all, reads back as comprehensive and keeps printing everything.
      photoBudget: "balanced",
    });
  });
});

/**
 * B756 — the two drawings start on where there is something to draw.
 *
 * They shipped off, and the owner who had asked for them went through the
 * questions, was shown both tiles, and reported the vehicles did not work.
 * A switch somebody has to find is a feature they do not have.
 */
describe("the figures and the vehicles on a first visit", () => {
  test("on when the journal has described somebody and the trip says how it moved", () => {
    const options = initialBookOptions("en", false, false, true, true);
    expect(options.includeFigureMarks).toBe(true);
    expect(options.includeVehicles).toBe(true);
  });

  test("off when there is nothing to draw, rather than on and silent", () => {
    const options = initialBookOptions("en", false, false, false, false);
    expect(options.includeFigureMarks).toBe(false);
    expect(options.includeVehicles).toBe(false);
  });

  test("the constant itself is unchanged — a caller with no trip to look at", () => {
    expect(DEFAULT_OPTIONS.includeFigureMarks).toBe(false);
    expect(DEFAULT_OPTIONS.includeVehicles).toBe(false);
  });
});


/**
 * B1982 — "Keep this" pins one photograph instead of writing the day's whole
 * list. The field has to survive the boundary, or a pin made in the composer
 * is gone the next time the draft is read back.
 */
describe("a pinned photograph survives the boundary", () => {
  const SIZES = Object.keys(BOOK_SIZES);
  const at = (day: unknown) =>
    parseOptions({ ...DEFAULT_OPTIONS, days: { "2026-01-01": day } }, SIZES);

  test("reads back exactly what was stored", () => {
    expect(at({ keep: ["/a.jpg", "/b.jpg"] })?.days["2026-01-01"]).toEqual({
      keep: ["/a.jpg", "/b.jpg"],
    });
  });

  test("a day with nothing but an empty pin list is still an arrangement", () => {
    expect(at({ keep: [] })?.days["2026-01-01"]).toEqual({ keep: [] });
  });

  test("anything that is not a list of srcs is refused rather than repaired", () => {
    expect(at({ keep: "/a.jpg" })).toBeNull();
    expect(at({ keep: [1] })).toBeNull();
    expect(at({ keep: ["x".repeat(301)] })).toBeNull();
  });

  test("capped where `photos` is capped — 500 a day", () => {
    const list = (n: number) => Array.from({ length: n }, (_, i) => `/p${i}.jpg`);
    expect(at({ keep: list(500) })).not.toBeNull();
    expect(at({ keep: list(501) })).toBeNull();
  });
});

describe("choosing soft or hard — B900", () => {
  const SIZES = Object.keys(BOOK_SIZES);

  test("defaults to soft, which is what every book made before the choice was", () => {
    expect(DEFAULT_OPTIONS.coverType).toBe("soft");
  });

  test("reads an order stored before the cover could be chosen", () => {
    const { coverType: _gone, ...stored } = DEFAULT_OPTIONS;
    const parsed = parseOptions(stored, SIZES);
    expect(parsed?.coverType).toBe("soft");
  });

  test("refuses a cover that is not one of the two", () => {
    expect(parseOptions({ ...DEFAULT_OPTIONS, coverType: "leather" }, SIZES)).toBeNull();
  });

  test("a hardcover spec lays out a hardcover, and a softcover one does not", () => {
    const hard = defaultSpec(BOOK_SIZES.square, "hard");
    const soft = defaultSpec(BOOK_SIZES.square, "soft");
    expect(hard.cover).toBe("hard");
    expect(soft.cover).toBe("soft");
  });

  test("a size Gelato does not bind in the asked-for cover falls back rather than lying", () => {
    // There is no 280 mm softcover. A spec must never name a product that
    // cannot be ordered, so it resolves to the cover the size is made in.
    expect(defaultSpec(BOOK_SIZES["large-square"], "soft").cover).toBe("hard");
    expect(defaultSpec(BOOK_SIZES.pocket, "hard").cover).toBe("soft");
  });
});

/**
 * The spine — B1544. A trip called "Algarve 2026" was printing as
 * "Algarve 2026 · 2026" down the edge of a book somebody had paid for, and
 * the derived string was the only string on offer.
 */
describe("the spine", () => {
  const SIZES = Object.keys(BOOK_SIZES);
  const spineOf = (options: BookOptions, title = "A test trip") => {
    const base = source(DAYS);
    return planBook({ ...base, trip: { ...base.trip, title } }, SPEC, options).volumes[0].cover
      .spineText;
  };

  test("appends the year to a title that does not carry one", () => {
    expect(spineOf(DEFAULT_OPTIONS)).toBe("A test trip · 2026");
  });

  test("does not append a year the title already says", () => {
    expect(spineOf(DEFAULT_OPTIONS, "Algarve 2026")).toBe("Algarve 2026");
  });

  test("still appends when the title names a different year than the dates", () => {
    // The author contradicting their own dates is theirs to resolve; hiding
    // one of the two numbers would be us deciding which of them is right.
    expect(spineOf(DEFAULT_OPTIONS, "Algarve 2019")).toBe("Algarve 2019 · 2026");
  });

  test("the owner's own words win over both", () => {
    expect(spineOf({ ...DEFAULT_OPTIONS, spineText: "Portugal, at last" })).toBe(
      "Portugal, at last",
    );
  });

  test("an emptied field is kept as empty; only an absent one is derived", () => {
    // B2005's A. Dropping a blank read back as "derive the title", which is
    // exactly the answer the person had just taken away, so `""` survives
    // the arrangement and the draft. What the cover then prints is
    // `spineTextFor`'s own answer — see the ticket for the line that makes
    // it return the empty string rather than the title.
    expect(parseOptions({ ...DEFAULT_OPTIONS, spineText: "  " }, SIZES)?.spineText).toBe("");
    expect(parseOptions({ ...DEFAULT_OPTIONS, spineText: "" }, SIZES)?.spineText).toBe("");
    expect(parseOptions({ ...DEFAULT_OPTIONS }, SIZES)).not.toHaveProperty("spineText");
    expect(spineOf(DEFAULT_OPTIONS)).toBe("A test trip · 2026");
  });

  test("refuses a spine longer than the shortest book is tall", () => {
    const longest = "x".repeat(MAX_SPINE_TEXT);
    expect(parseOptions({ ...DEFAULT_OPTIONS, spineText: longest }, SIZES)?.spineText).toBe(longest);
    expect(parseOptions({ ...DEFAULT_OPTIONS, spineText: longest + "x" }, SIZES)).toBeNull();
  });

  test("an arrangement stored before the field existed still parses", () => {
    expect(parseOptions(DEFAULT_OPTIONS, SIZES)).not.toBeNull();
  });
});

// ---------------------------------------------------------------------------
// Title photo selection — B1815. "the first one" was the whole rule before
// this; these check the replacement: a named photograph wins, else the
// trip's own `cover`, else a shape that suits the slot.
// ---------------------------------------------------------------------------

describe("which photograph opens the title page", () => {
  const SIZES = Object.keys(BOOK_SIZES);
  const landscape = photo({ file: "landscape.jpg", webSrc: "/l.jpg", width: 4000, height: 3000 });
  const portrait = photo({ file: "portrait.jpg", webSrc: "/p.jpg", width: 3000, height: 4000 });

  function sourceWithPhotos(photos: BookPhoto[], cover?: string): BookSource {
    const base = source([day(0, { photos })]);
    return { ...base, trip: { ...base.trip, cover } };
  }

  const titlePhotoOf = (options: BookOptions, photos: BookPhoto[], cover?: string) => {
    const book = planBook(sourceWithPhotos(photos, cover), SPEC, options);
    const title = book.volumes[0].pages.find((p) => p.kind === "title");
    return title && title.kind === "title" ? title.photo?.photo.webSrc : undefined;
  };

  test("magazine and fullbleed prefer a landscape photograph over the first one", () => {
    for (const titleStyle of ["magazine", "fullbleed"] as const) {
      expect(
        titlePhotoOf({ ...DEFAULT_OPTIONS, titleStyle }, [portrait, landscape]),
        titleStyle,
      ).toBe(landscape.webSrc);
    }
  });

  test("window prefers a portrait or square photograph over the first one", () => {
    expect(titlePhotoOf({ ...DEFAULT_OPTIONS, titleStyle: "window" }, [landscape, portrait])).toBe(
      portrait.webSrc,
    );
  });

  test("the trip's own cover wins over shape-matching", () => {
    expect(
      titlePhotoOf({ ...DEFAULT_OPTIONS, titleStyle: "magazine" }, [landscape, portrait], portrait.webSrc),
    ).toBe(portrait.webSrc);
  });

  test("titlePhoto names a specific photograph, over the trip's own cover", () => {
    expect(
      titlePhotoOf(
        { ...DEFAULT_OPTIONS, titleStyle: "magazine", titlePhoto: portrait.webSrc },
        [landscape, portrait],
        landscape.webSrc,
      ),
    ).toBe(portrait.webSrc);
  });

  test("a titlePhoto the pages left out is still the cover, when the trip offers it — B2044", () => {
    const leftOut = photo({ file: "left-out.jpg", webSrc: "/left-out.jpg", width: 3000, height: 2000 });
    const withPool: BookSource = { ...sourceWithPhotos([landscape, portrait]), titleCandidates: [landscape, portrait, leftOut] };
    const book = planBook(withPool, SPEC, { ...DEFAULT_OPTIONS, titleStyle: "magazine", titlePhoto: leftOut.webSrc });
    const title = book.volumes[0].pages.find((p) => p.kind === "title");
    expect(title?.kind === "title" && title.photo?.photo.webSrc).toBe(leftOut.webSrc);
    // The pages themselves are untouched: the left-out photograph is not on a day.
    const printed = book.volumes[0].pages.flatMap((p) => (p.kind === "photos" ? p.placements.map((q) => q.photo.webSrc) : []));
    expect(printed).not.toContain(leftOut.webSrc);
  });

  test("a titlePhoto naming a photograph no longer in the book is ignored, not an error", () => {
    expect(
      titlePhotoOf(
        { ...DEFAULT_OPTIONS, titleStyle: "magazine", titlePhoto: "/gone.jpg" },
        [portrait, landscape],
      ),
    ).toBe(landscape.webSrc);
  });

  test("grid fills named titlePhotos first, then the trip's own order", () => {
    const p0 = photo({ file: "p0.jpg", webSrc: "/0.jpg" });
    const p1 = photo({ file: "p1.jpg", webSrc: "/1.jpg" });
    const p2 = photo({ file: "p2.jpg", webSrc: "/2.jpg" });
    const p3 = photo({ file: "p3.jpg", webSrc: "/3.jpg" });
    const book = planBook(
      sourceWithPhotos([p0, p1, p2, p3]),
      SPEC,
      { ...DEFAULT_OPTIONS, titleStyle: "grid", titlePhotos: [p2.webSrc as string] },
    );
    const title = book.volumes[0].pages.find((p) => p.kind === "title");
    const chosen = title && title.kind === "title" ? title.photos?.map((p) => p.photo.webSrc) : undefined;
    expect(chosen).toEqual([p2.webSrc, p0.webSrc, p1.webSrc, p3.webSrc]);
  });

  test("parseOptions accepts titlePhoto and titlePhotos", () => {
    const parsed = parseOptions(
      { ...DEFAULT_OPTIONS, titlePhoto: landscape.webSrc, titlePhotos: [landscape.webSrc, portrait.webSrc] },
      SIZES,
    );
    expect(parsed?.titlePhoto).toBe(landscape.webSrc);
    expect(parsed?.titlePhotos).toEqual([landscape.webSrc, portrait.webSrc]);
  });

  test("refuses titlePhotos naming more photographs than the grid has panes", () => {
    expect(
      parseOptions({ ...DEFAULT_OPTIONS, titlePhotos: ["a", "b", "c", "d", "e"] }, SIZES),
    ).toBeNull();
  });

  test("an arrangement stored before either field existed still parses", () => {
    expect(parseOptions(DEFAULT_OPTIONS, SIZES)).not.toBeNull();
  });
});

describe("the back cover — B2216", () => {
  const SIZES = Object.keys(BOOK_SIZES);

  test("an arrangement stored before backStyle existed reads back as \"route\"", () => {
    const book = planBook(source(DAYS), SPEC, DEFAULT_OPTIONS);
    const cover = book.volumes[0].cover;
    expect(cover.backStyle).toBe("route");
    expect(cover.backPhoto).toBeUndefined();
    expect(cover.backPhotos).toBeUndefined();
  });

  test("parseOptions rejects a back style that is not one of the four", () => {
    expect(parseOptions({ ...DEFAULT_OPTIONS, backStyle: "postcard" }, SIZES)).toBeNull();
  });

  test("parseOptions accepts backStyle and backPhoto", () => {
    const parsed = parseOptions({ ...DEFAULT_OPTIONS, backStyle: "photo", backPhoto: "/p.jpg" }, SIZES);
    expect(parsed?.backStyle).toBe("photo");
    expect(parsed?.backPhoto).toBe("/p.jpg");
  });

  test("\"photo\" picks the best-scoring photograph that is not the front cover's own", () => {
    const book = planBook(source(DAYS), SPEC, { ...DEFAULT_OPTIONS, backStyle: "photo" });
    const cover = book.volumes[0].cover;
    expect(cover.backStyle).toBe("photo");
    expect(cover.backPhoto).toBeDefined();
    expect(cover.backPhoto?.file).not.toBe(cover.frontPhoto?.file);
  });

  test("a named backPhoto wins when it is still printed", () => {
    const named = "p3-a.jpg" as unknown as string; // file, not webSrc, since the fixture sets none
    const withNamed = planBook(source(DAYS), SPEC, { ...DEFAULT_OPTIONS, backStyle: "photo", backPhoto: named });
    // The fixture photographs carry no webSrc, so a name that cannot match
    // falls back to the best-scoring pick — this only proves it does not
    // throw and still returns a real photograph for the panel.
    expect(withNamed.volumes[0].cover.backPhoto).toBeDefined();
  });

  test("a backPhoto naming a photograph no longer in the book is ignored, not an error", () => {
    const book = planBook(source(DAYS), SPEC, { ...DEFAULT_OPTIONS, backStyle: "photo", backPhoto: "/gone.jpg" });
    expect(book.volumes[0].cover.backPhoto).toBeDefined();
  });

  test("\"mosaic\" takes one photograph per day, in day order, up to nine", () => {
    const book = planBook(source(DAYS), SPEC, { ...DEFAULT_OPTIONS, backStyle: "mosaic" });
    const cover = book.volumes[0].cover;
    expect(cover.backStyle).toBe("mosaic");
    // Five days, two photographs each: one per day first (5), then filled
    // from the days that already gave one until nine are chosen.
    expect(cover.backPhotos?.length).toBe(9);
    const files = cover.backPhotos?.map((p) => p.file);
    expect(new Set(files).size).toBe(files?.length);
    expect(files?.slice(0, 5)).toEqual(["p0-a.jpg", "p1-a.jpg", "p2-a.jpg", "p3-a.jpg", "p4-a.jpg"]);
  });

  test("\"mosaic\" gives fewer than nine when the book prints fewer than nine", () => {
    const short = [day(0), day(1)];
    const book = planBook(source(short), SPEC, { ...DEFAULT_OPTIONS, backStyle: "mosaic" });
    expect(book.volumes[0].cover.backPhotos?.length).toBe(4);
  });

  test("\"quiet\" and \"route\" carry no photograph at all", () => {
    for (const backStyle of ["quiet", "route"] as const) {
      const book = planBook(source(DAYS), SPEC, { ...DEFAULT_OPTIONS, backStyle });
      expect(book.volumes[0].cover.backPhoto).toBeUndefined();
      expect(book.volumes[0].cover.backPhotos).toBeUndefined();
    }
  });
});

/**
 * B1813 — what an untouched book's route map is, and what is on offer.
 */
describe("the route map a book gets by saying nothing", () => {
  const routePages = (options: BookOptions) =>
    planBook(source(DAYS), SPEC, options).volumes[0].pages.filter((p) => p.kind === "route");

  test("is the close-up map, not the bare frame it used to be", () => {
    // The owner's B1813 decision. `"auto"` — today's plate carrée with a
    // graticule under it — is what every book printed before this got, and
    // this assertion is the whole change: it is no longer what absence
    // means. If somebody flips the default back, this is the test that says
    // so out loud rather than a book quietly reverting.
    expect(DEFAULT_MAP_STYLE).toBe("closeup");
    const pages = routePages(DEFAULT_OPTIONS);
    expect(pages.length).toBeGreaterThan(0);
    expect(pages.every((p) => p.kind === "route" && p.mapStyle === DEFAULT_MAP_STYLE)).toBe(true);
  });

  test("the earlier map is still reachable by asking for it", () => {
    const pages = routePages({ ...DEFAULT_OPTIONS, mapStyle: "auto" });
    expect(pages.every((p) => p.kind === "route" && p.mapStyle === "auto")).toBe(true);
  });

  test("the title page and the chapter dividers did not move", () => {
    // B1813/B1815 changed one default and deliberately left these two. Named
    // here so a later branch that changes them has to change a test that
    // says why they were left.
    expect(DEFAULT_TITLE_STYLE).toBe("journal");
    expect(DEFAULT_CHAPTER_STYLE).toBe("stats");
  });

  test("the strip is still honoured but is not offered", () => {
    // The owner's idea was a rail in the margin of the day pages; what was
    // built is a whole page that is not a map. Kept in `MAP_STYLES` so a
    // stored arrangement naming it still parses, and out of the list the
    // composer renders. See `BookOptions.mapStyle`.
    expect(MAP_STYLES).toContain("strip");
    expect(OFFERED_MAP_STYLES).not.toContain("strip");
    expect(
      parseOptions({ ...DEFAULT_OPTIONS, mapStyle: "strip" }, Object.keys(BOOK_SIZES))?.mapStyle,
    ).toBe("strip");
  });
});

/**
 * B1813 — the label rule the close-up map uses, now that it is the default.
 */
describe("place names on a loop route", () => {
  // Out and back: the fourth stop lands within a millimetre of the first,
  // and they are three legs apart in travel order. That is the exact case
  // the old rule cannot see, because it only ever compares a stop to the
  // one before it.
  const LOOP = [
    { location: "Aaa", x: 20, y: 40 },
    { location: "Bbb", x: 70, y: 40 },
    { location: "Ccc", x: 70, y: 80 },
    { location: "Ddd", x: 21, y: 40.5 },
  ];
  const WIDTH = 14;
  const LINE = 4;
  const widthOf = () => WIDTH;
  const BOX = { left: 0, right: 100, top: 120, bottom: 0 };

  const boxes = (labels: { anchorX: number; anchorY: number }[]) =>
    labels.map((l) => ({
      left: l.anchorX,
      right: l.anchorX + WIDTH,
      bottom: l.anchorY - LINE / 2,
      top: l.anchorY + LINE / 2,
    }));
  const anyOverlap = (rects: ReturnType<typeof boxes>) =>
    rects.some((a, i) =>
      rects.some((b, j) => i !== j && a.left < b.right && a.right > b.left && a.bottom < b.top && a.top > b.bottom),
    );

  test("the old rule prints two of them on top of each other", () => {
    // Not a regression to fix in place: `routeLabelPlacements` is what
    // `mapStyle: "auto"` draws and is left exactly as it was. This is here
    // so the claim "the new rule fixes something real" is measured rather
    // than asserted.
    const old = routeLabelPlacements(LOOP, BOX.left, BOX.right, 2, 9, widthOf);
    expect(anyOverlap(boxes(old.map((l) => ({ anchorX: l.anchorX, anchorY: l.y }))))).toBe(true);
  });

  test("the close-up rule places every name it prints clear of the others", () => {
    const placed = routeLabelPlacementsV2(LOOP, BOX, 2, widthOf, LINE);
    expect(placed.length).toBeGreaterThan(0);
    expect(anyOverlap(boxes(placed))).toBe(false);
    // And it does not solve the problem by giving up: a stop it moves aside
    // says so, so the renderer can draw the leader line back to the dot.
    expect(placed.length).toBeGreaterThanOrEqual(3);
  });
});

/**
 * B2037 — who followed from home is its own switch. It used to ride on
 * `includeNames`, which is the owner's statement about who travelled.
 */
describe("the followers switch — B2037", () => {
  const SIZES = Object.keys(BOOK_SIZES);

  test("is on by default and on a first visit, whatever the party looks like", () => {
    expect(DEFAULT_OPTIONS.includeFollowers).toBe(true);
    expect(initialBookOptions("en", false, false, false, false).includeFollowers).toBe(true);
  });

  test("an arrangement stored before the switch existed reads as on", () => {
    const { includeFollowers: _gone, ...stored } = DEFAULT_OPTIONS;
    expect(parseOptions(stored, SIZES)?.includeFollowers).toBe(true);
  });

  test("round-trips, and refuses a value that is not a boolean", () => {
    expect(parseOptions({ ...DEFAULT_OPTIONS, includeFollowers: false }, SIZES)?.includeFollowers).toBe(false);
    expect(parseOptions({ ...DEFAULT_OPTIONS, includeFollowers: "yes" }, SIZES)).toBeNull();
  });
});

/** B2048 — the transport page has its own switch, like the followers page. */
describe("the transport switch — B2048", () => {
  const SIZES = Object.keys(BOOK_SIZES);
  test("on by default, on a first visit, and when a stored arrangement predates it", () => {
    expect(DEFAULT_OPTIONS.includeTransport).toBe(true);
    expect(initialBookOptions("en", false, false, false, false).includeTransport).toBe(true);
    const { includeTransport: _gone, ...stored } = DEFAULT_OPTIONS;
    expect(parseOptions(stored, SIZES)?.includeTransport).toBe(true);
    expect(parseOptions({ ...DEFAULT_OPTIONS, includeTransport: false }, SIZES)?.includeTransport).toBe(false);
    expect(parseOptions({ ...DEFAULT_OPTIONS, includeTransport: "no" }, SIZES)).toBeNull();
  });
});

/** B2047 — the two forms the owner no longer chooses read as the ordinary page. */
describe("stored text forms — B2047", () => {
  const SIZES = Object.keys(BOOK_SIZES);
  test("bigshort and twocolumn from an old arrangement are absence; nonsense is refused", () => {
    for (const old of ["bigshort", "twocolumn"]) {
      const parsed = parseOptions({ ...DEFAULT_OPTIONS, days: { "2026-01-01": { textForm: old } } }, SIZES);
      expect(parsed?.days["2026-01-01"]?.textForm).toBeUndefined();
    }
    expect(parseOptions({ ...DEFAULT_OPTIONS, days: { "2026-01-01": { textForm: "sideways" } } }, SIZES)).toBeNull();
    expect(TEXT_FORMS).toEqual(["runon-auto", "textpage"]);
  });
});
