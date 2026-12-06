import { afterEach, describe, expect, test, vi } from "vitest";
import zlib from "node:zlib";
import sharp from "sharp";
import {
  applyElevationCredit,
  chooseGeoProjection,
  elevationRegionsFor,
  fitGeoProjection,
  mapClipMm,
  mapCreditLine,
  planBook,
  type BookSource,
  type MappedPoint,
} from "../src/engine/plan";
import { routeMapFrame, routePageShapes } from "../src/engine/routeMap";
import { specFor } from "../src/engine/build";
import { DEFAULT_OPTIONS } from "../src/engine/options";
import { bookStrings } from "../src/engine/strings";
import { FLAT_HILLSHADE, fetchRouteRelief, frameLatLngBounds, shadowMask } from "../src/engine/relief";
import { PdfBuilder, readJpeg } from "../src/engine/pdf";

/**
 * B2217's own two keepers, plus the capability-off/fetch-failure contract
 * the ticket asks for.
 */

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("the relief layer's own projection round-trip", () => {
  test("project then invert lands within 0.01 mm on the Alps frame", () => {
    const points = [
      { lat: 46.6863, lng: 7.8632 }, // Interlaken
      { lat: 46.6244, lng: 8.0355 }, // Grindelwald
      { lat: 46.0207, lng: 7.7491 }, // Zermatt
    ];
    const box = { x: 0, y: 0, width: 200, height: 200 };
    const fit = fitGeoProjection(chooseGeoProjection(points), points, box);
    for (const p of points) {
      const projected = fit.project(p.lat, p.lng);
      expect(projected).not.toBeNull();
      const [mmX, mmY] = projected!;
      const inverted = fit.invert(mmX, mmY);
      expect(inverted).not.toBeNull();
      const [lat, lng] = inverted!;
      // A round trip through the same fit, not a comparison against the
      // original lat/lng — `project` is not required to be lossless off a
      // padded, scaled box, only its own inverse to be exact.
      const back = fit.project(lat, lng);
      expect(back).not.toBeNull();
      expect(Math.abs(back![0] - mmX)).toBeLessThan(0.01);
      expect(Math.abs(back![1] - mmY)).toBeLessThan(0.01);
    }
  });
});

describe("the relief's own tile-fetch box covers the whole frame, not just the stops — B2217 reopened", () => {
  // Susten Pass -> Grimsel Pass -> Domodossola -> Andermatt: the real book
  // that found the bug. Nearly north-south, on a square page — exactly the
  // shape that made the old stops-derived box (padded 30%) far narrower
  // than the ground the square frame actually shows east-west.
  const points: MappedPoint[] = [
    { location: "Susten Pass", country: "", lat: 46.7306, lng: 8.4429, x: 0, y: 0 },
    { location: "Grimsel Pass", country: "", lat: 46.5711, lng: 8.3553, x: 0, y: 0 },
    { location: "Domodossola", country: "", lat: 46.1145, lng: 8.2895, x: 0, y: 0 },
    { location: "Andermatt", country: "", lat: 46.6336, lng: 8.5942, x: 0, y: 0 },
  ];
  const spec = specFor(DEFAULT_OPTIONS);
  const frame = routeMapFrame(spec, points, "full", "closeup", undefined)!;
  const clip = mapClipMm(spec, "full");
  const bounds = frameLatLngBounds(clip, 0, frame.fit)!;

  test("the fetch box is meaningfully wider in longitude than the stops' own span", () => {
    const stopLngSpan = Math.max(...points.map((p) => p.lng)) - Math.min(...points.map((p) => p.lng));
    const boundsLngSpan = bounds.maxLng - bounds.minLng;
    // The square page's own scale is set by the near-north-south stops, so
    // the frame shows meaningfully more ground east-west than the stops'
    // own longitudes span — the old 30%-padded stops box (1.6x at most)
    // never covered this and left the hard edge the ticket reported.
    expect(boundsLngSpan).toBeGreaterThan(stopLngSpan * 2);
  });

  test("the fetch box contains every inverse-projected corner of the clip", () => {
    const corners: [number, number][] = [
      [clip.x, clip.y],
      [clip.x + clip.width, clip.y],
      [clip.x, clip.y + clip.height],
      [clip.x + clip.width, clip.y + clip.height],
    ];
    for (const [mmX, mmY] of corners) {
      const inv = frame.fit.invert(mmX, mmY);
      expect(inv).not.toBeNull();
      const [lat, lng] = inv!;
      expect(lat).toBeGreaterThanOrEqual(bounds.minLat);
      expect(lat).toBeLessThanOrEqual(bounds.maxLat);
      expect(lng).toBeGreaterThanOrEqual(bounds.minLng);
      expect(lng).toBeLessThanOrEqual(bounds.maxLng);
    }
  });
});

describe("shadow-only mapping", () => {
  test("flat ground stays at exactly 255", () => {
    expect(shadowMask(FLAT_HILLSHADE)).toBe(255);
  });
  test("a sunlit slope above the flat value also stays untouched", () => {
    expect(shadowMask(255)).toBe(255);
  });
  test("a fully shadowed slope darkens, but never past 0", () => {
    const value = shadowMask(0);
    expect(value).toBeGreaterThanOrEqual(0);
    expect(value).toBeLessThan(255);
  });
});

describe("the capability off, or a fetch that fails, never reaches the network and never changes the map", () => {
  test("enabled: false never calls fetch at all", async () => {
    const fetchSpy = vi.fn(() => {
      throw new Error("fetch must not be called when the capability is off");
    });
    vi.stubGlobal("fetch", fetchSpy);
    const spec = specFor(DEFAULT_OPTIONS);
    const points: MappedPoint[] = [
      { location: "Interlaken", country: "Switzerland", lat: 46.6863, lng: 7.8632, x: 0, y: 0 },
      { location: "Zermatt", country: "Switzerland", lat: 46.0207, lng: 7.7491, x: 0, y: 0 },
    ];
    const relief = await fetchRouteRelief(spec, points, "full", "closeup", undefined, false);
    expect(relief).toBeNull();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  test("a network that always fails resolves null rather than throwing", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new Error("network unreachable");
      }),
    );
    const spec = specFor(DEFAULT_OPTIONS);
    const points: MappedPoint[] = [
      { location: "Interlaken", country: "Switzerland", lat: 46.6863, lng: 7.8632, x: 0, y: 0 },
      { location: "Zermatt", country: "Switzerland", lat: 46.0207, lng: 7.7491, x: 0, y: 0 },
    ];
    await expect(
      fetchRouteRelief(spec, points, "full", "closeup", undefined, true),
    ).resolves.toBeNull();
  });

  test("with no relief id, the route map's own shapes carry no image layer", () => {
    const spec = specFor(DEFAULT_OPTIONS);
    const points: MappedPoint[] = [
      { location: "Interlaken", country: "Switzerland", lat: 46.6863, lng: 7.8632, x: 0, y: 0 },
      { location: "Zermatt", country: "Switzerland", lat: 46.0207, lng: 7.7491, x: 0, y: 0 },
    ];
    const shapes = routePageShapes(spec, points, "full", "left", "caption", "closeup");
    expect((shapes?.inside ?? []).some((s) => s.kind === "image")).toBe(false);
  });
});

describe("the minimal PDF writer's own SMask support", () => {
  test("an image carrying an smask writes a lossless, deflated alpha stream and links it", async () => {
    const baseJpeg = await sharp({ create: { width: 4, height: 4, channels: 3, background: { r: 0, g: 0, b: 0 } } })
      .jpeg()
      .toBuffer();
    // Deliberately not a flat value — a lossy encoder would round it, and
    // this keeper checks that nothing here does.
    const raw = Buffer.from([0, 17, 34, 51, 68, 85, 102, 119, 136, 153, 170, 187, 204, 221, 238, 255]);
    const base = readJpeg(baseJpeg);
    base.smask = { pixelWidth: 4, pixelHeight: 4, data: raw };

    const builder = new PdfBuilder({});
    const page = builder.addPage(100, 100);
    PdfBuilder.drawImage(page, base, 0, 0, 100, 100);
    const pdf = Buffer.from(builder.build());
    const text = pdf.toString("latin1");

    expect(text).toContain("/SMask");
    // The base stays a JPEG; the alpha is FlateDecode, B2217's own
    // reopening — a JPEG SMask struck real print evidence as horizontal
    // banding a lossless one does not.
    expect(text.match(/\/Filter \/DCTDecode/g)?.length).toBe(1);
    expect(text).toContain("/Filter /FlateDecode");
    expect(text).toContain("/ColorSpace /DeviceGray");
    expect(text).toContain("/Interpolate true");

    // Lossless: find the FlateDecode stream and inflate it back to `raw`.
    const smaskDictAt = text.indexOf("/ColorSpace /DeviceGray");
    const streamAt = text.indexOf("stream\n", smaskDictAt) + "stream\n".length;
    const endAt = text.indexOf("\nendstream", streamAt);
    const deflated = pdf.subarray(streamAt, endAt);
    expect(new Uint8Array(zlib.inflateSync(deflated))).toEqual(new Uint8Array(raw));
  });

  test("an image with no smask writes no /SMask key at all", async () => {
    const jpeg = await sharp({ create: { width: 4, height: 4, channels: 3, background: { r: 255, g: 255, b: 255 } } })
      .jpeg()
      .toBuffer();
    const image = readJpeg(jpeg);
    const builder = new PdfBuilder({});
    const page = builder.addPage(100, 100);
    PdfBuilder.drawImage(page, image, 0, 0, 100, 100);
    const pdf = Buffer.from(builder.build()).toString("latin1");
    expect(pdf).not.toContain("/SMask");
  });
});

describe("the colophon's map-credit paragraph — B2260", () => {
  // Two route points, deliberately — `draftsForFront` only prints a route
  // page (the thing that can ever draw relief) when `source.route.length >=
  // 2`; B2217's own single-point fixture never printed one, so its "mapTerrain
  // on" keeper was actually testing a book with no map page in it at all —
  // exactly the bug B2260 exists to fix.
  const day = {
    date: "2026-01-01",
    title: "Day one",
    location: "Budapest",
    country: "Hungary",
    countryCode: "HU",
    lat: 47.4979,
    lng: 19.0402,
    paragraphs: ["A short day."],
    photos: [],
  };
  const source: BookSource = {
    trip: { id: "test-trip", title: "A test trip", start: "2026-01-01", end: "2026-01-02", intro: "A short trip." },
    figures: [],
    travellers: ["A"],
    days: [day],
    route: [
      { location: "Budapest", country: "Hungary", lat: 47.4979, lng: 19.0402 },
      { location: "Debrecen", country: "Hungary", lat: 47.5316, lng: 21.6273 },
    ],
    madeOn: "2026-12-24",
    mapCreditUrl: "https://example.test/map-credits",
  };

  function colophonOf(book: ReturnType<typeof planBook>) {
    const page = book.volumes[0]?.pages.find((p) => p.kind === "colophon");
    return page?.kind === "colophon" ? page : undefined;
  }

  test("mapTerrain off: no elevation clause, no GeoNames/HydroSHEDS clause", () => {
    const book = planBook(source, specFor(DEFAULT_OPTIONS), { ...DEFAULT_OPTIONS, mapTerrain: false });
    expect(colophonOf(book)?.mapCredit).toBeUndefined();
  });

  test("mapTerrain on, before the relief pre-pass runs: no elevation clause yet", () => {
    // `planBook` never fetches a tile — this module does no network work —
    // so the plan alone cannot yet say a relief frame was actually drawn.
    const book = planBook(source, specFor(DEFAULT_OPTIONS), { ...DEFAULT_OPTIONS, mapTerrain: true });
    const credit = colophonOf(book)?.mapCredit;
    expect(credit).toContain("HydroSHEDS");
    expect(credit).not.toContain("Elevation data");
    expect(credit).not.toContain("EU-DEM");
  });

  test("elevationRegionsFor names only the region a relief frame actually touched", () => {
    // Central/eastern Hungary — nowhere near Austria's, Norway's or the
    // US's own coarse boxes (`ELEVATION_REGION_BOXES` in plan.ts).
    const hungary = { minLat: 46.5, maxLat: 48.0, minLng: 18.5, maxLng: 21.7 };
    expect(elevationRegionsFor(hungary)).toEqual(["eu"]);
  });

  test("a relief frame drawn only over Hungary credits EU-DEM and the global base, nothing else", () => {
    const hungary = { minLat: 46.5, maxLat: 48.0, minLng: 18.5, maxLng: 21.7 };
    const line = mapCreditLine(
      bookStrings("en"),
      { osm: false, places: false, rivers: false, elevationRegions: elevationRegionsFor(hungary) },
      "https://example.test/map-credits",
    );
    expect(line).toContain("EU-DEM (Copernicus)");
    expect(line).toContain("USGS SRTM/GMTED2010");
    expect(line).toContain("NOAA ETOPO1");
    expect(line).not.toContain("Austria");
    expect(line).not.toContain("Norway");
    expect(line).not.toContain("US 3DEP");
    expect(line).not.toContain("ArcticDEM");
  });

  test("applyElevationCredit rewrites the colophon once the relief pre-pass says what it drew", () => {
    const book = planBook(source, specFor(DEFAULT_OPTIONS), { ...DEFAULT_OPTIONS, mapTerrain: true });
    const volume = book.volumes[0];
    const before = colophonOf(book)?.mapCredit;
    expect(before).not.toContain("EU-DEM");

    const hungary = { minLat: 46.5, maxLat: 48.0, minLng: 18.5, maxLng: 21.7 };
    applyElevationCredit(volume, bookStrings("en"), "https://example.test/map-credits", [hungary]);

    const after = volume.pages.find((p) => p.kind === "colophon");
    const credit = after?.kind === "colophon" ? after.mapCredit : undefined;
    expect(credit).toContain("EU-DEM (Copernicus)");
    expect(credit).toContain("HydroSHEDS");
    expect(credit).not.toContain("Austria");
    expect(credit).not.toContain("…");
  });

  test("applyElevationCredit does nothing when the pre-pass drew no relief", () => {
    const book = planBook(source, specFor(DEFAULT_OPTIONS), { ...DEFAULT_OPTIONS, mapTerrain: true });
    const volume = book.volumes[0];
    const before = colophonOf(book)?.mapCredit;
    applyElevationCredit(volume, bookStrings("en"), "https://example.test/map-credits", []);
    const after = volume.pages.find((p) => p.kind === "colophon");
    expect(after?.kind === "colophon" ? after.mapCredit : undefined).toBe(before);
  });
});

describe("a relief id pushes exactly one image shape, sized to the map's own clip", () => {
  test("the image shape carries the given id and the page's clip box", () => {
    const spec = specFor(DEFAULT_OPTIONS);
    const points: MappedPoint[] = [
      { location: "Interlaken", country: "Switzerland", lat: 46.6863, lng: 7.8632, x: 0, y: 0 },
      { location: "Zermatt", country: "Switzerland", lat: 46.0207, lng: 7.7491, x: 0, y: 0 },
    ];
    const shapes = routePageShapes(
      spec,
      points,
      "full",
      "left",
      "caption",
      "closeup",
      false,
      false,
      true,
      undefined,
      "relief",
    );
    const images = (shapes?.inside ?? []).filter((s) => s.kind === "image");
    expect(images).toHaveLength(1);
    const image = images[0] as Extract<(typeof images)[number], { kind: "image" }>;
    expect(image.id).toBe("relief");
    expect(image.x).toBe(shapes!.clip.x);
    expect(image.y).toBe(shapes!.clip.y);
    expect(image.width).toBe(shapes!.clip.width);
    expect(image.height).toBe(shapes!.clip.height);
  });
});
