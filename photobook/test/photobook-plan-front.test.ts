import { describe, expect, test } from "vitest";
import {
  TITLE_INTRO_GAP_MM,
  TITLE_INTRO_MAX_LINES,
  introFit,
  planBook,
  titleIntroLines,
  titleIntroRoomShare,
  typeScale,
  type BookDay,
  type BookPage,
  type BookPhoto,
  type BookSource,
} from "../src/engine/plan";
import { DEFAULT_OPTIONS, TITLE_STYLES, type TitleStyle } from "../src/engine/options";
import { BOOK_SIZES, contentBoxMm, defaultSpec, mm } from "../src/engine/spec";
import { renderVolume } from "../src/engine/render";
import { toWinAnsi } from "../src/engine/text";

/**
 * B2028 — where the trip's introduction is printed.
 *
 * The owner's option B of 2026-09-22: a short introduction sits on the title
 * page under the date and the names, and the page "the idea" is not printed
 * at all. A long one, or a title style with no paper to spare, keeps its own
 * page. That page asks for no side: it is a flexible page for B2027's gap
 * solver, which is what keeps a long introduction from buying a blank leaf.
 */

const SPEC = defaultSpec(BOOK_SIZES["square"]);

const SHORT = "Seven days in Lisbon, mostly walking.";
/** Longer than any title page's room, and deliberately real prose. */
const LONG = Array.from(
  { length: 12 },
  (_, i) => `Sentence ${i + 1} of an introduction that somebody actually sat down and wrote out.`,
).join(" ");

function photo(n: number): BookPhoto {
  return { file: `p${n}.jpg`, webSrc: `/@alex/media/test-trip/${n}.jpg`, width: 4000, height: 3000 };
}

function day(index: number): BookDay {
  return {
    date: new Date(Date.UTC(2026, 0, 1 + index)).toISOString().slice(0, 10),
    title: `Day ${index + 1}`,
    location: "Lisbon",
    country: "Portugal",
    countryCode: "PT",
    lat: 38.7,
    lng: -9.1,
    paragraphs: ["A day that happened."],
    photos: [photo(index * 2), photo(index * 2 + 1)],
  };
}

const DAYS = [day(0), day(1), day(2)];

function source(intro: string): BookSource {
  return {
    trip: {
      id: "test-trip",
      title: "A test trip",
      start: DAYS[0].date,
      end: DAYS[DAYS.length - 1].date,
      intro,
    },
    travellers: ["A"],
    figures: [],
    days: DAYS,
    route: [],
    madeOn: "2026-12-24",
    siteUrl: "https://example.test",
  };
}

function pagesOf(intro: string, options: Partial<typeof DEFAULT_OPTIONS> = {}): BookPage[] {
  return planBook(source(intro), SPEC, { ...DEFAULT_OPTIONS, ...options }).volumes.flatMap((v) => v.pages);
}

function titlePage(pages: BookPage[]): Extract<BookPage, { kind: "title" }> {
  const page = pages.find((p) => p.kind === "title");
  if (page?.kind !== "title") throw new Error("no title page");
  return page;
}

describe("a short introduction sits on the title page", () => {
  test("it is printed under the byline and buys no page of its own", () => {
    const pages = pagesOf(SHORT);
    expect(titlePage(pages).intro).toEqual(introFit(SHORT, SPEC).lines);
    expect(pages.some((p) => p.kind === "intro")).toBe(false);
  });

  test("the words are the trip's own, whole and in order", () => {
    // Nothing invented and nothing cut: the lines put together are the text.
    expect((titlePage(pagesOf(SHORT)).intro ?? []).join(" ")).toBe(SHORT);
  });

  test("and the title leaf is still followed by a page rather than a blank", () => {
    expect(pagesOf(SHORT)[1]?.kind).not.toBe("blank");
  });
});

describe("a long introduction keeps its own page", () => {
  const pages = pagesOf(LONG);

  test("the title page carries none of it", () => {
    expect(titlePage(pages).intro).toBeUndefined();
  });

  test("the introduction is a page, and no blank leaf is bought for it", () => {
    const intro = pages.find((p) => p.kind === "intro");
    expect(intro?.kind).toBe("intro");
    expect(pages.filter((p) => p.kind === "blank" && p.number < intro!.number)).toHaveLength(0);
  });

  test("nothing written is lost to the move", () => {
    const drawn = pages.flatMap((p) => (p.kind === "intro" ? p.lines : []));
    expect(drawn).toEqual(introFit(LONG, SPEC).lines);
  });
});

describe("a title style with no room", () => {
  test("fullbleed and grid never take the introduction", () => {
    for (const style of ["fullbleed", "grid"] as const) {
      expect(titleIntroLines({ intro: SHORT }, SPEC, style)).toBeNull();
      const pages = pagesOf(SHORT, { titleStyle: style });
      expect(titlePage(pages).intro).toBeUndefined();
      expect(pages.some((p) => p.kind === "intro")).toBe(true);
    }
  });

  test("every other style takes a short one", () => {
    for (const style of TITLE_STYLES) {
      if (style === "fullbleed" || style === "grid") continue;
      expect(titleIntroLines({ intro: SHORT }, SPEC, style), style).not.toBeNull();
    }
  });
});

describe("the switch", () => {
  test("introOnTitle: false gives the introduction its own page back", () => {
    const pages = pagesOf(SHORT, { introOnTitle: false });
    expect(titlePage(pages).intro).toBeUndefined();
    const intro = pages.find((p) => p.kind === "intro");
    expect(intro?.kind).toBe("intro");
  });

  test("absent means on, and `true` means the same thing", () => {
    expect(titlePage(pagesOf(SHORT)).intro).toBeTruthy();
    expect(titlePage(pagesOf(SHORT, { introOnTitle: true })).intro).toBeTruthy();
  });

  test("the writing switch still takes the introduction out altogether", () => {
    const pages = pagesOf(SHORT, { includeText: false });
    expect(titlePage(pages).intro).toBeUndefined();
    expect(pages.some((p) => p.kind === "intro")).toBe(false);
  });
});

/**
 * The measured half of the contract: what is printed on the title page fits
 * on the title page. The renderer starts the introduction a gap below the
 * byline and the block rises by exactly the style's share, so the lines have
 * to fit in that share less the gap — at every trim the book is sold in.
 */
describe("nothing printed on the title page is cut", () => {
  test("the lines a style accepts fit the paper it lends them", () => {
    for (const key of Object.keys(BOOK_SIZES) as (keyof typeof BOOK_SIZES)[]) {
      const spec = defaultSpec(BOOK_SIZES[key]);
      const type = typeScale(spec);
      const c = contentBoxMm(spec, "right");
      const lineMm = (type.body * type.leading) / mm(1);
      for (const style of TITLE_STYLES as readonly TitleStyle[]) {
        const room = titleIntroRoomShare(style) * c.height - TITLE_INTRO_GAP_MM;
        for (const intro of [SHORT, LONG, "One line.", `${SHORT}\n\n${SHORT}`]) {
          const lines = titleIntroLines({ intro }, spec, style);
          if (!lines) continue;
          expect(lines.length, `${key}/${style}`).toBeLessThanOrEqual(TITLE_INTRO_MAX_LINES);
          expect(lines.length * lineMm, `${key}/${style}`).toBeLessThanOrEqual(room + 0.001);
          // And every line is one line at the column it was wrapped for.
          for (const line of lines) {
            expect(line.length === 0 || line.trim().length, `${key}/${style}`).toBeTruthy();
          }
        }
      }
    }
  });

  test("a six-line introduction is accepted whole or not at all", () => {
    // The ceiling is a ceiling, not a cut: a text of exactly six lines is
    // either printed entire on the title page or printed on its own page.
    const type = typeScale(SPEC);
    const c = contentBoxMm(SPEC, "right");
    let intro = "Words";
    while (introFit(intro, SPEC).lines.length < TITLE_INTRO_MAX_LINES) intro += " and more words about it";
    const wanted = introFit(intro, SPEC).lines;
    expect(wanted.length).toBe(TITLE_INTRO_MAX_LINES);
    const lines = titleIntroLines({ intro }, SPEC, "journal");
    if (lines) {
      expect(lines).toEqual(wanted);
      expect(lines.length * ((type.body * type.leading) / mm(1))).toBeLessThanOrEqual(
        titleIntroRoomShare("journal") * c.height - TITLE_INTRO_GAP_MM + 0.001,
      );
    } else {
      expect(titlePage(pagesOf(intro)).intro).toBeUndefined();
      expect(pagesOf(intro).some((p) => p.kind === "intro")).toBe(true);
    }
  });
});

/**
 * And the drawn half: what the planner put on the title page reaches the
 * paper, once, whole. A line measured onto a page and then not drawn is the
 * failure this book has had before (B1896's preview drew every title style as
 * `"journal"`), so the check is on the document, not on the plan.
 */
describe("the title page prints what it was given", () => {
  const pdf = (intro: string, options: Partial<typeof DEFAULT_OPTIONS> = {}) =>
    new TextDecoder("latin1").decode(
      renderVolume(planBook(source(intro), SPEC, { ...DEFAULT_OPTIONS, ...options }).volumes[0], SPEC, {
        loadImage: () => new Uint8Array(),
      }).pdf,
    );

  test("every line of a short introduction is drawn, and drawn once", () => {
    const lines = titleIntroLines({ intro: SHORT }, SPEC, "journal");
    expect(lines).not.toBeNull();
    const doc = pdf(SHORT);
    for (const line of lines ?? []) {
      if (!line) continue;
      expect(doc.split(toWinAnsi(line)).length - 1, line).toBe(1);
    }
  });

  test("a page of its own still prints it when the switch is off", () => {
    const doc = pdf(SHORT, { introOnTitle: false });
    expect(doc).toContain(toWinAnsi(introFit(SHORT, SPEC).lines[0]));
  });
});
