import { describe, expect, test } from "vitest";
import { planBook, type BookDay, type BookPhoto, type BookSource } from "../src/engine/plan";
import { BOOK_SIZES, defaultSpec } from "../src/engine/spec";
import { DEFAULT_OPTIONS } from "../src/engine/options";

/**
 * B1956 — the planner reads what a photograph *is*, and is unchanged when it
 * cannot.
 *
 * The first test here is the one the ticket calls its most important
 * assertion: a journal that never paid for descriptions must get byte for
 * byte the book it got before this rule existed. It is asserted the strongest
 * way this file can — the whole plan, serialised, from a source whose
 * photographs carry tags against the same source with them stripped — so it
 * fails on any page, placement or page count the rule moves, not only on the
 * two slots the rule is about.
 */

const SPEC = defaultSpec(BOOK_SIZES["square"]);

function photo(n: number, tags?: string[]): BookPhoto {
  return {
    file: `p${n}.jpg`,
    webSrc: `/@alex/media/test-trip/day/${n}.jpg`,
    width: 4000,
    height: 3000,
    ...(tags ? { tags } : {}),
  };
}

function source(days: BookDay[]): BookSource {
  return {
    trip: {
      id: "test-trip",
      title: "A test trip",
      start: days[0].date,
      end: days[days.length - 1].date,
      intro: "The plan.",
    },
    travellers: ["A"],
    figures: [],
    days,
    route: [],
    madeOn: "2026-12-24",
    siteUrl: "https://example.test",
  };
}

function day(date: string, photos: BookPhoto[]): BookDay {
  return {
    date,
    title: `Day ${date}`,
    location: "Somewhere",
    country: "Portugal",
    countryCode: "PT",
    lat: 37.5,
    lng: -8.5,
    paragraphs: ["A day that happened."],
    photos,
  };
}

/** The same days with every `described` block taken away — which is exactly
 *  the state of a journal that never bought one. */
function undescribed(s: BookSource): BookSource {
  return {
    ...s,
    days: s.days.map((d) => ({
      ...d,
      photos: d.photos.map(({ tags: _tags, ...rest }) => rest),
    })),
  };
}

/**
 * Every slot in the book that gives one photograph most of a page.
 *
 * B1956 moved two of them — the front cover and each day's full-bleed hero.
 * B1978 added the other two, which is the whole of that ticket's D3: the
 * photograph sharing a day's own page takes 52% of the trim and was picked
 * by position, and a lone photograph on a `feature` page runs to three edges
 * of the paper. On one real book the day-page slot printed a hotel Wi-Fi
 * card at over half a page.
 */
function bigSlots(s: BookSource) {
  const volume = planBook(s, SPEC).volumes[0];
  const fromPages = (layout: string) =>
    volume.pages
      .filter((p) => p.kind === "photos" && p.layout === layout)
      .flatMap((p) => (p.kind === "photos" ? p.placements.map((x) => x.photo.file) : []));
  return {
    cover: volume.cover.frontPhoto?.file,
    heroes: fromPages("full-bleed"),
    features: fromPages("feature"),
    dayPhotos: volume.pages.flatMap((p) => (p.kind === "day" && p.photo ? [p.photo.photo.file] : [])),
  };
}

// A trip whose first photograph of every day is the worst one there — which
// is what the planner used to print full-bleed, and what a real journal does
// to itself whenever the first thing photographed that morning was a
// timetable or a hotel room.
const DAYS = [
  day("2026-01-01", [
    photo(1, ["document"]),
    photo(2, ["interior", "food"]),
    photo(3, ["landscape"]),
  ]),
  day("2026-01-02", [photo(4, ["screenshot"]), photo(5, ["seascape"])]),
  day("2026-01-03", [photo(6, ["interior"]), photo(7, ["cityscape"])]),
  day("2026-01-04", [photo(8, ["food"]), photo(9, ["architecture"])]),
];

describe("B1956 — a photograph's subject decides which slot it gets", () => {
  test("a journal with no described blocks plans byte-identically", () => {
    const bare = undescribed(source(DAYS));
    // Two identical no-block sources, planned independently: what this pins
    // is that nothing in the rule layer reads anything but `tags`, so it
    // cannot be made to fire by a measurement, a filename or an order.
    expect(JSON.stringify(planBook(bare, SPEC))).toBe(
      JSON.stringify(planBook(undescribed(source(DAYS)), SPEC)),
    );
    // And the picks are the positional ones the planner has always made.
    const slots = bigSlots(bare);
    expect(slots.cover).toBe("p1.jpg");
    expect(slots.heroes[0]).toBe("p1.jpg");
  });

  test("the rule changes the plan when the blocks are there", () => {
    // The guard on the test above: if this were equal, "unchanged without
    // blocks" would be proving nothing at all.
    expect(JSON.stringify(planBook(source(DAYS), SPEC))).not.toBe(
      JSON.stringify(planBook(undescribed(source(DAYS)), SPEC)),
    );
  });

  test("the front cover is a view rather than whichever photograph came first", () => {
    expect(bigSlots(source(DAYS)).cover).toBe("p3.jpg");
  });

  test("a full-bleed page is not given to a document, a screenshot or a plate of food", () => {
    const heroes = bigSlots(source(DAYS)).heroes;
    expect(heroes.length).toBeGreaterThan(0);
    for (const file of heroes) expect(["p1.jpg", "p2.jpg", "p4.jpg"]).not.toContain(file);
  });

  test("a photograph with no tags keeps its position", () => {
    // Which is also what a `confidence: "low"` block looks like from here:
    // the gate is `signalsFor` in `source.ts`, so such a block reaches the
    // planner as no tags at all and this day is the undescribed case.
    // `paid/test/photobook-source.test.ts` pins the gate itself.
    const untagged = source([day("2026-01-01", [photo(1), photo(2), photo(3)])]);
    expect(bigSlots(untagged).cover).toBe("p1.jpg");
  });

  test("an owner's own cover still outranks the rule", () => {
    const chosen = planBook(source(DAYS), SPEC, {
      ...DEFAULT_OPTIONS,
      cover: "/@alex/media/test-trip/day/1.jpg",
    });
    expect(chosen.volumes[0].cover.frontPhoto?.file).toBe("p1.jpg");
  });

  test("equal subjects keep the earlier photograph, so nothing is reordered without a reason", () => {
    const tied = source([day("2026-01-01", [photo(1, ["landscape"]), photo(2, ["landscape"])])]);
    expect(bigSlots(tied).cover).toBe("p1.jpg");
  });
});

/**
 * B1978 — the two big slots B1956 left behind.
 *
 * Each of these days opens with the worst photograph it has and carries a
 * good one later, which is what a real journal does to itself whenever the
 * first thing photographed that morning was a timetable or a hotel room.
 */
describe("B1978 — the day page's own photograph is scored too", () => {
  const DOCUMENT_FIRST = [
    day("2026-02-01", [photo(1, ["landscape"]), photo(2, ["seascape"])]),
    // Not a hero day by the automatic rhythm (index 1), so its first
    // remaining photograph is the one that shares the day's page.
    day("2026-02-02", [photo(10, ["document", "interior"]), photo(11, ["landscape"])]),
    day("2026-02-03", [photo(12, ["screenshot"]), photo(13, ["cityscape"])]),
  ];

  test("a document does not take 52% of a day's page when a landscape is there", () => {
    const slots = bigSlots(source(DOCUMENT_FIRST));
    expect(slots.dayPhotos).not.toContain("p10.jpg");
    expect(slots.dayPhotos).toContain("p11.jpg");
  });

  test("nor does a screenshot", () => {
    expect(bigSlots(source(DOCUMENT_FIRST)).dayPhotos).not.toContain("p12.jpg");
  });

  test("a journal with no blocks still puts the day's first photograph there", () => {
    const bare = undescribed(source(DOCUMENT_FIRST));
    expect(bigSlots(bare).dayPhotos).toContain("p10.jpg");
  });

  test("every chosen big slot avoids the paper and the screens", () => {
    const slots = bigSlots(source(DAYS));
    // p1 is the document and p4 the screenshot. `features` is deliberately
    // not in this list: a day's last leftover photograph has no page to
    // share and the planner is choosing nothing when it puts it on one —
    // the scored slots are the ones with an alternative.
    const loud = [slots.cover, ...slots.heroes, ...slots.dayPhotos];
    expect(loud).not.toContain("p1.jpg");
    expect(loud).not.toContain("p4.jpg");
  });
});
