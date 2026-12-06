import { describe, expect, test } from "vitest";
import { excludeLongLegs, type MappedPoint } from "../src/engine/plan";
import { findReturnLegs, routePageShapes } from "../src/engine/routeMap";
import { specFor } from "../src/engine/build";
import { DEFAULT_OPTIONS } from "../src/engine/options";
import { measure } from "../src/engine/text";
import { mm, contentBoxMm } from "../src/engine/spec";
import { basemapForRoute } from "../src/app/basemap";

const p = (location: string, lat: number, lng: number) => ({ location, lat, lng });

/** Asia 2018 as `getPlaces` returns it on 2026-09-22. */
const ASIA = [
  p("Ho Chi Minh City", 10.78, 106.70), p("Ho Chi Minh City", 10.77, 106.69), p("Hanoi", 21.03, 105.85),
  p("Tan Lac", 20.62, 105.27), p("The Peak Tower", 22.27, 114.15), p("Taipei 101", 25.03, 121.56),
  p("Xinyi District", 25.03, 121.57), p("Yuchi Township", 23.85, 120.92), p("Xuanzang Temple", 23.84, 120.93),
  p("Taroko National Park", 24.16, 121.62), p("Neihu District", 25.08, 121.59), p("Shanghai", 31.22, 121.54),
];
/** Thailand 2025: a Swiss day before the flight and a Swiss day after it. */
const THAILAND = [
  p("Bachenbülach", 47.52, 8.54), p("Khlong Toei", 13.72, 100.56), p("Mahanakhon", 13.72, 100.53),
  p("Phuket", 7.95, 98.34), p("Phuket", 7.90, 98.30), p("Ao Phang Nga", 8.25, 98.60), p("Phuket", 7.88, 98.39),
  p("Khai Nok", 7.97, 98.52), p("Lat Krabang", 13.73, 100.75), p("Suvarnabhumi", 13.69, 100.75), p("Lenzburg", 47.39, 8.17),
];

describe("which endpoints the map frame drops", () => {
  test("Shanghai, a 700 km last leg, stays", () => {
    expect(excludeLongLegs(ASIA).map((x) => x.location)).toContain("Shanghai");
  });
  test("both Swiss ends of a Thailand trip still go", () => {
    const kept = excludeLongLegs(THAILAND).map((x) => x.location);
    expect(kept).not.toContain("Bachenbülach");
    expect(kept).not.toContain("Lenzburg");
    expect(kept).toHaveLength(THAILAND.length - 2);
  });
  test("a three-stop route drops only the flight in", () => {
    // A→B is a long flight, B→C a few km apart — the two-leg median special
    // case (B2034) means only the longer leg's endpoint, A, can ever clear
    // the threshold; B and C always survive.
    const kept = excludeLongLegs([p("A", 47, 8), p("B", 13, 100), p("C", 13.1, 100.1)]).map((x) => x.location);
    expect(kept).toEqual(["B", "C"]);
  });
});

describe("the numbered style's margin legend matches the map's own digits", () => {
  test("legend line 1 still names stop 1 once the first endpoint is dropped", () => {
    // Zurich→Bangkok is ~9000 km, well over TRANSIT_LEG_KM, and the three
    // Bangkok-area stops are all a few km apart — only the Zurich endpoint
    // is dropped (B2034).
    const mapped = (location: string, lat: number, lng: number, country: string): MappedPoint => ({
      location,
      lat,
      lng,
      country,
      x: 0,
      y: 0,
    });
    const points: MappedPoint[] = [
      mapped("Zurich", 47.4, 8.5, "Switzerland"),
      mapped("Bangkok", 13.7, 100.5, "Thailand"),
      mapped("Khlong Toei", 13.72, 100.56, "Thailand"),
      mapped("Suvarnabhumi", 13.69, 100.75, "Thailand"),
    ];
    const drawn = excludeLongLegs(points);
    expect(drawn.map((x) => x.location)).toEqual(["Bangkok", "Khlong Toei", "Suvarnabhumi"]);

    const spec = specFor(DEFAULT_OPTIONS);
    const shapes = routePageShapes(spec, points, "full", "left", "caption", "numbered");
    const legendLines = (shapes?.outside ?? [])
      .filter((s): s is Extract<typeof s, { kind: "text" }> => s.kind === "text")
      .map((s) => s.text)
      .filter((t) => /^\d+\. /.test(t));
    expect(legendLines[0]).toBe("1. Bangkok");
  });
});

describe("B2049 — mapPlaces and mapTerrain, both off by default", () => {
  const spec = specFor(DEFAULT_OPTIONS);
  const ASIA_MAPPED: MappedPoint[] = [
    p("Ho Chi Minh City", 10.78, 106.70), p("Ho Chi Minh City", 10.77, 106.69), p("Hanoi", 21.03, 105.85),
    p("Tan Lac", 20.62, 105.27), p("The Peak Tower", 22.27, 114.15), p("Taipei 101", 25.03, 121.56),
    p("Xinyi District", 25.03, 121.57), p("Yuchi Township", 23.85, 120.92), p("Xuanzang Temple", 23.84, 120.93),
    p("Taroko National Park", 24.16, 121.62), p("Neihu District", 25.08, 121.59), p("Shanghai", 31.22, 121.54),
  ].map((point) => ({ ...point, country: "", x: 0, y: 0 }));

  test("off, whether absent or explicit, is the same shape list byte for byte", () => {
    const absent = routePageShapes(spec, ASIA_MAPPED, "full", "left", "caption", "closeup");
    const explicit = routePageShapes(spec, ASIA_MAPPED, "full", "left", "caption", "closeup", false, false, false);
    expect(JSON.stringify(explicit)).toBe(JSON.stringify(absent));
  });

  test("mapPlaces on draws town names, mapTerrain on draws named peaks, neither draws when off", () => {
    const off = routePageShapes(spec, ASIA_MAPPED, "full", "left", "caption", "closeup");
    const on = routePageShapes(spec, ASIA_MAPPED, "full", "left", "caption", "closeup", false, true, true);
    const textsOf = (s: typeof off) =>
      (s?.inside ?? [])
        .filter((x): x is Extract<typeof x, { kind: "text" }> => x.kind === "text")
        .map((x) => x.text);
    const offTexts = new Set(textsOf(off));
    const onTexts = textsOf(on);
    // Every stop's own name is still there — a detail switch adds, it never
    // takes a stop's own label away.
    for (const t of offTexts) expect(onTexts).toContain(t);
    // And something new is on the page that was not there before — a town
    // (`lib/ingest/geo.ts`'s own index) or a named peak (`peaksNear`).
    expect(onTexts.length).toBeGreaterThan(offTexts.size);
  });

  test("a town name never lands on a stop's own label box", () => {
    const on = routePageShapes(spec, ASIA_MAPPED, "full", "left", "caption", "closeup", false, true, true);
    const texts = (on?.inside ?? []).filter(
      (x): x is Extract<typeof x, { kind: "text" }> => x.kind === "text",
    );
    const stopNames = new Set(ASIA_MAPPED.map((p) => p.location));
    // The real metric, not a guess — `measure` is the same function
    // `routeMap.ts`'s own `widthOf` calls, and the half-heights are its
    // `routeLabelPlacementsV2` calls' own `lineHeight` arguments (3.6 for a
    // stop, 3.0 for a detail label) halved.
    const bbox = (t: { x: number; y: number; text: string; sizePt: number }, weight: "bold" | "regular") => {
      const w = measure(t.text, t.sizePt, weight) / mm(1);
      const half = weight === "bold" ? 1.8 : 1.5;
      return { left: t.x, right: t.x + w, bottom: t.y - half, top: t.y + half };
    };
    const overlaps = (
      a: { left: number; right: number; bottom: number; top: number },
      b: typeof a,
    ) => a.left < b.right && a.right > b.left && a.bottom < b.top && a.top > b.bottom;
    const stopLabels = texts.filter((t) => stopNames.has(t.text));
    const detailLabels = texts.filter((t) => !stopNames.has(t.text));
    let collisions = 0;
    for (const stop of stopLabels) {
      for (const detail of detailLabels) {
        if (overlaps(bbox(stop, "bold"), bbox(detail, "regular"))) collisions += 1;
      }
    }
    expect(collisions).toBe(0);
  });
});

describe("B2211 — towns and peaks are chosen by the frame actually drawn", () => {
  const spec = specFor(DEFAULT_OPTIONS);
  const mapped = (location: string, lat: number, lng: number): MappedPoint => ({
    location,
    lat,
    lng,
    country: "",
    x: 0,
    y: 0,
  });

  test("a close Budapest/Csepel-sziget route: mapPlaces on adds town labels, all inside the frame", () => {
    // The exact case the owner reported (B2211): a fixed
    // 3-degree pad reaches Vienna, Belgrade and Kraków, whose population
    // fills the whole 40-candidate query before it is ever checked against
    // this page's own box, leaving nothing for towns the map actually draws.
    const points = [mapped("Budapest", 47.4979, 19.0402), mapped("Csepel", 47.42, 18.99)];
    const off = routePageShapes(spec, points, "full", "left", "caption", "closeup");
    const on = routePageShapes(spec, points, "full", "left", "caption", "closeup", false, true, false);
    const stopNames = new Set(points.map((pt) => pt.location));
    const textsOf = (s: typeof off) =>
      (s?.inside ?? []).filter(
        (x): x is Extract<typeof x, { kind: "text" }> => x.kind === "text" && !stopNames.has(x.text),
      );
    const offDetail = textsOf(off);
    const onDetail = textsOf(on);
    expect(offDetail.length).toBe(0);
    expect(onDetail.length).toBeGreaterThan(0);

    // "All inside the frame": every town label lands inside the safe content
    // box the label placer itself was given, not somewhere off the trim.
    const box = contentBoxMm(spec, "left");
    for (const t of onDetail) {
      expect(t.x).toBeGreaterThanOrEqual(box.x);
      expect(t.x).toBeLessThanOrEqual(box.x + box.width);
      expect(t.y).toBeGreaterThanOrEqual(box.y);
      expect(t.y).toBeLessThanOrEqual(box.y + box.height);
    }
  });

  test("a close frame by Zugspitze: mapTerrain draws a Wetterstein peak, not the taller Alps giants beyond the page", () => {
    // Finsteraarhorn and Matterhorn are both taller than every peak in the
    // Wetterstein range and both well inside a fixed 5-degree box around
    // it — B2211's `peaksNear` defect. A frame this close to Zugspitze
    // should draw one of the range's own named summits (which peak, exactly,
    // is a placement-collision detail — Zugspitze itself sits right where
    // "Eibsee" does and can lose that argument to the stop's own label; the
    // range is what B2211 is actually about), and none of the distant
    // giants a fixed pad used to prefer.
    const points = [
      mapped("Garmisch-Partenkirchen", 47.4212, 10.9853),
      mapped("Eibsee", 47.4325, 10.9435),
    ];
    const off = routePageShapes(spec, points, "full", "left", "caption", "closeup");
    const on = routePageShapes(spec, points, "full", "left", "caption", "closeup", false, false, true);
    const textsOf = (s: typeof off) =>
      (s?.inside ?? []).filter((x): x is Extract<typeof x, { kind: "text" }> => x.kind === "text").map((x) => x.text);
    const WETTERSTEIN_PEAKS = [
      "Zugspitze",
      "Waxenstein",
      "Hohe Riffel",
      "Kramerspitz",
      "Hohes Egg",
      "Daniel",
      "Schöneck Spitze",
    ];
    expect(textsOf(off).some((t) => WETTERSTEIN_PEAKS.includes(t))).toBe(false);
    expect(textsOf(on).some((t) => WETTERSTEIN_PEAKS.includes(t))).toBe(true);
    for (const giant of ["Finsteraarhorn", "Matterhorn"]) {
      expect(textsOf(on)).not.toContain(giant);
    }
  });

  test('on "Länder ausgefüllt" (countries) the route page draws no town or peak detail even when both switches are on', () => {
    const points = [mapped("Budapest", 47.4979, 19.0402), mapped("Vienna", 48.2082, 16.3738)];
    const shapes = routePageShapes(spec, points, "full", "left", "caption", "countries", false, true, true);
    const stopNames = new Set(points.map((pt) => pt.location));
    const detailTexts = (shapes?.inside ?? []).filter(
      (x): x is Extract<typeof x, { kind: "text" }> => x.kind === "text" && !stopNames.has(x.text),
    );
    expect(detailTexts).toHaveLength(0);
  });
});

describe("coordinator review 2026-09-24 — a town never duplicates a stop, and never draws a city district", () => {
  const spec = specFor(DEFAULT_OPTIONS);
  const mapped = (location: string, lat: number, lng: number): MappedPoint => ({
    location,
    lat,
    lng,
    country: "",
    x: 0,
    y: 0,
  });

  test("Kathmandu → Pokhara: mapPlaces never prints a stop's own name a second time", () => {
    // The exact case the coordinator's rendered evidence caught: "Pokhara"
    // and "Kathmandu" are both real GeoNames towns, so once B2211's fix
    // stopped discarding genuinely nearby candidates, each stop's own name
    // came back as a second, separate label a centimetre from its own dot.
    const points = [mapped("Kathmandu", 27.7172, 85.324), mapped("Pokhara", 28.2096, 83.9856)];
    const on = routePageShapes(spec, points, "full", "left", "caption", "closeup", false, true, false);
    const texts = (on?.inside ?? [])
      .filter((x): x is Extract<typeof x, { kind: "text" }> => x.kind === "text")
      .map((x) => x.text);
    expect(texts.filter((t) => t === "Kathmandu")).toHaveLength(1);
    expect(texts.filter((t) => t === "Pokhara")).toHaveLength(1);
  });

  test("a town whose name only differs by accent or case from a stop's is still the same place", () => {
    // The comparison has to be diacritic- and case-insensitive, not exact:
    // an author's own spelling of a stop and GeoNames' own record of the
    // same town do not always agree on either.
    const points = [mapped("kathmandú", 27.7172, 85.324), mapped("Pokhara", 28.2096, 83.9856)];
    const on = routePageShapes(spec, points, "full", "left", "caption", "closeup", false, true, false);
    const texts = (on?.inside ?? [])
      .filter((x): x is Extract<typeof x, { kind: "text" }> => x.kind === "text")
      .map((x) => x.text);
    // The stop's own label is drawn once, in the author's own spelling; no
    // second "Kathmandu" from GeoNames' record of the same town.
    expect(texts.filter((t) => /^kathmand/i.test(t))).toHaveLength(1);
  });

  test("Budapest/Szigetszentmiklós/Tihany: mapPlaces never draws a Budapest city district", () => {
    // The other case the same rendered evidence caught: GeoNames' PPLX
    // feature code — a section of a populated place — includes Budapest's
    // own numbered kerület and named districts, none of which read as a
    // separate town on a map that already draws Budapest itself as a stop.
    const points = [
      mapped("Budapest", 47.4979, 19.0402),
      mapped("Szigetszentmiklós", 47.3417, 18.9694),
      mapped("Tihany", 46.9091, 17.8913),
      mapped("Budapest", 47.4979, 19.0402),
    ];
    const on = routePageShapes(spec, points, "full", "left", "caption", "closeup", false, true, false);
    const texts = (on?.inside ?? [])
      .filter((x): x is Extract<typeof x, { kind: "text" }> => x.kind === "text")
      .map((x) => x.text);
    expect(texts.length).toBeGreaterThan(0);
    for (const district of [
      "Budapest III. kerület",
      "Budapest XI. kerület",
      "Budapest XXII. kerület",
      "Kelenföld",
      "Óbuda",
      "Buda",
    ]) {
      expect(texts).not.toContain(district);
    }
  });
});

describe("B2212 — worldwide parks and peaks", () => {
  const spec = specFor(DEFAULT_OPTIONS);
  const mapped = (location: string, lat: number, lng: number): MappedPoint => ({
    location,
    lat,
    lng,
    country: "",
    x: 0,
    y: 0,
  });

  test("mapPlaces draws a park shape on a close European frame (a Kyiv-area reserve)", () => {
    const points = [mapped("A", 50.47, 30.598), mapped("B", 50.46, 30.613)];
    const on = routePageShapes(spec, points, "full", "left", "caption", "closeup", false, true, false);
    const parkPaths = (on?.inside ?? []).filter(
      (x): x is Extract<typeof x, { kind: "path" }> => x.kind === "path" && x.fill === "park",
    );
    expect(parkPaths.length).toBeGreaterThan(0);
  });

  test("mapPlaces draws a park shape on a close Asian frame (a Bhopal-area reserve)", () => {
    const points = [mapped("A", 23.235, 77.36), mapped("B", 23.225, 77.365)];
    const on = routePageShapes(spec, points, "full", "left", "caption", "closeup", false, true, false);
    const parkPaths = (on?.inside ?? []).filter(
      (x): x is Extract<typeof x, { kind: "path" }> => x.kind === "path" && x.fill === "park",
    );
    expect(parkPaths.length).toBeGreaterThan(0);
  });

  test("the public trip/map pages do not pay for the worldwide parks layer", () => {
    // B2212: `basemapForRoute` defaults `worldParks` to off — only the
    // photobook route map opts in (`routeMap.ts`'s `bundle = basemapForRoute(
    // framePoints, { worldParks: true })`). A caller that does not ask still
    // gets the Natural Earth US-only extract and nothing more, which is what
    // keeps `test/basemap.test.ts`'s "weighs kilobytes, not half a megabyte"
    // true for the public site's own trip and map pages.
    const withoutOptIn = basemapForRoute([
      { lat: 50.47, lng: 30.598 },
      { lat: 50.46, lng: 30.613 },
    ]);
    expect(withoutOptIn?.parks ?? []).toHaveLength(0);
  });
});

describe("B2222 — worldwide HydroRIVERS/HydroLAKES, gated on mapTerrain", () => {
  const spec = specFor(DEFAULT_OPTIONS);
  const mapped = (location: string, lat: number, lng: number): MappedPoint => ({
    location,
    lat,
    lng,
    country: "",
    x: 0,
    y: 0,
  });
  const RHINE = [
    mapped("Basel", 47.5596, 7.5886),
    mapped("Strasbourg", 48.5734, 7.7521),
    mapped("Koblenz", 50.3569, 7.5886),
  ];

  test("off, whether absent or explicit, is the same shape list byte for byte", () => {
    const absent = routePageShapes(spec, RHINE, "full", "left", "caption", "closeup");
    const explicit = routePageShapes(spec, RHINE, "full", "left", "caption", "closeup", false, false, false);
    expect(JSON.stringify(explicit)).toBe(JSON.stringify(absent));
  });

  test("mapTerrain on draws more river/lake ink on the Rhine route (Neckar, Main) than off", () => {
    const off = routePageShapes(spec, RHINE, "full", "left", "caption", "closeup");
    const on = routePageShapes(spec, RHINE, "full", "left", "caption", "closeup", false, false, true);
    const inkOf = (s: typeof off) =>
      (s?.inside ?? []).filter(
        (x): x is Extract<typeof x, { kind: "path" }> =>
          x.kind === "path" && (x.stroke === "waterLine" || x.fill === "water"),
      ).length;
    expect(inkOf(on)).toBeGreaterThan(inkOf(off));
  });

  test("mapPlaces alone (no mapTerrain) does not draw the worldwide layer", () => {
    // routeMap.ts gates `worldRivers` on `mapTerrain`, not `mapPlaces` —
    // unlike worldParks (B2212), which always fetches and gates only its
    // *painting* on `mapPlaces`. Rivers/lakes paint unconditionally once
    // fetched, so fetching them for `mapPlaces` alone would draw them with
    // no switch to turn them off and no colophon line to go with them.
    const off = routePageShapes(spec, RHINE, "full", "left", "caption", "closeup");
    const placesOnly = routePageShapes(spec, RHINE, "full", "left", "caption", "closeup", false, true, false);
    const inkOf = (s: typeof off) =>
      (s?.inside ?? []).filter(
        (x): x is Extract<typeof x, { kind: "path" }> =>
          x.kind === "path" && (x.stroke === "waterLine" || x.fill === "water"),
      ).length;
    expect(inkOf(placesOnly)).toBe(inkOf(off));
  });

  test("the public trip/map pages do not pay for the worldwide rivers/lakes layer", () => {
    // Same isolation B2212 already keeps for parks: a caller that does not
    // ask for `worldRivers` gets Natural Earth's own rivers/lakes only.
    const withOptIn = basemapForRoute(
      [
        { lat: 47.5596, lng: 7.5886 },
        { lat: 50.3569, lng: 7.5886 },
      ],
      { worldRivers: true },
    );
    const withoutOptIn = basemapForRoute([
      { lat: 47.5596, lng: 7.5886 },
      { lat: 50.3569, lng: 7.5886 },
    ]);
    expect((withOptIn?.rivers ?? []).length).toBeGreaterThan((withoutOptIn?.rivers ?? []).length);
  });
});

/**
 * B2229, reopened 2026-09-24. `findReturnLegs`'s original rule — a leg
 * dashes when its own reversed endpoints land within 35% of its length of
 * some earlier leg's — is geometric proximity between two line segments,
 * not a question about the trip. A real book's Susten Pass → Grimsel Pass →
 * Domodossola → Andermatt page dashed Domodossola → Andermatt: that leg
 * runs roughly parallel and close to Grimsel → Domodossola, which it never
 * retraces, and Andermatt was never visited before at all.
 *
 * The rule is now deterministic and asks about stops, never geometry: a leg
 * dashes exactly when its end stop is one the trip already visited earlier
 * in its own order (`findReturnLegs`'s own `samePlace` — the same stop, or
 * within 2 km), and its start is not that same place.
 */
describe("B2229 — an out-and-back leg draws dashed, not as a second stroke", () => {
  const spec = specFor(DEFAULT_OPTIONS);
  const mapped = (location: string, lat: number, lng: number): MappedPoint => ({
    location,
    lat,
    lng,
    country: "",
    x: 0,
    y: 0,
  });

  test("findReturnLegs: matches by stop, not by drawn geometry", () => {
    const outAndBack = [
      { location: "Budapest", lat: 47.4979, lng: 19.0402 },
      { location: "Szigetszentmiklós", lat: 47.3417, lng: 18.9694 },
      { location: "Tihany", lat: 46.9091, lng: 17.8913 },
      { location: "Budapest", lat: 47.4979, lng: 19.0402 },
    ];
    expect(findReturnLegs(outAndBack)).toEqual([null, null, 0]);

    const aToBToAToCToA = [
      { location: "A", lat: 47.0, lng: 8.0 },
      { location: "B", lat: 47.5, lng: 8.5 },
      { location: "A", lat: 47.0, lng: 8.0 },
      { location: "C", lat: 46.5, lng: 7.5 },
      { location: "A", lat: 47.0, lng: 8.0 },
    ];
    expect(findReturnLegs(aToBToAToCToA)).toEqual([null, 0, null, 0]);

    // Susten Pass → Grimsel Pass → Domodossola → Andermatt: real coordinates
    // from the book that found this bug. Andermatt was never visited
    // before, and no leg reuses ground the trip already stood on — the
    // previous geometric rule dashed the last leg anyway.
    const noReturn = [
      { location: "Susten Pass", lat: 46.7306, lng: 8.4429 },
      { location: "Grimsel Pass", lat: 46.5711, lng: 8.3553 },
      { location: "Domodossola", lat: 46.1145, lng: 8.2895 },
      { location: "Andermatt", lat: 46.6336, lng: 8.5942 },
    ];
    expect(findReturnLegs(noReturn)).toEqual([null, null, null]);

    const onward = [
      { location: "Basel", lat: 47.5596, lng: 7.5886 },
      { location: "Strasbourg", lat: 48.5734, lng: 7.7521 },
      { location: "Koblenz", lat: 50.3569, lng: 7.5886 },
    ];
    expect(findReturnLegs(onward)).toEqual([null, null]);
  });

  function dashedAndPlain(points: MappedPoint[]) {
    const shapes = routePageShapes(spec, points, "full", "left", "caption", "closeup");
    const lines = (shapes?.inside ?? []).filter(
      (s): s is Extract<typeof s, { kind: "polyline" }> => s.kind === "polyline" && s.tone === "accent",
    );
    return { dashed: lines.filter((l) => (l.dashMm ?? 0) > 0), plain: lines.filter((l) => !l.dashMm) };
  }

  test("Budapest → Szigetszentmiklós → Tihany → Budapest: dashes only Tihany → Budapest", () => {
    const points = [
      mapped("Budapest", 47.4979, 19.0402),
      mapped("Szigetszentmiklós", 47.3417, 18.9694),
      mapped("Tihany", 46.9091, 17.8913),
      mapped("Budapest", 47.4979, 19.0402),
    ];
    const { dashed, plain } = dashedAndPlain(points);
    expect(dashed).toHaveLength(1);
    expect(plain).toHaveLength(1);
  });

  test("A → B → A → C → A: dashes B → A and C → A, two separate dashed strokes", () => {
    const points = [
      mapped("A", 47.0, 8.0),
      mapped("B", 47.5, 8.5),
      mapped("A", 47.0, 8.0),
      mapped("C", 46.5, 7.5),
      mapped("A", 47.0, 8.0),
    ];
    const { dashed, plain } = dashedAndPlain(points);
    // B → A and C → A never share a run (A → B → A is undashed, dashed,
    // undashed, dashed in leg order), so they flush as two strokes each.
    expect(dashed).toHaveLength(2);
    expect(plain).toHaveLength(2);
  });

  test("Susten Pass → Grimsel Pass → Domodossola → Andermatt: dashes nothing", () => {
    const points = [
      mapped("Susten Pass", 46.7306, 8.4429),
      mapped("Grimsel Pass", 46.5711, 8.3553),
      mapped("Domodossola", 46.1145, 8.2895),
      mapped("Andermatt", 46.6336, 8.5942),
    ];
    const { dashed } = dashedAndPlain(points);
    expect(dashed).toHaveLength(0);
  });

  test("Basel → Strasbourg → Koblenz: dashes nothing", () => {
    const points = [
      mapped("Basel", 47.5596, 7.5886),
      mapped("Strasbourg", 48.5734, 7.7521),
      mapped("Koblenz", 50.3569, 7.5886),
    ];
    const { dashed } = dashedAndPlain(points);
    expect(dashed).toHaveLength(0);
  });
});
