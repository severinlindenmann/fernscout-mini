import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, test } from "vitest";
import { cleanFolder, cleanupLine, isScreenshot, keepPhotos, readCandidates, selectCandidates, BLUR_FLOOR } from "../src/cleanup/clean";
import type { PhotoFacts } from "../src/cleanup/measure";
import { readFolder, type FolderPhoto } from "../src/folder/read";
import { readTrip } from "../src/folder/trip";

/**
 * The clean-up on example/trip, whose generator plants exactly three photos
 * to leave out: a burst frame (IMG_0005), a screenshot (IMG_0016) and a
 * blurred frame (IMG_0024). Everything else must stay.
 */

const EXAMPLE = path.join(process.cwd(), "example", "trip");

/** A copy of the example, so the test's .photobook/ never lands in the repo's. */
function copyOfExample(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "photobook-clean-"));
  fs.cpSync(EXAMPLE, dir, { recursive: true, filter: (src) => !src.includes(".photobook") });
  return dir;
}

const facts = (over: Partial<PhotoFacts> = {}): PhotoFacts => ({
  bytes: 1,
  mtimeMs: 1,
  phash: "0f0f0f0f0f0f0f0f3c3c3c3c3c3c3c3c",
  brightness: 0.5,
  entropy: 7,
  blur: 100,
  preview: "p.jpg",
  ...over,
});
const photo = (file: string, over: Partial<FolderPhoto> = {}): FolderPhoto => ({
  file,
  width: 4000,
  height: 3000,
  taken: "2026-08-14T10:00:00",
  lat: 46.9,
  lng: 7.4,
  ...over,
});

describe("the example folder", () => {
  test("leaves out exactly the burst frame, the screenshot and the blurred frame", async () => {
    const dir = copyOfExample();
    const result = await cleanFolder(await readFolder(dir));
    expect(result.leftOut.map((l) => [l.file, l.code]).sort()).toEqual([
      ["photos/IMG_0005.jpg", "left-out-burst"],
      ["photos/IMG_0016.jpg", "left-out-screenshot"],
      ["photos/IMG_0024.jpg", "left-out-blurry"],
    ]);
    expect(result.candidates).toHaveLength(12);
    expect(cleanupLine(result)).toMatch(/^15 photos -> 12 candidates \(/);
  });

  test("measures once: a second run reads the cache and writes previews for the AI step", async () => {
    const dir = copyOfExample();
    const folder = await readFolder(dir);
    await cleanFolder(folder);
    const previews = fs.readdirSync(path.join(dir, ".photobook", "previews"));
    expect(previews).toHaveLength(15);
    let measured = 0;
    await cleanFolder(folder, () => measured++);
    expect(measured).toBe(0);
  });

  test("a photo brought back stays a candidate, and the next clean-up keeps it", async () => {
    const dir = copyOfExample();
    const folder = await readFolder(dir);
    await cleanFolder(folder);
    keepPhotos(dir, ["photos/IMG_0016.jpg"]);
    expect(readCandidates(dir)?.has("photos/IMG_0016.jpg")).toBe(true);
    const again = await cleanFolder(folder);
    expect(again.candidates).toContain("photos/IMG_0016.jpg");
    expect(again.leftOut.map((l) => l.file)).not.toContain("photos/IMG_0016.jpg");
  });
});

describe("the rules", () => {
  test("a screenshot has no camera, no place, and a screen's size or name", () => {
    expect(isScreenshot(photo("a.jpg", { width: 1170, height: 2532, lat: undefined }), facts())).toBe(true);
    expect(isScreenshot(photo("Screenshot 2026-08-14.jpg", { lat: undefined }), facts())).toBe(true);
    expect(isScreenshot(photo("a.jpg", { width: 1170, height: 2532, lat: undefined }), facts({ make: "Apple" }))).toBe(false);
    expect(isScreenshot(photo("a.jpg", { width: 1170, height: 2532 }), facts())).toBe(false);
  });

  test("a burst keeps the favourite, else the sharper frame", () => {
    const a = photo("a.jpg", { taken: "2026-08-14T10:00:00" });
    const b = photo("b.jpg", { taken: "2026-08-14T10:00:01" });
    const sharperB = { "a.jpg": facts({ blur: 50 }), "b.jpg": facts({ blur: 90 }) };
    expect(selectCandidates([a, b], sharperB, new Set()).candidates).toEqual(["b.jpg"]);
    expect(selectCandidates([{ ...a, favorite: true }, b], sharperB, new Set()).candidates).toEqual(["a.jpg"]);
  });

  test("frames far apart in time are not a burst", () => {
    const a = photo("a.jpg", { taken: "2026-08-14T10:00:00" });
    const b = photo("b.jpg", { taken: "2026-08-14T10:00:30", width: 3000, height: 4000 });
    const different = { "a.jpg": facts(), "b.jpg": facts({ phash: "f0f0f0f0f0f0f0f0c3c3c3c3c3c3c3c3" }) };
    expect(selectCandidates([a, b], different, new Set()).candidates).toEqual(["a.jpg", "b.jpg"]);
  });

  test("a blurry photo goes only when its day keeps a sharp one", () => {
    const soft = { "a.jpg": facts({ blur: BLUR_FLOOR / 2 }) };
    expect(selectCandidates([photo("a.jpg")], soft, new Set()).candidates).toEqual(["a.jpg"]);
    const withSharp = { ...soft, "b.jpg": facts({ blur: 200, phash: "f0f0f0f0f0f0f0f0c3c3c3c3c3c3c3c3" }) };
    const b = photo("b.jpg", { taken: "2026-08-14T15:00:00" });
    expect(selectCandidates([photo("a.jpg"), b], withSharp, new Set()).candidates).toEqual(["b.jpg"]);
  });

  test("a photo with the owner's note is never left out", () => {
    const soft = { "a.jpg": facts({ blur: 1 }), "b.jpg": facts({ blur: 200, phash: "f0f0f0f0f0f0f0f0c3c3c3c3c3c3c3c3" }) };
    const b = photo("b.jpg", { taken: "2026-08-14T15:00:00" });
    expect(selectCandidates([photo("a.jpg", { note: "big page" }), b], soft, new Set()).candidates).toEqual(["a.jpg", "b.jpg"]);
  });

  test("a kept photo is never left out", () => {
    const soft = {
      "a.jpg": facts({ blur: 1 }),
      "b.jpg": facts({ blur: 200, phash: "f0f0f0f0f0f0f0f0c3c3c3c3c3c3c3c3" }),
    };
    const b = photo("b.jpg", { taken: "2026-08-14T15:00:00" });
    expect(selectCandidates([photo("a.jpg"), b], soft, new Set(["a.jpg"])).candidates).toEqual(["a.jpg", "b.jpg"]);
  });

  test("a fernscout-mini trip's entry photos share one time and are never taken for a burst", async () => {
    const folder = await readTrip(path.join(process.cwd(), "..", "example", "content"), "beispielreise-2026");
    expect(folder.photos.every((p) => p.timeApprox)).toBe(true);
    const all = Object.fromEntries(folder.photos.map((p) => [p.file, facts()]));
    const { leftOut } = selectCandidates(folder.photos, all, new Set());
    expect(leftOut.filter((l) => l.code === "left-out-burst")).toEqual([]);
  });
});
