import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, test } from "vitest";
import { parseBookMeta, parsePhotosJson } from "../src/folder/format";
import { localTime, readFolder } from "../src/folder/read";
import { readTrip } from "../src/folder/trip";
import { toBookSource } from "../src/folder/source";
import { buildPhotobook } from "../src/engine/build";
import { DEFAULT_OPTIONS } from "../src/engine/options";

/**
 * The standard photo folder (docs/photo-folder.md) and the two ways into it:
 * a folder from an exporter, and a fernscout-mini trip. Runs against
 * example/trip (generated pictures, `node scripts/make-example.mjs`) and the
 * repo's own example content.
 */

const EXAMPLE = path.join(process.cwd(), "example", "trip");
const CONTENT = path.join(process.cwd(), "..", "example", "content");

describe("book.json", () => {
  test("needs only kind and title, and fills the rest", () => {
    expect(parseBookMeta({ kind: "wedding", title: "Anna & Ben" })).toMatchObject({
      version: 1,
      kind: "wedding",
      title: "Anna & Ben",
      names: [],
      language: "de",
    });
  });

  test.each([
    [{ title: "x" }, /needs "kind"/],
    [{ kind: "party", title: "x" }, /"kind" must be/],
    [{ kind: "trip" }, /needs "title"/],
    [{ kind: "trip", title: "x", language: "fr" }, /"language"/],
    [{ kind: "trip", title: "x", start: "12.6.2027" }, /"start" must be a date/],
    [{ kind: "trip", title: "x", names: "Anna" }, /"names"/],
    [{ kind: "trip", title: "x", timezone: "Mars/Base" }, /"timezone"/],
    [{ kind: "trip", title: "x", version: 2 }, /"version"/],
  ])("refuses %j in one plain sentence", (raw, message) => {
    expect(() => parseBookMeta(raw)).toThrow(message);
  });
});

describe("photos.json", () => {
  test("refuses a file outside photos/, a bad time and half a position", () => {
    expect(() => parsePhotosJson([{ file: "../secret.jpg" }])).toThrow(/inside photos/);
    expect(() => parsePhotosJson([{ file: "a.jpg", taken: "yesterday" }])).toThrow(/"taken"/);
    expect(() => parsePhotosJson([{ file: "a.jpg", lat: 46.9 }])).toThrow(/both "lat" and "lng"/);
  });

  test("keeps the wall clock: an offset is dropped, a Z time moves into the book's zone", () => {
    expect(localTime("2027-06-12T14:03:00+02:00")).toBe("2027-06-12T14:03:00");
    expect(localTime("2027-06-12T14:03+02:00")).toBe("2027-06-12T14:03:00");
    expect(localTime("2027-06-12T23:30:00Z", "Europe/Zurich")).toBe("2027-06-13T01:30:00");
  });
});

describe("reading a folder", () => {
  test("the example: 15 photos in time order, sizes measured, nothing refused", async () => {
    const folder = await readFolder(EXAMPLE);
    expect(folder.book.title).toBe("Example trip");
    expect(folder.photos).toHaveLength(15);
    expect(folder.problems).toEqual([]);
    expect(folder.photos[0]).toMatchObject({ file: "photos/IMG_0001.jpg", width: 2000, height: 1500, favorite: true });
    expect(folder.photos.find((p) => p.file === "photos/IMG_0003.jpg")).toMatchObject({ width: 1500, height: 2000 });
    const times = folder.photos.map((p) => p.taken!);
    expect([...times].sort()).toEqual(times);
  });

  test("says which photos it cannot use, and why", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "photobook-folder-"));
    fs.mkdirSync(path.join(dir, "photos"));
    fs.writeFileSync(path.join(dir, "book.json"), JSON.stringify({ kind: "trip", title: "T" }));
    fs.copyFileSync(path.join(EXAMPLE, "photos", "IMG_0001.jpg"), path.join(dir, "photos", "a.jpg"));
    fs.writeFileSync(path.join(dir, "photos", "b.heic"), "not really");
    fs.writeFileSync(path.join(dir, "photos", "c.jpg"), "broken");
    fs.writeFileSync(path.join(dir, "photos.json"), JSON.stringify([{ file: "gone.jpg" }]));
    const folder = await readFolder(dir);
    expect(folder.photos.map((p) => p.file)).toEqual(["photos/a.jpg"]);
    expect(folder.problems.map((p) => p.file).sort()).toEqual(["photos/b.heic", "photos/c.jpg", "photos/gone.jpg"]);
  });

  test("a folder without book.json or photos/ is refused by name", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "photobook-folder-"));
    await expect(readFolder(dir)).rejects.toThrow(/no book.json/);
  });
});

describe("a fernscout-mini trip reads the same way", () => {
  test("published days, their text and places, photos measured", async () => {
    const folder = await readTrip(CONTENT, "beispielreise-2026");
    expect(folder.book).toMatchObject({ kind: "trip", title: "Beispielreise", start: "2026-11-01", names: ["Test"] });
    expect(folder.photos.map((p) => p.file)).toEqual([
      "media/tag-1-ankunft/cover.jpg",
      "media/tag-2-am-see/p0.jpg",
      "media/tag-2-am-see/p1.jpg",
      "media/tag-2-am-see/p2.jpg",
      "media/tag-3-heimreise/p0.jpg",
      "media/tag-3-heimreise/p1.jpg",
    ]);
    expect(folder.photos.every((p) => p.width > 0 && p.height > 0)).toBe(true);
    expect(folder.days?.["2026-11-01"]).toMatchObject({ title: "Ankunft", location: "Beispielstadt", countryCode: "CH" });
  });

  test("in English when asked, from the entries' translations", async () => {
    const folder = await readTrip(CONTENT, "beispielreise-2026", "en");
    expect(folder.days?.["2026-11-01"]?.title).toBe("Arrival");
  });
});

describe("the book input", () => {
  test("one chapter per day, places found from the photos' GPS, a route through them", async () => {
    const source = toBookSource(await readFolder(EXAMPLE), { madeOn: "2026-12-06" });
    expect(source.trip).toMatchObject({ title: "Example trip", start: "2026-08-14", end: "2026-08-16" });
    expect(source.travellers).toEqual(["Alex", "Sam"]);
    expect(source.days.map((d) => [d.date, d.location, d.countryCode, d.photos.length])).toEqual([
      ["2026-08-14", "Bern", "CH", 5],
      ["2026-08-15", "Thun", "CH", 6],
      ["2026-08-16", "Interlaken", "CH", 4],
    ]);
    expect(source.route.map((r) => r.location)).toEqual(["Bern", "Thun", "Interlaken"]);
  });

  test("only the selected photos, when the clean-up chose some", async () => {
    const folder = await readFolder(EXAMPLE);
    const source = toBookSource(folder, { selected: new Set(["photos/IMG_0001.jpg", "photos/IMG_0021.jpg"]) });
    expect(source.days.map((d) => d.photos.map((p) => p.file))).toEqual([["photos/IMG_0001.jpg"], ["photos/IMG_0021.jpg"]]);
  });

  test("builds print-ready PDFs from the example folder", async () => {
    const folder = await readFolder(EXAMPLE);
    const outDir = fs.mkdtempSync(path.join(os.tmpdir(), "photobook-build-"));
    const result = await buildPhotobook({
      source: toBookSource(folder, { madeOn: "2026-12-06" }),
      options: { ...DEFAULT_OPTIONS, locale: "en" },
      outDir,
      resolveFile: (file) => path.join(folder.dir, file),
    });
    expect(result.files).toEqual(["book-interior.pdf", "book-cover.pdf", "book.pdf"]);
    expect(result.missing).toEqual([]);
    expect(result.pages).toBeGreaterThanOrEqual(28);
    for (const f of result.files) {
      const pdf = fs.readFileSync(path.join(outDir, f));
      expect(pdf.subarray(0, 5).toString()).toBe("%PDF-");
    }
    // Page rules are pinned by the engine's own tests; here: every photo was found and embedded.
    const interior = fs.readFileSync(path.join(outDir, "book-interior.pdf")).toString("latin1");
    expect((interior.match(/\/Subtype \/Image/g) ?? []).length).toBeGreaterThanOrEqual(12);
  });
});

describe("what the wedding export adds (PER-93)", () => {
  test("a photo's note and the book's review-notes.md are read; dates{from,to} count as start and end", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "photobook-notes-"));
    fs.mkdirSync(path.join(dir, "photos"));
    fs.copyFileSync(path.join(EXAMPLE, "photos", "IMG_0001.jpg"), path.join(dir, "photos", "001-1302.jpg"));
    fs.writeFileSync(path.join(dir, "book.json"), JSON.stringify({ kind: "wedding", title: "W", dates: { from: "2026-06-13", to: "2026-06-14" } }));
    fs.writeFileSync(path.join(dir, "photos.json"), JSON.stringify([{ file: "001-1302.jpg", taken: "2026-06-13T13:02:00+02:00", note: "big page" }]));
    fs.writeFileSync(path.join(dir, "review-notes.md"), "More of the grandparents.\n");
    const folder = await readFolder(dir);
    expect(folder.book).toMatchObject({ start: "2026-06-13", end: "2026-06-14" });
    expect(folder.photos[0].note).toBe("big page");
    expect(folder.notes).toBe("More of the grandparents.");
  });
});
