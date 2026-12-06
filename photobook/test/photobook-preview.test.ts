import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { planBook, type BookDay, type BookPhoto, type BookSource } from "../src/engine/plan";
import { defaultSpec } from "../src/engine/spec";
import { captionsFor } from "../src/engine/captions";
import { renderPreview, spreadsOf } from "../src/engine/preview";
import {
  CHAPTER_STYLES,
  DEFAULT_MAP_STYLE,
  DEFAULT_OPTIONS,
  OFFERED_MAP_STYLES,
  TEXT_FORMS,
  TITLE_STYLES,
  type BookOptions,
  type ChapterStyle,
  type MapStyle,
  type TextForm,
  type TitleStyle,
} from "../src/engine/options";

/** A day's worth of words — long enough that the text-shape variants below
 * are actually measured rather than declined for a day of one line. */
const PROSE = [
  "The road out of town climbed for an hour and then stopped climbing all at once,",
  "and the valley opened up underneath us with the river in it, brown from the rain",
  "the night before. We ate at the top, out of the wind, and watched a man walk two",
  "dogs the whole length of the ridge without once looking up at the view.",
].join(" ");

function photo(file: string): BookPhoto {
  return { file, width: 4000, height: 3000 };
}

function day(index: number): BookDay {
  return {
    date: new Date(Date.UTC(2026, 0, 1 + index)).toISOString().slice(0, 10),
    title: `Day ${index + 1}`,
    location: "Somewhere",
    // Two countries, two days each — B1978: a book with one chapter prints
    // no divider, so a fixture that never crosses a border cannot say
    // anything about how a chapter page previews.
    country: index > 1 ? "Laos" : "Thailand",
    countryCode: index > 1 ? "LA" : "TH",
    lat: 13.7,
    lng: 100.5,
    paragraphs: ["A short day."],
    photos: [photo(`p${index}.jpg`)],
  };
}

const SOURCE: BookSource = {
  trip: {
    id: "test-trip",
    title: "A test trip",
    tagline: "Somewhere and back",
    start: "2026-01-01",
    end: "2026-01-03",
    intro: "The plan was simple.",
  },
  figures: [],
  travellers: ["A"],
  days: [day(0), day(1), day(2), day(3)],
  route: [],
  madeOn: "2026-12-24",
  siteUrl: "https://example.test",
};

const BOOK = planBook(SOURCE, defaultSpec());

// Gallery `src` values arrive already owner-prefixed (lib/entries.ts passes
// every one through `mediaWithOwner`), so a real `webSrc` looks like
// `/@alex/media/<trip>/<day>/<file>` — a complete path, used as-is and never
// re-prefixed. The fixture below stands in for that shape.
function webSrcFor(photo: BookPhoto): string {
  return `/@alex/media/asia-2026/day-one/${photo.file}`;
}

describe("the preview's image sources", () => {
  test("srcFor replaces every img src and changes nothing else", () => {
    const relative = renderPreview(BOOK, "/tmp/out", (file) => `/tmp/out/${file}`);
    const web = renderPreview(BOOK, "/tmp/out", (file) => `/tmp/out/${file}`, webSrcFor);

    expect(web).toContain('src="/@alex/media/asia-2026/day-one/p0.jpg"');
    expect(web).not.toContain('src="p0.jpg"');
    // Strip both files' src attributes: what is left must be identical, which
    // is how we know the layout did not move.
    const strip = (html: string) => html.replace(/src="[^"]*"/g, 'src="X"');
    expect(strip(web)).toBe(strip(relative));
  });

  test("without srcFor the output is the relative-path form the CLI writes", () => {
    const html = renderPreview(BOOK, "/tmp/out", (file) => `/tmp/out/${file}`);
    expect(html).toContain('src="p0.jpg"');
  });
});

describe("a short two-photo day's preview", () => {
  test("carries both photographs as .slot images on the day page", () => {
    // B2050: renderPreview draws page.secondPhoto (B2033's short-day foot
    // pair) the same way it draws page.photo — a second `.slot` on the page,
    // not folded into or dropped from the one the day already had.
    const twoPhotoDay: BookDay = {
      date: "2026-01-01", title: "Two photos", location: "Somewhere", country: "Thailand", countryCode: "TH",
      lat: 13.7, lng: 100.5,
      paragraphs: ["A short day with two photographs."],
      photos: [
        { file: "a.jpg", width: 1400, height: 1867 },
        { file: "b.jpg", width: 1400, height: 1867 },
      ],
    };
    const source: BookSource = {
      trip: { id: "two-photo", title: "Two photo trip", start: twoPhotoDay.date, end: twoPhotoDay.date, intro: "" },
      figures: [], travellers: ["A"], days: [twoPhotoDay], route: [], madeOn: "2026-09-22", siteUrl: "https://example.test",
    };
    const book = planBook(source, defaultSpec());
    const dayPage = book.volumes[0].pages.find((p) => p.kind === "day");
    expect(dayPage?.kind === "day" && dayPage.secondPhoto).toBeTruthy();
    const html = renderPreview(book, "/tmp/out", (file) => `/tmp/out/${file}`);
    const dayFigure = html.slice(html.indexOf('data-kind="day"'));
    expect((dayFigure.match(/<div class="slot"/g) ?? []).length).toBeGreaterThanOrEqual(2);
    expect(dayFigure).toContain('src="a.jpg"');
    expect(dayFigure).toContain('src="b.jpg"');
  });
});

describe("a day page's text block, next to its photo", () => {
  // B2722: the preview used to draw the planner's already-wrapped lines as
  // separate `<p>`s with CSS margin and flex gap on top of the line-height
  // the planner budgeted with, and sized the text box to the whole content
  // area regardless of the photo — so a long day's last lines ran under the
  // photo, re-wrapped by the browser into lines nobody planned.
  function longDaySource(): BookSource {
    const longDay: BookDay = {
      date: "2026-01-01",
      title: "A long day",
      location: "Somewhere",
      country: "Thailand",
      countryCode: "TH",
      lat: 13.7,
      lng: 100.5,
      paragraphs: [PROSE, PROSE],
      photos: [photo("long-day.jpg")],
    };
    return {
      trip: { id: "long-day", title: "Long day trip", start: longDay.date, end: longDay.date, intro: "" },
      figures: [],
      travellers: ["A"],
      days: [longDay],
      route: [],
      madeOn: "2026-09-22",
      siteUrl: "https://example.test",
    };
  }

  function dayFigureOf(html: string): string {
    const start = html.indexOf('data-kind="day"');
    return html.slice(start, html.indexOf("</figure>", start));
  }

  /** The percentage number after a CSS property in a `style="..."` string. */
  function pct(style: string, prop: string): number {
    const m = new RegExp(`${prop}:([\\d.]+)%`).exec(style);
    if (!m) throw new Error(`no ${prop} in ${style}`);
    return Number(m[1]);
  }

  test("each planned line renders unwrapped, as its own nowrap element", () => {
    const book = planBook(longDaySource(), defaultSpec());
    const dayPage = book.volumes[0].pages.find((p) => p.kind === "day");
    if (dayPage?.kind !== "day") throw new Error("expected a day page");
    expect(dayPage.lines.length).toBeGreaterThan(1);

    const html = renderPreview(book, "/tmp/out", (file) => `/tmp/out/${file}`);
    const figure = dayFigureOf(html);
    const lineDivs = figure.match(/<div style="[^"]*white-space:nowrap[^"]*">/g) ?? [];
    expect(lineDivs.length).toBe(dayPage.lines.length);
    // Never clipped: in the iPhone app (2026-10-02) WebKit drew the screen
    // font a little wider than the planner's metric table, and overflow:hidden
    // cut the last word off a line ("every other w"). Running into the margin
    // by a few per cent is a truer picture than a missing word.
    expect(lineDivs.every((d) => !d.includes("overflow:hidden"))).toBe(true);
  });

  test("an example frame keeps both pages of a spread side by side on a phone", () => {
    // B2722 gave the pass's route map the example class to keep the spread
    // whole below 640px, but the 340px page floor still split it: in the
    // iPhone app only the right-hand page showed. The example class needs
    // the same both-pages-share-the-width rule a stacked day has.
    const html = renderPreview(BOOK, "/tmp/out", (file) => `/tmp/out/${file}`);
    expect(html).toMatch(/body\.bare\.example:not\(\.read\)\[data-view="spreads"\] \.page \{\s*flex:1 1 0;/);
  });

  test("the text block does not extend into the photo's own box", () => {
    const book = planBook(longDaySource(), defaultSpec());
    const html = renderPreview(book, "/tmp/out", (file) => `/tmp/out/${file}`);
    const figure = dayFigureOf(html);

    const slotStyle = /<div class="slot" style="([^"]*)"/.exec(figure)?.[1];
    const copyStyle = /<div class="copy" style="([^"]*)"/.exec(figure)?.[1];
    if (!slotStyle || !copyStyle) throw new Error("expected both a photo slot and a copy block");

    const photoTop = pct(slotStyle, "bottom") + pct(slotStyle, "height");
    const copyBottom = pct(copyStyle, "bottom");
    // The text block's own bottom edge must sit at or above the photo's top
    // edge — never lower, which is what "runs under the photo" meant.
    expect(copyBottom).toBeGreaterThanOrEqual(photoTop - 0.01);
  });
});

describe("spreadsOf", () => {
  test("page one is alone; the rest pair 2-3, 4-5, ...", () => {
    expect(spreadsOf([1, 2, 3, 4, 5])).toEqual([[1], [2, 3], [4, 5]]);
  });

  test("an odd total does not lose the last page — it sits alone", () => {
    expect(spreadsOf([1, 2, 3, 4])).toEqual([[1], [2, 3], [4]]);
  });

  test("a single-page volume is just that page, alone", () => {
    expect(spreadsOf([1])).toEqual([[1]]);
  });

  test("no pages, no groups", () => {
    expect(spreadsOf([])).toEqual([]);
  });
});

describe("the preview's spread view", () => {
  test("every page still appears, none dropped by grouping", () => {
    const html = renderPreview(BOOK, "/tmp/out", (file) => `/tmp/out/${file}`);
    // Every planned page, plus each volume's cover sheet — B1524 puts the
    // book's own face at the head of its strip, as the two panels the sheet
    // actually carries (back and front, spine between), each a figure like
    // any other page rather than a picture bolted on beside them.
    const total = BOOK.volumes.reduce((n, v) => n + v.pages.length, 0) + BOOK.volumes.length * 2;
    expect((html.match(/<figure class="page/g) ?? []).length).toBe(total);
    // The last page's own figcaption must be present — the acceptance case an
    // off-by-one in the chunking would silently drop.
    const lastVolume = BOOK.volumes[BOOK.volumes.length - 1];
    const lastPage = lastVolume.pages[lastVolume.pages.length - 1];
    expect(html).toContain(`>${lastPage.number} ·`);
  });

  test("the cover sheet comes first, both panels, each saying which it is", () => {
    const html = renderPreview(BOOK, "/tmp/out", (file) => `/tmp/out/${file}`, undefined, {
      coverLabels: { front: "Front cover", back: "Back cover" },
    });
    const back = html.indexOf('data-kind="cover-back"');
    const front = html.indexOf('data-kind="cover"');
    expect(back).toBeGreaterThan(-1);
    expect(front).toBeGreaterThan(-1);
    // The sheet's own order: the back panel is to the left of the spine and
    // the front to its right, which is how it comes off the press.
    expect(back).toBeLessThan(front);
    // Before the title page, which is the first thing the strip used to open
    // on — the whole complaint B1524 answers.
    expect(front).toBeLessThan(html.indexOf('data-kind="title"'));
    expect(html.slice(front)).toContain(BOOK.volumes[0].cover.title);
    // Named, because "which one is the back?" is the question that produced
    // this. Both the label attribute the strip draws and the caption the
    // CLI's copy prints.
    expect(html).toContain('data-label="Back cover"');
    expect(html).toContain('data-label="Front cover"');
  });

  test("page one is wrapped in its own solo spread, not paired", () => {
    const html = renderPreview(BOOK, "/tmp/out", (file) => `/tmp/out/${file}`);
    // `.indexOf("spread")` would also match the outer `.spreads` container,
    // so anchor on the exact wrapper class instead.
    const start = html.search(/<div class="spread( solo)?">/);
    expect(html.startsWith('<div class="spread solo">', start)).toBe(true);
    // The next spread group starts only after exactly one figure — page one
    // holds the group alone.
    const nextGroup = html.slice(start + 1).search(/<div class="spread( solo)?">/) + start + 1;
    const soloBody = html.slice(start, nextGroup);
    expect((soloBody.match(/<figure/g) ?? []).length).toBe(1);
  });

  test("the single-page view is still available via a toggle", () => {
    const html = renderPreview(BOOK, "/tmp/out", (file) => `/tmp/out/${file}`);
    expect(html).toContain('id="view-toggle"');
    expect(html).toContain('data-view="pages"');
    expect(html).toContain('data-view="spreads"');
  });
});

describe("the map names its stops", () => {
  // B519. The printed map has always labelled them; this one did not, so
  // reading a spread to check the map could not answer "which stop is that?".
  const withRoute = planBook(
    {
      ...SOURCE,
      route: [
        { location: "Las Vegas", country: "United States", lat: 36.17, lng: -115.14 },
        { location: "Zion National Park", country: "United States", lat: 37.3, lng: -113.03 },
        { location: "Denver", country: "United States", lat: 39.74, lng: -104.99 },
      ],
    },
    defaultSpec(),
  );

  test("every stop that lands on a page is named on it", () => {
    const html = renderPreview(withRoute, "/tmp/out", (file) => `/tmp/out/${file}`);
    for (const stop of ["Las Vegas", "Zion National Park", "Denver"]) {
      expect(html, stop).toContain(stop);
    }
  });

  test("a name is never printed outside the page it belongs to", () => {
    const html = renderPreview(withRoute, "/tmp/out", (file) => `/tmp/out/${file}`);
    // Every label's x sits inside the sheet's own box. A negative x, or one
    // past the trim, is the fault this rule exists to prevent — it is what
    // printed "onal Park" against the fold on paper.
    for (const match of html.matchAll(/class="stopname"[^>]*x="(-?[\d.]+)"/g)) {
      expect(Number(match[1])).toBeGreaterThanOrEqual(0);
    }
    for (const match of html.matchAll(/<text x="(-?[\d.]+)"[^>]*class="stopname"/g)) {
      expect(Number(match[1])).toBeGreaterThanOrEqual(0);
    }
  });
});

/**
 * The preview draws the book that will be printed — B1896.
 *
 * `routeSvg` was called without the plan's own `mapStyle` and the title case
 * never branched on `style`, so every map previewed as `"auto"` — the map
 * B1813 exists to replace — and every title page as `"journal"`. The PDF was
 * right and the screen was wrong, which is the worse way round: it is the
 * screen the owner decides from, above a button that charges them.
 */
describe("every style previews as itself", () => {
  const ROUTE = [
    { location: "Las Vegas", country: "United States", countryCode: "US", lat: 36.17, lng: -115.14 },
    { location: "Zion National Park", country: "United States", countryCode: "US", lat: 37.3, lng: -113.03 },
    { location: "Denver", country: "United States", countryCode: "US", lat: 39.74, lng: -104.99 },
  ];
  const previewWith = (options: Partial<BookOptions>) =>
    renderPreview(
      planBook({ ...SOURCE, route: ROUTE }, defaultSpec(), { ...DEFAULT_OPTIONS, ...options }),
      "/tmp/out",
      (file) => `/tmp/out/${file}`,
    );

  test("each map style draws a different page", () => {
    const seen = new Map<string, MapStyle>();
    for (const mapStyle of [...OFFERED_MAP_STYLES, "auto" as const]) {
      const html = previewWith({ mapStyle });
      const first = seen.get(html);
      expect(first, `${mapStyle} previews identically to ${first}`).toBeUndefined();
      seen.set(html, mapStyle);
    }
  });

  test("an untouched book previews the close-up map, because that is what it prints", () => {
    expect(previewWith({})).toBe(previewWith({ mapStyle: DEFAULT_MAP_STYLE }));
    expect(previewWith({})).not.toBe(previewWith({ mapStyle: "auto" }));
  });

  test("each title style draws a different page", () => {
    const seen = new Map<string, TitleStyle>();
    for (const titleStyle of TITLE_STYLES) {
      const html = previewWith({ titleStyle });
      const first = seen.get(html);
      expect(first, `${titleStyle} previews identically to ${first}`).toBeUndefined();
      seen.set(html, titleStyle);
    }
  });

  /**
   * B1912's half of this keeper: the composer now has a row for these, and a
   * row that reaches nothing is the fault that ticket was filed for.
   *
   * Two books, because three of the four forms measure the words before they
   * honour the request and the measurements pull opposite ways:
   * `MIN_TEXTPAGE_SHARE` and `MIN_TWOCOLUMN_SHARE` want a day whose words
   * fill half a page, `fitsBigshort` wants a book whose every day still fits
   * at 1.6× — and `planBook` asks that of the whole book, not of the day that
   * requested it. A day cannot be both, so neither can one fixture.
   */
  const previewDay = (source: BookSource, textForm?: TextForm) =>
    renderPreview(
      planBook(source, defaultSpec(), {
        ...DEFAULT_OPTIONS,
        days: textForm ? { [source.days[0].date]: { textForm } } : {},
      }),
      "/tmp/out",
      (file) => `/tmp/out/${file}`,
    );

  test("the two places words can go each draw a different page", () => {
    const wordy: BookSource = {
      ...SOURCE,
      route: ROUTE,
      days: SOURCE.days.map((d, i) => (i === 0 ? { ...d, paragraphs: Array(5).fill(PROSE) } : d)),
    };
    const seen = new Map<string, TextForm | "absent">();
    for (const textForm of ["runon-auto", "textpage"] as const) {
      const html = previewDay(wordy, textForm);
      const first = seen.get(html);
      expect(first, `${textForm} previews identically to ${first}`).toBeUndefined();
      seen.set(html, textForm);
    }
  });

  test("the name absence already answers still plans what absence plans", () => {
    const short: BookSource = { ...SOURCE, route: ROUTE };
    expect(previewDay(short, "runon-auto")).toBe(previewDay(short));
  });

  test("each chapter style draws a different page", () => {
    const seen = new Map<string, ChapterStyle>();
    for (const chapterStyle of CHAPTER_STYLES) {
      const html = previewWith({ chapterStyle, includeChapters: true });
      const first = seen.get(html);
      expect(first, `${chapterStyle} previews identically to ${first}`).toBeUndefined();
      seen.set(html, chapterStyle);
    }
  });
});

/**
 * The composer's own copy of the preview — B548/B549.
 *
 * Everything asserted here was on the screen of somebody who had just been
 * asked for money: warning codes as headings, a constant from
 * `paid/photobook/lib/photobook/spec.ts`, the paths of files under `content/`, a bleed and a
 * DPI target. The CLI's copy keeps all of it, and the second half of this
 * test is what stops "clean it up" from quietly meaning "delete it".
 */
describe("the bare preview", () => {
  const book = planBook(SOURCE, defaultSpec());
  const bare = renderPreview(book, "", (f) => f, undefined, { bare: true });
  const full = renderPreview(book, "");

  test("shows no code, no repository symbol and no print jargon", () => {
    for (const leak of ["<code>", "SADDLE_STITCH", "lib/", "DPI target", "mm bleed", "warning(s)", "volume(s)", "spine "]) {
      expect(bare, leak).not.toContain(leak);
    }
  });

  test("still renders every spread, and marks them drillable", () => {
    expect(bare).toContain('class="bare"');
    expect((bare.match(/class="spread/g) ?? []).length).toBe(
      (full.match(/class="spread/g) ?? []).length,
    );
    expect(bare).toContain("fernscout-photobook-preview");
  });

  test("leaves the technician's page alone", () => {
    expect(full).toContain("DPI target");
    expect(full).toContain("<code>");
  });

  /**
   * B2046 — the reading view hides no scrollbar, so there is a visible cue
   * that a multi-sheet day keeps going below the fold ("4" in the ticket:
   * "Make it more clear that there is scroll").
   */
  test("the reading view keeps a scrollbar, unlike the composer's own strip", () => {
    const stripHide = bare.indexOf('body.bare[data-view="spreads"] .spreads {');
    const stripBlock = bare.slice(stripHide, bare.indexOf("}", stripHide));
    expect(stripBlock).toContain("scrollbar-width:none");

    const readBlock = bare.slice(
      bare.indexOf('body.bare.read[data-view="spreads"] .spreads {'),
    );
    expect(readBlock).toContain("scrollbar-width:thin");
    expect(readBlock).toContain(
      'body.bare.read[data-view="spreads"] .spreads::-webkit-scrollbar { display:block; }',
    );
  });

  /**
   * B2046 — the pass's own slice drops the composer strip's 100svh floor, so
   * the frame around it (sized by `fitToContent`) fits the sheet rather than
   * a screen of height. Scoped to `.pass` rather than to the strip itself:
   * the composer's main frame keeps the floor B561 wrote it for.
   */
  test("the pass's own slice has no 100svh floor, unlike the composer's own strip", () => {
    expect(bare).toContain('body.bare[data-view="spreads"] .spreads {');
    const stripHide = bare.indexOf('body.bare[data-view="spreads"] .spreads {');
    const stripBlock = bare.slice(stripHide, bare.indexOf("}", stripHide));
    expect(stripBlock).toContain("min-height:100svh");

    expect(bare).toContain(
      'body.bare.pass[data-view="spreads"] .spreads { min-height:0; }',
    );
  });

  /**
   * B2215 — a facing page that belongs to another stop is dimmed, not drawn
   * plainly (B2004 tried plain and it read as "Tag 3 and Tag 4 mixed
   * together" — owner review 2026-09-24). Never in Enlarge, which always
   * carries `.zoom`: that is the one place somebody asked to look at exactly
   * that page.
   */
  test("the other half of a shared spread is dimmed, except in Enlarge's zoom", () => {
    expect(bare).toContain("body.bare:not(.zoom) figure[data-other] { opacity: .45 !important; }");
  });
});

/**
 * B1421 — a phone reads the book one page at a time, and can pinch it.
 *
 * What a test can honestly say about a layout is which selectors carry it, so
 * that is what this checks: the rule is scoped to the reading view and to a
 * phone, and every page has the layer a pinch moves. Whether the result is
 * legible is a browser at 390px, and no assertion here stands in for that.
 */
describe("the phone-width reading view", () => {
  const bare = renderPreview(planBook(SOURCE, defaultSpec()), "", (f) => f, undefined, {
    bare: true,
  });

  test("splits the spread into single pages on a phone, arranging and reading alike", () => {
    const block = bare.slice(bare.indexOf("@media (max-width:640px)"));
    expect(block).toContain('body.bare[data-view="spreads"] .spread');
    expect(block).toContain("display:contents");

    // The new contract — B1982. It used to be scoped to `.read` alone, on
    // the grounds that a page on its own snap stop was a reading-view idea;
    // what that left was a composer whose pages were 130px wide at 390,
    // which is not a drawing anybody can judge. Both views split now, and
    // the arranging strip additionally floors a page at 340px so a small
    // trim is small rather than illegible.
    const phoneRules = block.slice(0, block.indexOf("</style>"));
    expect(phoneRules).toContain('body.bare:not(.read)[data-view="spreads"] .page');
    expect(phoneRules).toContain("max(340px");
  });

  test("a phone opens the book at its front cover, not its back", () => {
    // The cover is one printed sheet: back panel left of the fold, front
    // panel right of it. Split into single pages below 640px that put the
    // back of the book first, which is what anybody swiping the composer
    // met before anything of their own. Ordered rather than re-emitted, so
    // the sheet the printer is sent is untouched.
    const block = bare.slice(bare.indexOf("@media (max-width:640px)"));
    const phoneRules = block.slice(0, block.indexOf("</style>"));
    expect(phoneRules).toContain('.spread.cover .page.right { order:-1; }');
    expect(phoneRules).toContain('.spread.cover .page.left { order:1; }');
  });

  test("the desktop grid starts above the width the single-page rules end at", () => {
    // Both blocks applied between 620 and 640: a wrapping grid of pages
    // floored at 340px, which is neither layout. They meet now rather than
    // overlapping.
    expect(bare).toContain("@media (min-width:641px)");
    expect(bare).not.toContain("@media (min-width:620px)");
  });

  test("an example frame keeps a spread whole on a phone", () => {
    // "More about the book" shows one sheet of this book beside the style
    // chips, and three of the five route styles are drawn across the fold:
    // split into single pages that example was half a map.
    const block = bare.slice(bare.indexOf("@media (max-width:640px)"));
    const phoneRules = block.slice(0, block.indexOf("</style>"));
    // Nor in a stacked day (B2043), which stands whole in a column.
    expect(phoneRules).toContain('body.bare:not(.example):not(.stack)[data-view="spreads"] .spread');
    expect(phoneRules).toContain('body.bare.example[data-view="spreads"] .spread { flex:0 0 100%; }');
  });

  test("gives every page a layer to pinch, and binds the gesture", () => {
    const pages = (bare.match(/class="page /g) ?? []).length;
    expect(pages).toBeGreaterThan(0);
    expect((bare.match(/<div class="zoom">/g) ?? []).length).toBe(pages);
    expect(bare).toContain("pointerdown");
  });

  test("does not drill into a day from the reading view", () => {
    // The tap that swaps the level underneath the reader belongs to the
    // strip. It used to be held off by pointer-events alone; a phone needs
    // those taps back for the pinch, so the listener is bound only where
    // there is no `read` class.
    expect(bare).toContain('classList.contains("read")');
    expect(bare).toMatch(/if \(!READING\) document\.querySelectorAll\("figure\[data-kind\]"\)/);
  });
});

/**
 * B562 — the caption says where the page came from.
 *
 * A stub translator rather than the real dictionary: what is being checked is
 * that each page reaches the right key with the right facts, and asserting on
 * English sentences here would make a reworded string a failing test.
 */
describe("page captions", () => {
  const t = (key: string, vars?: Record<string, string>) =>
    vars ? `${key}(${Object.entries(vars).map(([k, v]) => `${k}=${v}`).join(",")})` : key;
  // `introOnTitle: false` so the introduction still has a page of its own to
  // caption — B2028 prints a short one on the title page instead, and this
  // describe is about what each kind of page is called, not about where the
  // introduction sits.
  const CAPTION_BOOK = planBook(SOURCE, defaultSpec(), { ...DEFAULT_OPTIONS, introOnTitle: false });
  const caption = captionsFor(CAPTION_BOOK, t as never);
  const pages = CAPTION_BOOK.volumes.flatMap((v) => v.pages);
  const captions = pages.map(caption);

  test("a page from a day names the day, numbered from the book's own order", () => {
    const second = pages.find((p) => p.kind === "day" && p.date === SOURCE.days[1].date)!;
    expect(caption(second)).toBe("photobook.caption.day(n=2,title=Day 2)");
    // The photographs of that day belong to it too, and say the same thing.
    const photos = pages.find((p) => p.kind === "photos" && p.date === SOURCE.days[1].date);
    if (photos) expect(caption(photos)).toBe("photobook.caption.day(n=2,title=Day 2)");
  });

  test("a page an include-switch put there names that switch", () => {
    expect(captions).toContain("photobook.caption.chapters");
  });

  test("a page with a name of its own uses it, not the switch behind it", () => {
    // The introduction is gated on `includeText` and says so in the data, but
    // "the writing" means the days' writing to whoever read that switch.
    const intro = pages.find((p) => p.kind === "intro")!;
    expect(intro.from).toBe("includeText");
    expect(caption(intro)).toBe("photobook.caption.intro");
  });

  test("no caption prints the planner's own vocabulary", () => {
    // Against the shipped English (fernscout-mini: the photobook.caption.* lines
    // of Fernscout's site/locales/en.json, in src/engine/captions.en.json), because that is what somebody reads: the
    // ticket's complaint was the words on the page, not the keys behind them.
    const en = JSON.parse(readFileSync("src/engine/captions.en.json", "utf8")) as Record<string, string>;
    const english = captionsFor(CAPTION_BOOK, (key, vars) =>
      Object.entries(vars ?? {}).reduce((s, [k, v]) => s.replaceAll(`{${k}}`, v), en[key]),
    );
    for (const page of pages) {
      expect(english(page)).toBeTruthy();
      expect(english(page)).not.toMatch(/full-bleed|colophon|photos\b|pair-|quad/i);
    }
  });

  test("renderPreview prints the caption it is given, with the page number", () => {
    const html = renderPreview(BOOK, "/tmp/out", (f) => f, undefined, {
      captionFor: () => "where it came from",
    });
    expect(html).toContain("<figcaption>1 · where it came from</figcaption>");
    expect(html).not.toContain("· colophon<");
  });
});
