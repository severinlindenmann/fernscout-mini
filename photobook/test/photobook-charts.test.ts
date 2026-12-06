/**
 * The charts, and the one thing that must be true about them — B565.
 *
 * Everything on a chart page is drawn twice: once by `render.ts` as PDF
 * operators and once by `preview.ts` as SVG. The composer shows the second and
 * a customer receives the first, so if they disagree the composer lies about
 * the book somebody is paying for — and the disagreement is found by a person
 * holding a printed book, which is the most expensive possible place to find
 * it.
 *
 * So the load-bearing test here is not "the bar is the right length". It is
 * **both renderers put the bar in the same place**, checked mark by mark
 * against the one list of geometry `charts.ts` produced.
 */

import { describe, expect, test } from "vitest";
import { FOLLOWERS_PAGE_MIN, planBook, type BookDay, type BookPage, type BookSource } from "../src/engine/plan";
import { defaultSpec, mm } from "../src/engine/spec";
import { DEFAULT_OPTIONS } from "../src/engine/options";
import { renderPreview } from "../src/engine/preview";
import { renderVolume } from "../src/engine/render";
import { niceMax, niceMaxFor, columns, OPENER_BASELINE_SHARE, type ChartShape } from "../src/engine/charts";
import { contentBoxMm } from "../src/engine/spec";
import { TRANSPORT_MODES } from "../src/app/validate/entry";

function day(index: number, over: Partial<BookDay> = {}): BookDay {
  return {
    date: new Date(Date.UTC(2026, 0, 1 + index)).toISOString().slice(0, 10),
    title: `Day ${index + 1}`,
    location: "Somewhere",
    country: "Thailand",
    countryCode: "TH",
    lat: 13.7,
    lng: 100.5,
    paragraphs: ["A short day."],
    photos: [{ file: `p${index}.jpg`, width: 4000, height: 3000 }],
    ...over,
  };
}

const DAYS = [0, 1, 2, 3, 4].map((i) =>
  day(i, i === 2 ? { transport: { mode: "car", from: "A", to: "B" } } : {}),
);

const SOURCE: BookSource = {
  trip: {
    id: "test-trip",
    title: "A test trip",
    start: "2026-01-01",
    end: "2026-01-05",
    intro: "The plan was simple.",
  },
  figures: [],
  travellers: ["A"],
  days: DAYS,
  route: [],
  madeOn: "2026-12-24",
  costs: {
    baseCurrency: "CHF",
    total: 1200,
    preparation: 300,
    onTheRoad: 900,
    perDay: 180,
    byCategory: [
      { category: "Food", amount: 500 },
      { category: "Beds", amount: 400 },
      { category: "Travel", amount: 300 },
    ],
    byCountry: [{ country: "Thailand", amount: 1200, nights: 5 }],
    budget: { total: 1500, days: 5 },
    byDay: DAYS.map((d, i) => ({ date: d.date, amount: 100 + i * 50, cumulative: 300 + i * 200 })),
    budgetCurve: DAYS.map((_, i) => 300 + (i + 1) * 240),
  },
  weather: {
    measured: 3,
    missing: 2,
    avgHigh: 28.4,
    avgLow: 19.1,
    // Two of the five days carry nothing: the gap is the point.
    byDay: [
      { date: "2026-01-01", tempMin: 18, tempMax: 27, precipitation: 0 },
      { date: "2026-01-02" },
      { date: "2026-01-03", tempMin: 20, tempMax: 30, precipitation: 12.5 },
      { date: "2026-01-04" },
      { date: "2026-01-05", tempMin: 19.3, tempMax: 28.2, precipitation: 0 },
    ],
    sources: ["Open-Meteo"],
  },
};

const SPEC = defaultSpec();
// `includeVehicles` too, since B1524: the transport page is the vehicles
// switch's page and not a page that prints whichever way the switch is set.
const WITH_CHARTS = { ...DEFAULT_OPTIONS, includeCharts: true, includeVehicles: true };

function pagesOf(book: ReturnType<typeof planBook>): BookPage[] {
  return book.volumes.flatMap((v) => v.pages);
}

const render = (book: ReturnType<typeof planBook>) =>
  new TextDecoder("latin1").decode(
    renderVolume(book.volumes[0], SPEC, { loadImage: () => new Uint8Array() }).pdf,
  );

describe("the chart pages", () => {
  /**
   * B1978 turned this switch round. It shipped off, on the reasoning that a
   * switch adding ink should be asked for — but the pages print only what the
   * trip actually recorded, so a trip with no budget and no readings gets
   * nothing out of it either way, and a trip that was costed and measured on
   * purpose printed neither page unless somebody went looking. It is an
   * opt-out now, and what the trip recorded is what decides.
   */
  test("are on unless switched off, and print only what the trip recorded", () => {
    expect(DEFAULT_OPTIONS.includeCharts).toBe(true);
    const kinds = pagesOf(planBook(SOURCE, SPEC, DEFAULT_OPTIONS)).map((p) => p.kind);
    expect(kinds).toContain("analytics");
    const off = pagesOf(planBook(SOURCE, SPEC, { ...DEFAULT_OPTIONS, includeCharts: false })).map((p) => p.kind);
    expect(off).not.toContain("analytics");
    // A trip with neither still gets no page, switch on or not.
    const bare = { ...SOURCE, costs: undefined, weather: undefined };
    expect(pagesOf(planBook(bare, SPEC, DEFAULT_OPTIONS)).map((p) => p.kind)).not.toContain("analytics");
  });

  test("switched on, the trip gets one page per subject it has data for", () => {
    const pages = pagesOf(planBook(SOURCE, SPEC, WITH_CHARTS)).filter(
      (p) => p.kind === "analytics",
    );
    expect(pages.map((p) => (p.kind === "analytics" ? p.topic : ""))).toEqual([
      "spend",
      "weather",
    ]);
    // Every one of them names the switch that put it there — B562.
    expect(pages.every((p) => p.from === "includeCharts")).toBe(true);
  });

  test("the cost switch takes the spend chart with it — B1524", () => {
    const pages = pagesOf(
      planBook(SOURCE, SPEC, { ...WITH_CHARTS, includeCosts: false }),
    );
    expect(pages.some((p) => p.kind === "costs")).toBe(false);
    expect(
      pages.filter((p) => p.kind === "analytics").map((p) => (p.kind === "analytics" ? p.topic : "")),
    ).toEqual(["weather"]);
  });

  test("a trip with neither costs nor weather gets no chart pages, not empty ones", () => {
    const bare: BookSource = { ...SOURCE, costs: undefined, weather: undefined };
    const kinds = pagesOf(planBook(bare, SPEC, WITH_CHARTS)).map((p) => p.kind);
    expect(kinds).not.toContain("analytics");
  });

  test("only the half the trip has data for", () => {
    const noCosts = pagesOf(planBook({ ...SOURCE, costs: undefined }, SPEC, WITH_CHARTS)).filter(
      (p) => p.kind === "analytics",
    );
    expect(noCosts.map((p) => (p.kind === "analytics" ? p.topic : ""))).toEqual(["weather"]);
  });
});

describe("no weather value that did not come from weatherData", () => {
  test("a day with no reading draws no column, and nothing bridges the gap", () => {
    // Three days of the five carry a reading, so three temperature columns.
    const marks = columns(
      { x: 0, y: 0, width: 100, height: 50 },
      SOURCE.weather!.byDay.map((d) => ({
        span:
          d.tempMin !== undefined && d.tempMax !== undefined
            ? { lo: d.tempMin, hi: d.tempMax }
            : undefined,
      })),
      { min: 15, max: 35 },
    );
    expect(marks).toHaveLength(3);
    // And they stay at their own days rather than closing up.
    expect(marks.map((m) => (m.kind === "rect" ? Math.round(m.x) : -1))).toEqual([0, 40, 80]);
  });

  test("every temperature on the page is one of the readings", () => {
    const page = pagesOf(planBook(SOURCE, SPEC, WITH_CHARTS)).find(
      (p) => p.kind === "analytics" && p.topic === "weather",
    );
    const shapes = page?.kind === "analytics" ? page.shapes : [];
    const degrees = shapes
      .filter((s): s is Extract<ChartShape, { kind: "text" }> => s.kind === "text")
      .map((s) => s.text)
      .filter((t) => /^-?\d+(\.\d+)?°$/.test(t))
      .map((t) => Number(t.replace("°", "")));
    // Axis ends are rounded outward to whole fives, the averages are
    // `summariseWeather`'s own. Nothing else may appear.
    const allowed = new Set([15, 30, SOURCE.weather!.avgHigh, SOURCE.weather!.avgLow]);
    for (const value of degrees) expect(allowed.has(value)).toBe(true);
  });

  test("the archive is credited, and the missing days are owned up to", () => {
    const page = pagesOf(planBook(SOURCE, SPEC, WITH_CHARTS)).find(
      (p) => p.kind === "analytics" && p.topic === "weather",
    );
    const text = (page?.kind === "analytics" ? page.shapes : [])
      .map((s) => (s.kind === "text" ? s.text : ""))
      .join(" | ");
    expect(text).toContain("Open-Meteo");
    expect(text).toContain("2 days have no reading");
  });
});

/**
 * The one that matters.
 *
 * Every rectangle and every line on a chart page, converted from millimetres
 * exactly once — and then found, at that position, in both the PDF's operator
 * stream and the preview's SVG. A chart whose axis were computed twice would
 * fail this on the first mark.
 */
describe("the PDF and the preview draw the same geometry", () => {
  const book = planBook(SOURCE, SPEC, WITH_CHARTS);
  const pdf = render(book);
  const html = renderPreview(book, "/tmp");
  const charted = pagesOf(book).filter(
    (p) => p.kind === "costs" || p.kind === "transport" || p.kind === "analytics",
  );

  test("there are chart pages to check", () => {
    expect(charted.map((p) => p.kind).sort()).toEqual([
      "analytics",
      "analytics",
      "costs",
      "transport",
    ]);
  });

  for (const page of charted) {
    const shapes: ChartShape[] =
      page.kind === "costs" || page.kind === "transport" || page.kind === "analytics"
        ? page.shapes
        : [];
    const rects = shapes.filter(
      (s): s is Extract<ChartShape, { kind: "rect" }> => s.kind === "rect" && s.width > 0 && s.height > 0,
    );

    test(`page ${page.number} (${page.kind}) — ${rects.length} rectangles agree`, () => {
      expect(rects.length).toBeGreaterThan(0);
      for (const r of rects) {
        // The PDF: trim-relative mm → points from the bleed corner.
        const pt = (v: number) => mm(SPEC.bleedMm + v).toFixed(3);
        const len = (v: number) => mm(v).toFixed(3);
        expect(pdf).toContain(`${pt(r.x)} ${pt(r.y)} ${len(r.width)} ${len(r.height)} re`);

        // The preview: the same mm, y flipped for SVG, in the same media box.
        const x = (r.x + SPEC.bleedMm).toFixed(2);
        const y = (SPEC.size.trimHeightMm + SPEC.bleedMm - (r.y + r.height)).toFixed(2);
        expect(html).toContain(
          `<rect x="${x}" y="${y}" width="${r.width.toFixed(2)}" height="${r.height.toFixed(2)}"`,
        );
      }
    });
  }

  test("and the same words, in the same places", () => {
    for (const page of charted) {
      const shapes: ChartShape[] =
        page.kind === "costs" || page.kind === "transport" || page.kind === "analytics"
          ? page.shapes
          : [];
      for (const t of shapes.filter(
        (s): s is Extract<ChartShape, { kind: "text" }> => s.kind === "text",
      )) {
        const x = (t.x + SPEC.bleedMm).toFixed(2);
        const y = (SPEC.size.trimHeightMm + SPEC.bleedMm - t.y).toFixed(2);
        expect(html).toContain(`<text xml:space="preserve" x="${x}" y="${y}"`);
        expect(pdf).toContain(`${mm(SPEC.bleedMm + t.x).toFixed(3)} ${mm(SPEC.bleedMm + t.y).toFixed(3)} Td`);
      }
    }
  });
});

describe("niceMax", () => {
  test("rounds up to a number somebody would have chosen", () => {
    expect(niceMax(0)).toBe(1);
    expect(niceMax(7)).toBe(10);
    expect(niceMax(1200)).toBe(2000);
    expect(niceMax(430)).toBe(500);
    expect(niceMax(100)).toBe(100);
  });
});

/**
 * B1979. `niceMax` rounds up to 1, 2 or 5 times a power of ten, so a wettest
 * day of 10.4 mm bought an axis of 20 and a chart half full of paper.
 */
describe("an axis the data fills", () => {
  test("clears the data and does not double it", () => {
    for (const value of [1, 4.7, 10.4, 63, 392, 1040]) {
      const max = niceMaxFor(value);
      expect(max, `${value} is off the top of ${max}`).toBeGreaterThanOrEqual(value);
      expect(value / max, `${value} fills only ${(value / max).toFixed(2)} of ${max}`).toBeGreaterThanOrEqual(0.75);
    }
  });

  test("a finer step wins where niceMax overshot", () => {
    expect(niceMax(10.4)).toBe(20);
    expect(niceMaxFor(10.4)).toBe(12);
  });

  test("nothing to plot is still an axis", () => {
    expect(niceMaxFor(0)).toBe(1);
    expect(niceMaxFor(Number.NaN)).toBe(1);
  });
});

/**
 * The transport page at both ends — B2036.
 *
 * It hung from 0.62 of the page with no ceiling and no floor: one mode was a
 * number, a full-width bar and a small car on an otherwise white leaf, and
 * eight modes ran off the foot in silence. One rule now: on the opener
 * baseline unless the rows need more, then as high as they need and never
 * above the head. The bar is the mode's share of the trip's days.
 */
describe("the transport page — B2036", () => {
  /** `count` days of travel, one mode per day, most-used first. `named`
   * gives every leg a from and a to, which puts the note under the rows. */
  function trip(perMode: number[], named = true): BookSource {
    const days: BookDay[] = [];
    perMode.forEach((count, m) => {
      for (let i = 0; i < count; i++) {
        const leg = { mode: TRANSPORT_MODES[m], from: named ? "A" : "", to: named ? "B" : "" };
        days.push(day(days.length, { transport: leg }));
      }
    });
    // Pad to a nine-day trip so a single mode is a share of something.
    while (days.length < 9) days.push(day(days.length));
    return { ...SOURCE, days, costs: undefined, weather: undefined };
  }
  const transportOf = (source: BookSource) => {
    const page = pagesOf(planBook(source, SPEC, WITH_CHARTS)).find((p) => p.kind === "transport");
    if (!page || page.kind !== "transport") throw new Error("no transport page");
    return page;
  };
  const numbers = (shapes: ChartShape[]) =>
    shapes.filter((s) => s.kind === "text" && s.weight === "bold" && /^\d+$/.test(s.text));
  const vehicles = (shapes: ChartShape[]) => shapes.filter((s) => s.kind === "vehicle");
  const eyebrowOf = (shapes: ChartShape[]) => {
    const first = shapes[0];
    if (first.kind !== "text") throw new Error("the eyebrow is the first shape");
    return first.y;
  };

  test("one mode on a nine-day trip sits on the opener baseline and shows its true share", () => {
    const page = transportOf(trip([2]));
    const c = contentBoxMm(SPEC, page.side);
    expect(eyebrowOf(page.shapes)).toBeCloseTo(c.y + c.height * OPENER_BASELINE_SHARE, 5);
    const bars = page.shapes.filter((s) => s.kind === "rect" && s.tone === "tint0");
    expect(bars).toHaveLength(1);
    expect(bars[0].kind === "rect" && bars[0].width).toBeCloseTo((2 / 9) * c.width, 5);
    // The one drawing is the page: three times the width it has beside a list.
    const [hero] = vehicles(page.shapes);
    const [beside] = vehicles(transportOf(trip([2, 1])).shapes);
    expect(hero.kind === "vehicle" && beside.kind === "vehicle" && hero.widthMm / beside.widthMm).toBeCloseTo(3, 1);
  });

  test("eight modes stay on the page, and the eyebrow rises no higher than the head", () => {
    const page = transportOf(trip([8, 7, 6, 5, 4, 3, 2, 1], false));
    const c = contentBoxMm(SPEC, page.side);
    expect(numbers(page.shapes)).toHaveLength(8);
    for (const shape of page.shapes) {
      if ("y" in shape) expect(shape.y, JSON.stringify(shape)).toBeGreaterThanOrEqual(c.y);
    }
    expect(eyebrowOf(page.shapes)).toBeLessThanOrEqual(c.y + c.height - 6);
    expect(eyebrowOf(page.shapes)).toBeGreaterThan(c.y + c.height * OPENER_BASELINE_SHARE);
  });

  test("what does not get a row is still named, in one line", () => {
    // With the legs' note under the rows, eight modes are seven rows and a
    // line; every label is on the page either way.
    const page = transportOf(trip([8, 7, 6, 5, 4, 3, 2, 1]));
    const c = contentBoxMm(SPEC, page.side);
    expect(numbers(page.shapes)).toHaveLength(7);
    const texts = page.shapes.filter((s) => s.kind === "text").map((s) => (s.kind === "text" ? s.text : ""));
    for (const mode of page.modes) {
      expect(texts.some((t) => t.includes(mode.label)), mode.label).toBe(true);
    }
    for (const shape of page.shapes) {
      if ("y" in shape) expect(shape.y, JSON.stringify(shape)).toBeGreaterThanOrEqual(c.y);
    }
    expect(page.modes.length).toBe(8);
  });
});

/**
 * Fewer than seven followers are two lines of the colophon, not a page —
 * B2036 — and a page that cannot name everybody says so instead of stopping.
 */
describe("the followers page — B2036", () => {
  const followers = (n: number) => Array.from({ length: n }, (_, i) => `Person ${i + 1}`);
  const book = (n: number) => planBook({ ...SOURCE, followers: followers(n) }, SPEC, DEFAULT_OPTIONS);

  test("three followers are named in the colophon and get no page", () => {
    const pages = pagesOf(book(3));
    expect(pages.map((p) => p.kind)).not.toContain("followers");
    const colophon = pages.find((p) => p.kind === "colophon");
    expect(colophon?.kind === "colophon" && colophon.lines.join("\n")).toContain("Person 1");
    expect(colophon?.kind === "colophon" && colophon.lines.join("\n")).toContain("Person 3");
    expect(colophon?.kind === "colophon" && colophon.lines.join("\n")).toContain("3 people followed");
  });

  test("seven followers are a page, and the colophon does not repeat them", () => {
    expect(FOLLOWERS_PAGE_MIN).toBe(7);
    const pages = pagesOf(book(7));
    const page = pages.find((p) => p.kind === "followers");
    expect(page?.kind === "followers" && page.names).toHaveLength(7);
    const colophon = pages.find((p) => p.kind === "colophon");
    expect(colophon?.kind === "colophon" && colophon.lines.join("\n")).not.toContain("Person 1");
    expect(book(7).warnings.some((w) => w.code === "followers-truncated")).toBe(false);
  });

  test("more followers than the page holds is a warning, not a silence", () => {
    const many = book(400);
    expect(many.warnings.some((w) => w.code === "followers-truncated")).toBe(true);
    // The PDF prints the same lines the plan measured: nothing below the foot.
    expect(render(many)).toContain("Person 1");
  });
});

/** B2037 — the followers switch takes the page and the colophon lines out;
 *  the names switch no longer does. */
describe("the followers switch — B2037", () => {
  const followers = Array.from({ length: 7 }, (_, i) => `Person ${i + 1}`);
  const source = { ...SOURCE, followers };
  const colophonOf = (pages: BookPage[]) => {
    const page = pages.find((p) => p.kind === "colophon");
    return page?.kind === "colophon" ? page.lines.join("\n") : "";
  };

  test("off takes the page out, and the colophon does not name them either", () => {
    const pages = pagesOf(planBook({ ...SOURCE, followers: followers.slice(0, 3) }, SPEC, { ...DEFAULT_OPTIONS, includeFollowers: false }));
    expect(colophonOf(pages)).not.toContain("Person 1");
    const seven = pagesOf(planBook(source, SPEC, { ...DEFAULT_OPTIONS, includeFollowers: false }));
    expect(seven.map((p) => p.kind)).not.toContain("followers");
  });

  test("the names switch alone leaves the followers page in", () => {
    const pages = pagesOf(planBook(source, SPEC, { ...DEFAULT_OPTIONS, includeNames: false }));
    expect(pages.map((p) => p.kind)).toContain("followers");
  });
});

/** B2048 — off takes the transport page out; the vehicles switch does not. */
describe("the transport switch — B2048", () => {
  test("off: no transport page; vehicles off alone keeps it", () => {
    const off = pagesOf(planBook(SOURCE, SPEC, { ...WITH_CHARTS, includeTransport: false })).map((p) => p.kind);
    expect(off).not.toContain("transport");
    const noVehicles = pagesOf(planBook(SOURCE, SPEC, { ...WITH_CHARTS, includeVehicles: false })).map((p) => p.kind);
    expect(noVehicles).toContain("transport");
  });
});
