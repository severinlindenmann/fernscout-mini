import { expect, test } from "vitest";
import { planBook, type BookDay, type BookSource } from "../src/engine/plan";
import { BOOK_SIZES, defaultSpec } from "../src/engine/spec";
import { DEFAULT_OPTIONS } from "../src/engine/options";

const SPEC = defaultSpec(BOOK_SIZES["square"]);
const day = (date: string, over: Partial<BookDay> = {}): BookDay => ({
  date, title: "A day", location: "Bangkok", country: "Thailand", countryCode: "TH", lat: 13.7, lng: 100.5,
  paragraphs: ["Words."], photos: [{ file: `${date}.jpg`, width: 4000, height: 3000 }], ...over,
});
const source = (days: BookDay[]): BookSource => ({
  trip: { id: "t", title: "T", start: days[0].date, end: days[days.length - 1].date, intro: "" },
  travellers: ["A"], figures: [], days, route: [], madeOn: "2026-09-22", siteUrl: "https://example.test",
}) as BookSource;

test("a day without coordinates is named in a no-place warning", () => {
  const book = planBook(
    source([day("2018-05-09"), day("2018-05-10", { location: "", lat: undefined as unknown as number, lng: undefined as unknown as number }), day("2018-05-11")]),
    SPEC,
    DEFAULT_OPTIONS,
  );
  const missing = book.warnings.filter((w) => w.code === "no-place");
  expect(missing.map((w) => w.date)).toEqual(["2018-05-10"]);
  expect(missing[0].detail).toContain("2018-05-10");
});

test("a trip where every day has a place raises none", () => {
  const book = planBook(source([day("2018-05-09"), day("2018-05-10")]), SPEC, DEFAULT_OPTIONS);
  expect(book.warnings.some((w) => w.code === "no-place")).toBe(false);
});
