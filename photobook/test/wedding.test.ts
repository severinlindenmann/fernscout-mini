import path from "node:path";
import { describe, expect, test } from "vitest";
import { assembleSource, chaptersFor, kindOptions } from "../src/assemble";
import { planBook } from "../src/engine/plan";
import { specFor } from "../src/engine/build";
import { formatDate, formatDateRange } from "../src/engine/text";
import { bookStrings } from "../src/engine/strings";
import { readFolder } from "../src/folder/read";
import { chaptersByMoment, momentName } from "../src/folder/wedding";

/**
 * Wedding mode on example/wedding: one day, five moments by the clock, a venue
 * without GPS, a dedication. Chapters by moments, no map or costs, a
 * dedication page, the names on the cover.
 */

const WEDDING = path.join(process.cwd(), "example", "wedding");

describe("chapters by moments", () => {
  test("the example's day splits into its five moments, named in the book's language", async () => {
    const folder = await readFolder(WEDDING);
    const chapters = chaptersFor(folder);
    expect(chapters.map((c) => [c.key, c.title, c.photos.length])).toEqual([
      ["2027-06-12T09:30", "Getting ready", 3],
      ["2027-06-12T13:00", "The ceremony", 4],
      ["2027-06-12T15:40", "Photos and drinks", 3],
      ["2027-06-12T18:45", "Dinner", 3],
      ["2027-06-12T22:30", "The party", 3],
    ]);
    expect(chapters.every((c) => c.location === "Example Castle")).toBe(true);
  });

  test("a pause starts a moment, the same moment joins, two days are told apart", async () => {
    const folder = await readFolder(WEDDING);
    const photo = (file: string, taken: string) => ({ file, width: 4000, height: 3000, taken });
    const photos = [
      photo("a", "2027-06-11T14:00:00"),
      photo("b", "2027-06-11T14:20:00"),
      photo("c", "2027-06-12T13:00:00"),
      photo("d", "2027-06-12T14:30:00"), // 90 min later, still the ceremony's hours: joins
      photo("e", "2027-06-12T19:00:00"),
    ];
    expect(chaptersByMoment(folder, photos).map((c) => [c.title, c.photos])).toEqual([
      ["11.06. The ceremony", ["a", "b"]],
      ["12.06. The ceremony", ["c", "d"]],
      ["12.06. Dinner", ["e"]],
    ]);
    expect(momentName(10, "de")).toBe("Vorbereitung");
    expect(momentName(23, "hu")).toBe("Buli");
  });

  test("a chapter key with its time still prints as a date", () => {
    const s = bookStrings("de");
    expect(formatDate("2027-06-12T13:00", s)).toBe("12. Juni 2027");
    expect(formatDateRange("2027-06-12T09:30", "2027-06-12T22:30", s)).toBe("12. Juni 2027");
  });
});

describe("the wedding book", () => {
  test("no map, costs or charts; a dedication page without a heading; the names on the cover", async () => {
    const folder = await readFolder(WEDDING);
    const options = kindOptions(folder);
    expect(options).toMatchObject({ includeMap: false, includeCosts: false, includeCharts: false, includeTransport: false, introOnTitle: false });
    const source = assembleSource(folder, { madeOn: "2027-07-01" });
    expect(source.trip).toMatchObject({ title: "Our wedding", tagline: "Alex & Sam", intro: "For our families, who made the day.", introHeading: "" });
    const book = planBook(source, specFor(options), options);
    const kinds = book.volumes[0].pages.map((p) => p.kind);
    expect(kinds).not.toContain("route");
    expect(kinds).not.toContain("costs");
    const intro = book.volumes[0].pages.find((p) => p.kind === "intro") as { heading: string; lines: string[] };
    expect(intro.heading).toBe("");
    expect(intro.lines.join(" ")).toContain("For our families");
    expect(book.photoCount).toBe(16);
  });

  test("a trip keeps its map and its intro word", async () => {
    const trip = await readFolder(path.join(process.cwd(), "example", "trip"));
    expect(kindOptions(trip).includeMap).toBe(true);
    expect(assembleSource(trip).trip.introHeading).toBeUndefined();
  });
});
