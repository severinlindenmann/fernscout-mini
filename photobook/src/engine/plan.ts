/**
 * A trip becomes a page plan.
 *
 * This module is pure: no filesystem, no PDF, no image decoding. It takes a
 * `BookSource` — the trip flattened into days, photos and numbers — and
 * returns the exact sequence of pages, with every rectangle already measured
 * in millimetres from the trim corner. The renderer then does nothing but
 * draw what it is told, and the whole layout can be unit-tested without a byte
 * of PDF.
 *
 * The layout is **opinionated, not configurable**. There is no template
 * system, no theme layer and no per-trip override, because there is one user
 * and a template system is a way of avoiding the decision rather than making
 * it. The decisions taken here, once:
 *
 *  - **Every day opens with its own page** — date, place, what happened. The
 *    trip is a journal; a book of photographs without the writing is a
 *    different, lesser object.
 *  - **A day's words share their page with a photograph**, which fills the
 *    foot of it and bleeds off three edges. A heading and three lines of prose
 *    alone on a 210mm page reads as a mistake rather than as space.
 *  - **Some days open with a photograph that fills the paper**, and
 *    deliberately not all of them: a chapter's first day and roughly every
 *    third after it. When every photograph is the loudest, none of them is,
 *    and the rhythm a reader moves through never changes.
 *  - **The rest are framed** in grids chosen by aspect ratio, with the caption
 *    underneath where there is room for it. A photograph with no group to join
 *    runs to the outer edge rather than floating in the middle of the page.
 *  - **Countries are chapters.** Not weeks, not "highlights" — a border is the
 *    thing a reader already has a mental model for.
 *  - **A book that would exceed the binder's maximum becomes several volumes**
 *    rather than a brick or a silent truncation.
 */

import type { Figure } from "../app/travellers/vocabulary";
import {
  bleedBoxMm,
  contentBoxMm,
  effectiveDpi,
  HERO_FLOOR_DPI,
  mm,
  normalisePageCount,
  requiredPixels,
  sideOf,
  type BookSpec,
  type PageSide,
  type RectMm,
} from "./spec.ts";
import { computeCoverGeometry, type CoverGeometry } from "./coverGeometry.ts";
import { layoutPhotoSizes, type FreeCover, type FreeElement, type FreeLayout, type FreeStop } from "./free.ts";
import { formatDate, formatDateRange, measure, wrap } from "./text.ts";
import { isPlottable } from "../app/mapFrame.ts";
import { distanceKm } from "../app/ingest/geo.ts";
import {
  DEFAULT_BACK_STYLE,
  DEFAULT_CHAPTER_STYLE,
  DEFAULT_MAP_STYLE,
  DEFAULT_OPTIONS,
  DEFAULT_TITLE_STYLE,
  MOSAIC_PHOTO_COUNT,
  PHOTO_BUDGET_TARGETS,
  type BackStyle,
  type BookOptions,
  type ChapterStyle,
  type DayLayout,
  type Focal,
  type MapStyle,
  type TextForm,
  type TextSetting,
  type TitleStyle,
} from "./options.ts";
import { geoAzimuthalEqualArea, geoConicEqualArea, type GeoProjection } from "d3-geo";
import { bookStrings, countryName, fill, type BookLocale, type BookStrings } from "./strings.ts";
import {
  costsShapes,
  openerBaseline,
  spendPageShapes,
  transportShapes,
  weatherPageShapes,
  type ChartShape,
} from "./charts.ts";

// ---------------------------------------------------------------------------
// What the planner is given
// ---------------------------------------------------------------------------

export type BookPhoto = {
  /** Opaque to the planner; the renderer resolves it to bytes. The source
   * writes it relative to whichever root holds it, so it is also readable
   * enough to be the label in a warning — see `bookFile` in `source.ts` for
   * why it is not an absolute path. */
  file: string;
  /** Overrides `file` in a warning, for a caller that has a better name. */
  label?: string;
  width: number;
  height: number;
  caption?: string;
  /** Set when this is the web derivative because the kept original could not
   * be printed. The planner says so in any low-resolution warning, so a soft
   * page is never explained by resolution alone (B13). */
  fallbackReason?: string;
  /**
   * The entry's own gallery `src` — the web derivative a browser can actually
   * fetch, e.g. `/media/alps-2024/grimsel-and-rain/01.jpg`. Never the print
   * file: `file` above may be content-root-relative or carry an `originals:`
   * prefix pointing outside anything the web server serves (see `bookFile` in
   * `source.ts`), so a preview needs this instead. Optional only so the
   * hand-built `BookPhoto` fixtures in the planner's own tests, which never
   * reach a web preview, keep compiling; `buildBookSource` always sets it.
   */
  webSrc?: string;
  /**
   * Where `cover()` crops from, when it crops at all — B513.
   *
   * Set from `BookOptions.focalPoints` by `withFocal` below, keyed by
   * `webSrc`, before a day's photographs reach any placement code. Absent
   * means the centre, which is what `cover()` has always done.
   */
  focal?: Focal;
  /**
   * What the sidecar already knows about this photograph — B1956.
   *
   * Both are optional and both are absent for every journal that never paid
   * for descriptions, for every hand-built fixture, and for every photograph
   * uploaded before B1865/B1866. Absent is not "neutral": the rules below
   * detect it and keep the positional pick the planner has always made, so a
   * book with no blocks plans byte-identically to one planned before this
   * existed. `paid/test/photobook-layout-rules.test.ts` pins that.
   *
   * `tags` is already filtered by the source: it is set only at `medium` or
   * `high` confidence and only from `DESCRIBED_TAG_VOCABULARY`, so nothing
   * downstream has to re-check either — `confidence: "low"` arrives here as
   * no tags at all, which is the same thing as never having asked.
   */
  tags?: readonly string[];
  /**
   * The three signals of 2026-09-22, from the same block as `tags` and
   * through the same confidence gate. All optional; absent is "the planner
   * decides as it always did". `subject` is the box the description drew
   * around the thing the picture is about, fractions of the frame.
   */
  subject?: { x: number; y: number; width: number; height: number };
  people?: number;
  printworthiness?: number;
};

export function labelOf(photo: BookPhoto): string {
  return photo.label ?? photo.file;
}

/** The trip's title and year, exactly as `coverFor` prints them down the
 * spine — B642. Exported so the order page can show the same string it is
 * about to pay to have printed, rather than a second copy of the format.
 *
 * The year is appended because most titles do not carry one and a shelf of
 * books called "Portugal" is unreadable — but it is not appended to a title
 * that already says it. "Algarve 2026" was printing as "Algarve 2026 · 2026"
 * down the spine of a book somebody paid for. B1544.
 *
 * A title naming a *different* year than the trip started still gets the
 * trip's year appended: that is the author contradicting their own dates, and
 * hiding it would be us deciding which of the two is right.
 *
 * `override` is the owner's own spine text (`BookOptions.spineText`), which
 * wins outright — including over the year. Blank or absent means derive it,
 * which is the normal case and what every book printed before B1544 did.
 */
export function spineTextFor(title: string, start: string, override?: string): string {
  // B2005: an emptied field means no spine text at all, not the derived title.
  if (override !== undefined) return override.trim();
  const year = start.slice(0, 4);
  return title.includes(year) ? title : `${title} · ${year}`;
}

export type BookDay = {
  date: string;
  title: string;
  location: string;
  country: string;
  countryCode?: string;
  lat: number;
  lng: number;
  paragraphs: string[];
  photos: BookPhoto[];
  /**
   * How this day was travelled, when the entry recorded it.
   *
   * `mode` is one of the site's own `TransportMode` values. The book prints
   * it on the day's page and counts it on the "how we moved" page; a day that
   * never said is simply a day with no line about it, which is most of them
   * on most trips.
   */
  transport?: { mode: string; from: string; to: string };
};

export type BookCosts = {
  baseCurrency: string;
  total: number;
  preparation: number;
  onTheRoad: number;
  perDay: number;
  byCategory: { category: string; amount: number }[];
  byCountry: { country: string; amount: number; nights: number }[];
  budget?: { total: number; days: number };
  /**
   * What each day of the trip cost, and the running total — B565.
   *
   * The same `byDay` the site's own cost page charts, carried through so the
   * book can draw the shape of the spending rather than only its sum. Empty on
   * a trip that has not begun, which is why the analytics page checks it
   * rather than assuming a trip with a total has days.
   */
  byDay: { date: string; amount: number; cumulative: number }[];
  /** Planned cumulative spend, one value per entry of `byDay`, when the trip
   * declared a budget. Absent otherwise, and never manufactured. */
  budgetCurve?: number[];
};

/**
 * The trip's own weather, as `lib/weatherStats.ts` already added it up — B565.
 *
 * Structural rather than the summary type itself so `plan.ts` stays pure and
 * free of the site's day reader; `source.ts` maps `summariseWeather`'s answer
 * onto it and computes nothing of its own. **Every number here is a
 * measurement out of a day's `weatherData`.** A day with no reading appears in
 * `byDay` with nothing in it, which is what puts the gap in the chart.
 */
export type BookWeather = {
  measured: number;
  missing: number;
  avgHigh?: number;
  avgLow?: number;
  byDay: { date: string; tempMin?: number; tempMax?: number; precipitation?: number }[];
  /** Every distinct source, in the order first seen, for the credit line. */
  sources: string[];
};

export type RoutePoint = {
  location: string;
  country: string;
  /** ISO-2, when the day said one — used only by the "countries" map style
   * (B1813) to group stops into the country shapes it fills. Absent means
   * that style falls back to `country` as its own key, which still groups
   * correctly but cannot look a name up in `lib/worldCountries.json`. */
  countryCode?: string;
  lat: number;
  lng: number;
};

export type BookSource = {
  trip: {
    id: string;
    title: string;
    tagline?: string;
    start: string;
    end: string;
    intro: string;
    /** fernscout-mini: the intro page's heading instead of the book's word for "intro" ("" for none). */
    introHeading?: string;
    /** The journal's own named cover photograph (`MediaTile.src`), when the
     * owner picked one — B1815's title-page photo selection prefers this over
     * guessing. Absent when nobody named one; never the site's own auto-picked
     * fallback (`pickCover` in `lib/api/v2/trips.ts`), which is a *guess* and
     * not something the owner named. */
    cover?: string;
  };
  /** Who is credited, by name. The byline. */
  travellers: string[];
  /**
   * How they are **drawn** — see lib/travellers/. A different question from
   * the byline above, and empty when nobody has been described, in which case
   * the book prints no figures at all rather than guessing (B497).
   */
  figures: Figure[];
  days: BookDay[];
  /** Every printable photograph of the trip, for a cover named by hand —
   * B2044. Absent (a test source) means the pages' own photographs. */
  titleCandidates?: BookPhoto[];
  route: RoutePoint[];
  costs?: BookCosts;
  /** Absent when the journal has the capability off, or when no day of the
   * trip carries a reading. Never synthesised. */
  weather?: BookWeather;
  /** The date printed in the colophon. Passed in rather than read from the
   * clock so that a plan is reproducible and testable. */
  madeOn: string;
  siteUrl?: string;
  /** The public page with the full wording of every map-data source this
   * book might credit — B2260. Built from the site's own configured origin
   * (`lib/site.ts`'s `mapCreditUrl`), the same way `siteUrl` is, so this
   * module never has to know a host name. Absent only in a hand-built test
   * source; a real one always has one. */
  mapCreditUrl?: string;
  /**
   * The people this journal let in, by name.
   *
   * **Names and nothing else.** Never an address, never an email — the same
   * rule `paid/postcard/lib/postcard/receipt.ts` states for mail, and for the same reason:
   * a book is handed around, left on a table and eventually given away, which
   * is a worse place for somebody's address than an inbox.
   *
   * Passed in rather than read here: contacts are rows and this module is
   * pure. `buildBookSource` cannot reach a database and should not learn how.
   */
  followers?: string[];
  /** Warnings raised while the source was assembled — a photograph printed
   * from its web copy, for instance. Whoever built the source knows things
   * the planner cannot see, and they belong in the same list. */
  notes?: BookWarning[];
};

// ---------------------------------------------------------------------------
// What the planner produces
// ---------------------------------------------------------------------------

export type PhotoLayout =
  | "full-bleed"
  | "panorama"
  | "single"
  | "feature"
  | "pair-portrait"
  | "pair-stacked"
  | "trio-portrait"
  | "quad";

export type PhotoPlacement = {
  photo: BookPhoto;
  /** The slot. The image is clipped to this. */
  clip: RectMm;
  /** Where the image is drawn — larger than `clip` when it is cover-cropped. */
  draw: RectMm;
  caption?: string;
  captionBox?: RectMm;
  /** Resolution the photo actually prints at, at this size. */
  dpi: number;
};

/** The equirectangular space the baked world outline lives in (lib/worldLand.json). */
export const MAP_SPACE = { width: 1000, height: 500 };

export type RouteView = { x: number; y: number; width: number; height: number };

export type MappedPoint = {
  location: string;
  country: string;
  countryCode?: string;
  lat: number;
  lng: number;
  x: number;
  y: number;
};

/**
 * The include-switch that put a page in the book, when one did — B562.
 *
 * A key of `BookOptions`, so the composer can caption the page with the words
 * that switch uses on the settings panel ("the route map", "the cost
 * summary") rather than with the planner's own name for the page kind. Named
 * here rather than derived from `kind` in the renderer for B517's reason: the
 * gating decision is made in `draftsForFront`/`draftsForBack`/
 * `draftsForChapter`, and a second copy of it elsewhere is a copy that drifts.
 */
export type BookPageOption =
  | "includeText"
  | "includeMap"
  | "includeChapters"
  | "includeCosts"
  | "includeCharts";

export type BookPage = { number: number; side: PageSide; from?: BookPageOption } & (
  | {
      kind: "title";
      title: string;
      tagline?: string;
      dates: string;
      travellers: string;
      /** How to draw the party above the title. Empty draws nobody. */
      figures: Figure[];
      volume?: string;
      /** Sketch-quality title page variant — B1815. `"journal"` is today's
       * one and only title page; see `TitleStyle`. */
      style: TitleStyle;
      /** The one photograph a photo-carrying style asks for, when the trip
       * has one — `"magazine"`, `"window"` and `"fullbleed"`. */
      photo?: PhotoPlacement;
      /** Four photographs, for `"grid"`. */
      photos?: PhotoPlacement[];
      /** The route, projected, for `"map"` — the same shape a route page
       * carries. */
      route?: { view: RouteView; points: MappedPoint[] };
      /** See `BookPage`'s `"route"` variant — B2049. Always resolved,
       * present whether or not this style draws a route, for the same
       * "never repeat the default rule" reason. */
      mapStyle: MapStyle;
      /** See `BookOptions.mapPlaces` — B2049. */
      mapPlaces: boolean;
      /** See `BookOptions.mapTerrain` — B2049. */
      mapTerrain: boolean;
      /** The route's own stops, in order, for `"places"`. */
      places?: string[];
      /**
       * The trip's introduction, wrapped, printed under the byline — B2028.
       * Present only when it fits there; otherwise the introduction has its
       * own page, exactly as before. Verbatim and never cut: see
       * `titleIntroLines`.
       */
      intro?: string[];
    }
  | { kind: "intro"; heading: string; lines: string[] }
  | {
      kind: "route";
      /**
       * A route spread is two facing pages showing one map — unless the
       * journey is compact enough that one trim page fits it better than a
       * forced 2:1 spread does, in which case it is `"full"`: one page,
       * unpaired, printing the whole map itself (B1000).
       */
      half: "left" | "right" | "full";
      view: RouteView;
      points: MappedPoint[];
      caption: string;
      /** See `BookOptions.mapStyle`. Always resolved — `DEFAULT_MAP_STYLE`
       * rather than absent — so `render.ts` never has to repeat the default
       * rule. */
      mapStyle: MapStyle;
      /** See `BookOptions.mapPlaces` — B2049. Always resolved, `false`
       * rather than absent, for the same reason `mapStyle` is. */
      mapPlaces: boolean;
      /** See `BookOptions.mapTerrain` — B2049. */
      mapTerrain: boolean;
    }
  | {
      kind: "chapter";
      /** "Chapter 2 of 5", already in the book's language. */
      label: string;
      /**
       * The party, to draw walking in at the foot of the divider — B727.
       * Empty unless `includeFigureMarks` is on *and* the journal has
       * described somebody; the renderer draws nothing for an empty list, so
       * there is one condition rather than two.
       */
      figures: Figure[];
      country: string;
      countryCode?: string;
      dates: string;
      stats: string;
      index: number;
      of: number;
      /** Sketch-quality chapter divider variant — B1815. `"stats"` is today's
       * divider; see `ChapterStyle`. */
      style: ChapterStyle;
      /** The chapter's own photograph, for `"fullbleed"`. */
      photo?: PhotoPlacement;
      /** A map fragment of just this chapter's stops, for `"map"`. */
      route?: { view: RouteView; points: MappedPoint[] };
    }
  | {
      kind: "day";
      date: string;
      dateLabel: string;
      title: string;
      location: string;
      lines: string[];
      truncated: boolean;
      captions: string[];
      /** "(continued on the website)", in the book's language. */
      continued: string;
      /** Set when the day's words share their page with a photograph — see
       * the note beside PHOTO_SHARE in `materialise`. */
      photo?: PhotoPlacement;
      /** The second foot photograph, when the day was short enough for two —
       * B2033. */
      secondPhoto?: PhotoPlacement;
      /** "Drove · Zion National Park → Bryce Canyon", when the entry said so. */
      leg?: { mode: string; text: string };
      /**
       * This day's own weather, as the archive or the person's instrument
       * measured it — B1978. `"18–24 °C · 3 mm"`, already formatted, drawn
       * at the right-hand end of the location line. **Absent whenever the
       * day carries no reading**, which is most days of most trips: a book
       * must never print a temperature nobody measured.
       */
      weather?: string;
      /** A named text-shape override this page was drawn under — B1815,
       * sketch quality. Absent is today's page. */
      textForm?: TextSetting;
      /** Where the second column starts, as an index into `lines` — set only
       * for `textForm: "twocolumn"`. */
      columnSplit?: number;
    }
  | {
      kind: "photos";
      layout: PhotoLayout;
      placements: PhotoPlacement[];
      /**
       * The day this spread belongs to, when it belongs to one — B534.
       *
       * Set in `materialise` from the draft it came from, which is set in
       * `draftsForChapter` from `chapterDay.date` and carried through
       * `expandToMinimum`'s split. Absent for front matter (title, route,
       * costs, colophon), which belongs to no day. Do not reconstruct this by
       * scanning backwards to the nearest preceding "day" page — that
       * silently attaches the wrong day the first time the page order
       * changes, which is exactly the bug B517 already fixed once for
       * `BookWarning.date`.
       */
      date?: string;
    }
  | { kind: "followers"; heading: string; note: string; names: string[] }
  | {
      kind: "transport";
      heading: string;
      /** Most-used first. `label` is already the plural a reader wants. */
      modes: { mode: string; label: string; days: number }[];
      /** The longest single leg, when there is one worth naming. */
      note?: string;
      /**
       * The page, drawn — B565.
       *
       * Every mark and every label, in millimetres, computed once here by
       * `paid/photobook/lib/photobook/charts.ts` so the PDF and the browser preview cannot
       * disagree about the page a customer is buying. The fields above are
       * kept because they are what a test and the CLI summary read; the
       * renderers read this.
       */
      shapes: ChartShape[];
    }
  | {
      kind: "costs";
      costs: BookCosts;
      heading: string;
      /** Every word on the page, decided here. The renderer draws what it is
       * given — it had these as English literals, which is how the book stayed
       * English while the days it printed were translated. */
      labels: {
        total: string;
        before: string;
        onRoad: string;
        perDay: string;
        budgeted: string;
        spent: string;
        where: string;
        budgetVsActual: string;
        byCountry: string;
        nights: string;
      };
      /** The page, drawn. See the `transport` variant. */
      shapes: ChartShape[];
    }
  | {
      /**
       * A page of charts — B565, and the one page kind that is off unless
       * asked for. Somebody printing a book of photographs may not want a
       * page of charts in it.
       *
       * One kind rather than one per subject: the page is nothing but its
       * shapes by the time it reaches a renderer, and a second variant would
       * be a second switch statement in both of them saying the same thing.
       */
      kind: "analytics";
      /** Which chart page this is, for tests and the CLI summary. */
      topic: "spend" | "weather";
      heading: string;
      shapes: ChartShape[];
    }
  | {
      kind: "colophon";
      heading: string;
      lines: string[];
      figures: Figure[];
      /** The one map-credit paragraph, small type, never truncated — B2260.
       * Absent when the book draws no basemap data anywhere in it. */
      mapCredit?: string;
      /** The gates `mapCredit` was built from, kept so the relief pre-pass
       * (`build.ts`/`preview/route.ts`, which alone knows whether relief was
       * actually fetched and over which ground) can rebuild it with the
       * elevation clause added — B2260. */
      mapCreditGates?: { osm: boolean; places: boolean; rivers: boolean };
    }
  | { kind: "blank" }
  | { kind: "blank" }
  /** A page the helper laid out itself (free.ts): its elements, and the trip's stops for map elements. */
  | { kind: "free"; background?: string; elements: FreeElement[]; stops: FreeStop[] }
);

export type CoverPlan = {
  /** back cover + spine + front cover + bleed (and, for a hardcover, wrap and
   * joints) on all four edges — the same numbers as `geometry`, kept
   * top-level for callers that only want the sheet size. */
  widthMm: number;
  heightMm: number;
  spineWidthMm: number;
  /** The whole shape a hardcover needs and a softcover doesn't: wrap, joints,
   * and the board panel's own size. `render.ts` lays the cover out from this
   * rather than from `spec.size` and a bare spine width — B885. */
  geometry: CoverGeometry;
  frontPhoto?: BookPhoto;
  title: string;
  subtitle?: string;
  dates: string;
  spineText: string;
  backLines: string[];
  /**
   * The trip's own stops, for the quiet route line the back panel draws —
   * B1979. The same `source.route` the map pages are framed from, carried on
   * the cover model so that `backCoverShapes` computes the line once and both
   * renderers draw it. Empty on a trip whose days carried no coordinates, and
   * then the back cover simply has no line on it.
   */
  route: RoutePoint[];
  /** How the party is drawn on the back panel — the same figures the title
   * page and the colophon use, empty when the journal has described nobody
   * (B497: a book never asserts who was there). */
  figures: Figure[];
  /** The back panel's own layout — B2216. `backCoverShapes` in `routeMap.ts`
   * is where each one is actually drawn; this is just which one. */
  backStyle: BackStyle;
  /** `backStyle: "photo"` only — the photograph that fills the panel. */
  backPhoto?: BookPhoto;
  /** `backStyle: "mosaic"` only — up to {@link MOSAIC_PHOTO_COUNT}
   * photographs, one per day where the volume has one, in day order. */
  backPhotos?: BookPhoto[];
  /** The helper's own cover (free.ts); when set it replaces every planned panel. */
  free?: FreeCover & { stops: FreeStop[] };
};

export type BookVolume = {
  index: number;
  of: number;
  title: string;
  pages: BookPage[];
  interiorPages: number;
  spineWidthMm: number;
  cover: CoverPlan;
};

export type BookWarning = {
  code:
    | "low-resolution"
    | "no-original"
    | "no-photos"
    | "no-large-photo"
    | "split-into-volumes"
    /**
     * A day that cannot be on the map because it has no coordinates — the
     * 2026-09-22 review: Asia 2018 said "12 stops" for 22 days and nothing
     * said which ten were missing. One per day, carrying `date`. It reports;
     * it never guesses a place. Raised whenever the map is on.
     */
    | "no-place"
    /**
     * A day's words did not all fit, and the rest is not printed — and since
     * B1815 there are exactly two ways to reach it, both of them narrow:
     *
     * 1. The day's own plan says `runOn: false`. Somebody asked for this day
     *    to stay one page; the warning is the honest answer to that.
     * 2. The page's own text budget holds no whole line at all
     *    (`fitDayText`'s `maxLines <= 0`), so `spillDayDrafts` has nowhere to
     *    continue to and stops rather than looping forever. That is a spec
     *    whose type is too big for its margins, not a long day, and no book
     *    size in `BOOK_SIZES` produces it.
     *
     * Everything else runs on for as many pages as the words need. A book
     * built from untouched days cannot raise this.
     */
    | "text-truncated"
    /**
     * More people followed the journey than the followers page can name —
     * B2036. The renderer used to stop drawing at the foot margin and say
     * nothing, and a person who read somebody's days as they were written is
     * the last name a keepsake should lose in silence. `detail` says how many
     * are not printed.
     */
    | "followers-truncated"
    | "blank-padding"
    /**
     * A blank leaf the gap solver could not talk its way out of — B2027, one
     * warning per blank, carrying the page it is on and `reason`. Alignment
     * demands paper only when no flexible page could hop across the obstacle,
     * no photo page of the day before it could be split, and the day had no
     * left-out photograph to take back; when it does, the leaf goes behind the
     * title or behind a chapter opener, which is where a printed book puts
     * one, and this says so rather than leaving somebody to find it.
     */
    | "blank-page"
    /**
     * A photograph the book left out and then printed after all, because the
     * page would otherwise have been blank — B2027. It replaces that
     * photograph's own `left-out-*` warning: less white and less left out in
     * one move, and the sheet says which photographs it was.
     */
    | "brought-back-for-gap"
    | "page-count"
    /** fernscout-mini: a photo in the folder that could not be used (not a JPEG, unreadable). */
    | "folder-photo"
    /**
     * A photograph the book did not print, and why — B1978.
     *
     * One code per reason, one warning per photograph, each carrying its own
     * `photos: [src]`, so the composer can list them and put any one back
     * (the existing `countByCode`/`photosByCode` in `BookReceipt.tsx` already
     * do exactly that for every other code). **Nothing is deleted**: the
     * photograph is still on the day, still in the gallery and still in the
     * journal — it is only not on a page.
     *
     * `left-out-room` is the pacing one and the only one the owner's own
     * answer controls: it means the day had more photographs than its share
     * of the book (`BookOptions.photoBudget`). The other five are the junk
     * rules in `buildBookSource`, and they apply whatever the budget is.
     */
    | "left-out-duplicate"
    | "left-out-screenshot"
    | "left-out-document"
    | "left-out-dark"
    | "left-out-small"
    | "left-out-room"
    /**
     * A caption is longer than the strip of paper under its photograph —
     * B1978. It used to be cut to one or two lines, silently, in the
     * renderer: the words a person wrote about a picture vanished somewhere
     * between the composer and the press and nothing anywhere said so.
     * `CAPTION_MAX_LINES` is still what prints, because the alternative is
     * printing over the photograph below, but now the plan says which
     * caption lost its ending.
     */
    | "caption-truncated";
  detail: string;
  /**
   * How many things this one warning stands for, when it stands for more than
   * itself — B549. `no-original` is raised once per *reason* and speaks for
   * every photograph that fell back for it, so a UI counting warnings by code
   * would say "one photograph" about fourteen. Absent means one.
   */
  count?: number;
  /**
   * The day this warning is about, when it is about one — `text-truncated`
   * and `no-place` (B2035), so far. A UI that needs to know which day
   * overflowed has to read this rather than parse `detail`: that string is
   * prose for a person, and rewording it (or translating it, or reordering
   * it) must not silently break something that was reading it as data.
   */
  date?: string;
  /**
   * The printed page this warning is about — `blank-page` only, so far
   * (B2027). Data, not prose: the sheet that lists the blanks says "page 3"
   * from this rather than by reading `detail`.
   */
  page?: number;
  /**
   * Why that leaf is blank, as one word a UI can translate — B2027. The
   * sentence in `detail` stays developer prose; this is what the omissions
   * sheet shows a person.
   */
  reason?: BlankReason;
  /**
   * Which photographs this warning is about, when it names any — B642, as
   * `webSrc` since B701. `low-resolution` carries the one photograph each
   * warning is about, so a reader can be *shown* which ones rather than told
   * how many. It used to be `labelOf()`'s path, which named a file the owner
   * never chose in a folder ingest named — true, and no help at all in
   * deciding whether this is the picture worth replacing.
   *
   * Empty for a photograph with no `webSrc`, which is only ever a hand-built
   * planner fixture: a warning that cannot be illustrated still counts.
   * A UI wanting the affected photographs reads this rather than `detail`,
   * which stays developer prose and still names files.
   */
  photos?: string[];
};

export type Photobook = {
  tripId: string;
  title: string;
  spec: BookSpec;
  volumes: BookVolume[];
  warnings: BookWarning[];
  photoCount: number;
  /**
   * The page kinds this *trip* has something to put on, whatever the switches
   * say — B1991.
   *
   * The composer could only ever ask what the book prints, which answers
   * "nothing to print" and "you turned it off" with the same silence: it told
   * an owner their costed trip had "no data for it", and a page taken out
   * stopped being a stop in the guided pass, so there was no way back to it.
   * Read off the same `source` the drafts are gated on, so the two cannot
   * disagree about what exists.
   */
  available: string[];
  /**
   * Where the book would crop each photograph absent a manual override —
   * B2051. `signalsFor` (`source.ts`) already centres a described photo's
   * `focal` on its `subject` box before `withFocal` ever runs, so this is
   * that same value, read back keyed by `webSrc` for every photo of every
   * day the trip has (excluded days included: an owner who brings a day back
   * should not see its crop handles reset to centre). Absent for a photo
   * with no described subject, which still falls back to `{0.5, 0.5}` same
   * as before.
   */
  subjectFocalPoints: Record<string, Focal>;
};

// ---------------------------------------------------------------------------
// Typography. One scale, derived from the page, so a book at any trim size
// keeps its proportions instead of needing a second set of numbers.
// ---------------------------------------------------------------------------

/** Fewer followers than this are two lines of the colophon — B2036. */
export const FOLLOWERS_PAGE_MIN = 7;

function followersNote(count: number, s: BookStrings): string {
  return count === 1 ? s.followersOne : fill(s.followersMany, { count: String(count) });
}

/**
 * The followers page, measured — B2036.
 *
 * One place decides where the block hangs and how many names fit, and the
 * PDF, the preview and the plan's warning all read it, so the page cannot
 * lose a name in one renderer and keep it in another. Millimetres, y
 * upwards, the eyebrow's baseline first; `nameLines` is what prints.
 */
export function followersLayout(
  c: RectMm,
  note: string,
  names: string[],
  type: ReturnType<typeof typeScale>,
): { eyebrow: number; noteLines: string[]; nameLines: string[]; truncated: boolean } {
  const noteLead = (type.subheading * 1.4) / mm(1);
  const nameLead = (type.body * 1.6) / mm(1);
  const noteLines = wrap(note, type.subheading, mm(c.width));
  const allNames = wrap(names.join("  \u00b7  "), type.body, mm(c.width));
  const needed = (lines: number) => 10 + 12 + noteLines.length * noteLead + 6 + lines * nameLead;
  const eyebrow = openerBaseline(c, needed(allNames.length) + 8);
  // Whatever stays above the foot margin once the block has risen as far as
  // it may. The renderer draws exactly these lines.
  const room = Math.floor((eyebrow - needed(0) - (c.y + 8)) / nameLead);
  const nameLines = allNames.slice(0, Math.max(0, room));
  return { eyebrow, noteLines, nameLines, truncated: nameLines.length < allNames.length };
}

/**
 * The colophon's eyebrow baseline — B2036. Rises from the opener baseline
 * only when its lines need it, and never so far that the party standing on
 * the block would leave the page.
 *
 * `mapCredit`, when present, is budgeted in the same small type the renderer
 * draws it in (`type.caption`, not `type.body`) — B2260. Its wrapped line
 * count has to be known here for the same reason every other line's is: the
 * block rises from the *bottom*, so nothing below it can be sized after the
 * fact.
 */
export function colophonEyebrow(
  c: RectMm,
  lines: string[],
  type: ReturnType<typeof typeScale>,
  withFigures: boolean,
  mapCredit?: string,
): number {
  const lead = (type.body * 1.5) / mm(1);
  const gap = (type.body * 0.9) / mm(1);
  const textMm = lines.reduce(
    (sum, line) => sum + (line ? wrap(line, type.body, mm(c.width)).length * lead : gap),
    0,
  );
  const creditLead = (type.caption * 1.4) / mm(1);
  const creditMm = mapCredit ? gap + wrap(mapCredit, type.caption, mm(c.width)).length * creditLead : 0;
  const figuresMm = withFigures ? c.height * 0.12 + 4 + (type.caption * 0.72) / mm(1) : 0;
  return Math.min(openerBaseline(c, 14 + textMm + creditMm), c.y + c.height - 6 - figuresMm);
}

// ---------------------------------------------------------------------------
// Map-data credits — B2260. A source is named only when a page the book
// actually prints drew from it; see `mapCreditLine`'s own comment. Regional
// elevation credits are resolved from the relief pre-pass's real lat/lng
// bounds (`paid/photobook/lib/photobook/relief.ts`'s `ReliefMask.bounds`), never from this
// module doing any network work of its own.
// ---------------------------------------------------------------------------

export type ElevationRegion =
  | "arctic"
  | "australia"
  | "austria"
  | "canada"
  | "eu"
  | "mexico"
  | "newzealand"
  | "norway"
  | "uk"
  | "us";

/**
 * Coarse bounding boxes for the Tilezen/Joerd regional elevation sources —
 * B2260. Deliberately rectangles, not real borders: good enough to decide
 * whether a printed relief frame touches a region, not to draw one.
 * ponytail: a box overshoots a country's real shape at its coasts and
 * mountain borders; upgrade to real polygons if a book ever prints a credit
 * for a country its map never actually touched.
 */
const ELEVATION_REGION_BOXES: Record<
  ElevationRegion,
  { minLat: number; maxLat: number; minLng: number; maxLng: number }
> = {
  eu: { minLat: 34, maxLat: 72, minLng: -25, maxLng: 45 },
  austria: { minLat: 46.3, maxLat: 49.1, minLng: 9.4, maxLng: 17.2 },
  australia: { minLat: -44, maxLat: -9, minLng: 112, maxLng: 154 },
  canada: { minLat: 41, maxLat: 84, minLng: -141, maxLng: -52 },
  mexico: { minLat: 14, maxLat: 33, minLng: -118, maxLng: -86 },
  newzealand: { minLat: -48, maxLat: -34, minLng: 166, maxLng: 179 },
  norway: { minLat: 57.9, maxLat: 71.5, minLng: 4.5, maxLng: 31.5 },
  uk: { minLat: 49.8, maxLat: 60.9, minLng: -8.7, maxLng: 1.8 },
  us: { minLat: 24.4, maxLat: 49.4, minLng: -125, maxLng: -66.9 },
  arctic: { minLat: 60, maxLat: 90, minLng: -180, maxLng: 180 },
};

/** The short, English label each region's credit prints — proper nouns,
 * not translated, the same convention `colophonMapLabelOsm`'s "ODbL" is. */
const ELEVATION_REGION_LABELS: Record<ElevationRegion, string> = {
  eu: "EU-DEM (Copernicus)",
  austria: "Austria",
  australia: "Australia",
  canada: "Canada",
  mexico: "Mexico",
  newzealand: "New Zealand",
  norway: "Norway",
  uk: "UK",
  us: "US 3DEP",
  arctic: "ArcticDEM",
};

/** The two global sources every relief credit carries, region or not —
 * B2260's "always include the global base". */
const GLOBAL_ELEVATION_LABELS = ["USGS SRTM/GMTED2010", "NOAA ETOPO1"];

function boxesIntersect(
  a: { minLat: number; maxLat: number; minLng: number; maxLng: number },
  b: { minLat: number; maxLat: number; minLng: number; maxLng: number },
): boolean {
  return a.minLat <= b.maxLat && a.maxLat >= b.minLat && a.minLng <= b.maxLng && a.maxLng >= b.minLng;
}

/** Which regional elevation credits a drawn relief frame earns — B2260's own
 * acceptance: "only when a drawn relief frame intersects that region". */
export function elevationRegionsFor(bounds: {
  minLat: number;
  maxLat: number;
  minLng: number;
  maxLng: number;
}): ElevationRegion[] {
  return (Object.keys(ELEVATION_REGION_BOXES) as ElevationRegion[]).filter((id) =>
    boxesIntersect(ELEVATION_REGION_BOXES[id], bounds),
  );
}

function elevationCreditList(regions: readonly ElevationRegion[]): string {
  return [...regions.map((r) => ELEVATION_REGION_LABELS[r]), ...GLOBAL_ELEVATION_LABELS].join(", ");
}

/**
 * The colophon's one map-credit paragraph — B2260. Replaces B2212/B2222/
 * B2217's always-fifteen-lines block, printed whatever the book actually
 * drew: a source is named only when its gate is true, and `elevationRegions`
 * is `null` until the relief pre-pass says what it actually fetched (see
 * `applyElevationCredit` below) — a book planned before that pass runs never
 * claims an elevation credit it has not earned yet. `undefined` back means
 * nothing on this page needs a credit at all.
 */
export function mapCreditLine(
  s: BookStrings,
  gates: {
    osm: boolean;
    places: boolean;
    rivers: boolean;
    elevationRegions: readonly ElevationRegion[] | null;
  },
  url: string | undefined,
): string | undefined {
  const parts: string[] = [];
  if (gates.osm) parts.push(s.colophonMapLabelOsm);
  if (gates.places) parts.push(gates.rivers ? s.colophonMapLabelPlacesRivers : s.colophonMapLabelPlaces);
  if (gates.elevationRegions) {
    parts.push(fill(s.colophonMapLabelElevation, { list: elevationCreditList(gates.elevationRegions) }));
  }
  if (parts.length === 0) return undefined;
  const sources = parts.join(" · ");
  return url ? fill(s.colophonMapCredit, { sources, url }) : `${sources}.`;
}

/**
 * Rewrites a volume's colophon with the elevation credit it actually earned
 * — B2260. Called once, after the relief pre-pass (`build.ts`'s
 * `reliefAssetsFor`, `preview/route.ts`'s `reliefHrefsFor`) knows which route
 * pages really got a relief raster and over which ground; never from inside
 * `planBook` itself, which has no network access and plans before that pass
 * runs. A volume whose colophon carries no `mapCreditGates` (nothing on any
 * page draws basemap data at all) or that got no relief is left untouched.
 */
export function applyElevationCredit(
  volume: BookVolume,
  s: BookStrings,
  url: string | undefined,
  reliefBounds: readonly { minLat: number; maxLat: number; minLng: number; maxLng: number }[],
): void {
  if (reliefBounds.length === 0) return;
  const colophon = volume.pages.find((p) => p.kind === "colophon");
  if (!colophon || colophon.kind !== "colophon" || !colophon.mapCreditGates) return;
  const regions = new Set<ElevationRegion>();
  for (const bounds of reliefBounds) {
    for (const region of elevationRegionsFor(bounds)) regions.add(region);
  }
  colophon.mapCredit = mapCreditLine(s, { ...colophon.mapCreditGates, elevationRegions: [...regions] }, url);
}

export function typeScale(spec: BookSpec) {
  const unit = spec.size.trimHeightMm / 210;
  const round = (n: number) => Math.round(n * 10) / 10;
  return {
    display: round(30 * unit),
    heading: round(17 * unit),
    subheading: round(11 * unit),
    body: round(9.6 * unit),
    caption: round(7.4 * unit),
    folio: round(7.4 * unit),
    leading: 1.5,
  };
}

const GAP_MM = 6;

/**
 * The strip of paper above a row of captioned photographs, in millimetres —
 * B1978. Two lines of caption type at the book's smallest trim, with the
 * leading `drawPhoto` actually draws them at.
 *
 * A constant rather than derived from `typeScale`, because the unit is the
 * whole point: the derivation it replaces multiplied a *point* size by 2.1
 * and subtracted the answer from a rectangle measured in millimetres.
 */
export const CAPTION_BAND_MM = 5;

/**
 * How many lines of caption the band above a row actually holds: one.
 *
 * `CAPTION_BAND_MM` is 5 and the caption face is 7.4 pt — 2.6 mm — at the
 * square trim, so a second line's baseline would fall below the band and be
 * printed across the photograph under it. The planner warns
 * (`caption-truncated`) when a caption needs more than this rather than
 * cutting it in silence, which is what the renderer used to do.
 */
export const CAPTION_MAX_LINES = 1;

/**
 * How money is written on a printed page.
 *
 * One copy, because the costs page and the chart pages must agree — the same
 * reason the geometry has one copy. Grouped with the English separator
 * whatever the book's language, which is what this file did before B565 and
 * is a separate question from translating it.
 */
function moneyIn(currency: string): (n: number) => string {
  return (n) => `${currency} ${Math.round(n).toLocaleString("en-GB")}`.trim();
}

/** Only ever reached if a costs page is drafted for a source with no costs,
 * which the drafting code does not do. Present so the type holds without a
 * non-null assertion. */
const EMPTY_COSTS: BookCosts = {
  baseCurrency: "",
  total: 0,
  preparation: 0,
  onTheRoad: 0,
  perDay: 0,
  byCategory: [],
  byCountry: [],
  byDay: [],
};

// ---------------------------------------------------------------------------
// Placing photographs
// ---------------------------------------------------------------------------

/**
 * One line of it, and an ellipsis when there was more — B1978.
 *
 * Most of the strings this book draws are drawn unwrapped and unmeasured:
 * a location, a travel leg, a chapter's own name and its "9 days · 84
 * photographs" line. The worst real case measured 53% of its column, which
 * is why nobody had noticed — but a long place name, a translated country or
 * a two-ended leg runs off the trim, and a page that runs off the trim is
 * cut by a guillotine rather than by a rule anybody wrote.
 *
 * Clipping rather than wrapping, because each of these sits in a heading
 * block whose height is budgeted elsewhere: a second line would push the
 * day's prose down by an amount nothing measured. Where the text is prose —
 * the introduction, a day's own words — it runs on to another page instead.
 */
export function clipToWidth(
  text: string,
  size: number,
  widthMm: number,
  weight: "regular" | "bold" = "regular",
): string {
  const width = mm(widthMm);
  if (measure(text, size, weight) <= width) return text;
  const ellipsis = "\u2026";
  const room = width - measure(ellipsis, size, weight);
  let cut = text.length;
  while (cut > 0 && measure(text.slice(0, cut), size, weight) > room) cut -= 1;
  return text.slice(0, cut).trimEnd() + ellipsis;
}

/**
 * One day's weather in one line, or `undefined` — B1978.
 *
 * Numbers and units only, deliberately: no word needs translating, so this
 * reads the same in all three of the book's languages and adds nothing to
 * `strings.ts`. Rain is named only when it actually rained — "0 mm" on a
 * clear day is noise, and an absent precipitation figure is not the same
 * claim as a dry one.
 */
export function weatherLine(reading?: {
  tempMin?: number;
  tempMax?: number;
  precipitation?: number;
}): string | undefined {
  if (!reading) return undefined;
  const parts: string[] = [];
  const round = (n: number) => Math.round(n);
  if (reading.tempMin !== undefined && reading.tempMax !== undefined) {
    parts.push(`${round(reading.tempMin)}\u2013${round(reading.tempMax)} \u00b0C`);
  } else if (reading.tempMax !== undefined) {
    parts.push(`${round(reading.tempMax)} \u00b0C`);
  } else if (reading.tempMin !== undefined) {
    parts.push(`${round(reading.tempMin)} \u00b0C`);
  }
  if (reading.precipitation !== undefined && reading.precipitation > 0) {
    parts.push(`${Math.round(reading.precipitation)} mm`);
  }
  return parts.length > 0 ? parts.join("  \u00b7  ") : undefined;
}

function aspect(photo: BookPhoto): number {
  return photo.height > 0 ? photo.width / photo.height : 1;
}

type Orientation = "portrait" | "landscape" | "square";

function orientation(photo: BookPhoto): Orientation {
  const a = aspect(photo);
  if (a > 1.15) return "landscape";
  if (a < 0.87) return "portrait";
  return "square";
}

function isPanorama(photo: BookPhoto): boolean {
  return aspect(photo) >= 1.9;
}

/**
 * Which photograph opens the title page, when nobody named one — B1815.
 *
 * "the first one" was the whole rule before this: whichever photograph the
 * trip's first day happened to record. Better than that without inventing a
 * quality score this file has no data for: the trip's own `cover` photograph
 * if the journal named one (a real editorial choice, unlike "first"), else
 * the first photograph whose shape actually suits the slot it is about to be
 * cropped into.
 *
 * `named` — `BookOptions.titlePhoto` — wins over both when it names a
 * photograph still in the book, the same "ignored, not an error" rule
 * `BookOptions.cover` already follows for a stale choice.
 */
function pickTitlePhoto(
  candidates: readonly BookPhoto[],
  named: string | undefined,
  cover: string | undefined,
  suits: (photo: BookPhoto) => boolean,
  /** Where a name is looked up — B2044: the whole trip, not only the pages,
   * so a photograph the book left out of its day can still be the cover. */
  pool: readonly BookPhoto[] = candidates,
): BookPhoto | undefined {
  const bySrc = (src: string | undefined, from: readonly BookPhoto[]) =>
    src ? from.find((p) => p.webSrc === src) : undefined;
  return bySrc(named, pool) ?? bySrc(cover, candidates) ?? candidates.find(suits) ?? candidates[0];
}

/** `pickTitlePhoto`'s plural, for the `"grid"` style's four panes. Named
 * photographs fill panes in the order they were named; the trip's `cover`
 * takes the next pane if it is not already in the list; anything still open
 * is filled the way it always was, in the trip's own photo order. */
function pickTitlePhotos(
  candidates: readonly BookPhoto[],
  named: readonly string[] | undefined,
  cover: string | undefined,
  count: number,
  pool: readonly BookPhoto[] = candidates,
): BookPhoto[] {
  const chosen: BookPhoto[] = [];
  const add = (photo: BookPhoto | undefined) => {
    if (photo && !chosen.includes(photo)) chosen.push(photo);
  };
  for (const src of named ?? []) add(pool.find((p) => p.webSrc === src));
  add(candidates.find((p) => p.webSrc === cover));
  for (const photo of candidates) {
    if (chosen.length >= count) break;
    add(photo);
  }
  return chosen.slice(0, count);
}

/**
 * Whether this photograph has the pixels to be handed a full page — B502.
 *
 * Checked against the trim width rather than the exact slot (a "feature"
 * page stops at the gutter, a "full-bleed" one runs a few millimetres wider):
 * the precise width a photo will actually print at is still measured later,
 * by `checkResolution` against `spec.dpi`, once a placement exists. This is
 * only the gate for which *family* of slot a photo may be offered at all, so
 * using the widest plausible width — the trim itself — errs toward the grid
 * slot rather than toward a page that turns out soft.
 */
function fillsAFullPage(photo: BookPhoto, spec: BookSpec): boolean {
  return photo.width >= requiredPixels(spec.size.trimWidthMm, HERO_FLOOR_DPI);
}

/**
 * How well a photograph suits a slot that gets a whole page to itself —
 * B1956, the rule layer over B1866's tags.
 *
 * Two big slots in a book are chosen by *position* today and by nothing else:
 * the front cover is the book's first photograph, and a day's full-bleed hero
 * is the day's first. Position is not a judgement — it is the order the
 * camera happened to fire in — so a hotel wifi card, a laundry-shop sign or a
 * hole in the ground takes the loudest page in the book as readily as the
 * view does. Those three are not invented; they are what the owner's own
 * journals printed full-bleed before this function existed.
 *
 * **Subject, and nothing else.** The weights below are ordinal, not a model:
 * they only have to order the photographs of one day against each other, and
 * an equal score is left to `bestForABigSlot` to settle the old way. The
 * three `ImageFacts` measurements this ticket expected to use were each tried
 * and each dropped, which is worth writing down so they are not tried again:
 *
 *  - **sharpness** does not mean "crisp". It is edge energy, and a camera
 *    shake at night is all edges: measured on one real day, a smeared
 *    long-exposure of a street scored 2.06 while a clean frame of the same
 *    city scored 0.62. Weighting it put the blur on a full page.
 *  - **brightness** does not mean "good". A night photograph is dark on
 *    purpose, and half the trips here have their best picture after sunset.
 *    `night` carries its own small weight below instead.
 *  - **entropy** is histogram spread, not detail — a hazy soft sunrise scores
 *    7.30 of a possible 7.92 across these journals. "Low entropy is calm", the
 *    shape the ticket proposed for a cover, is not a statement about the
 *    picture at all.
 *
 * `undefined` for a photograph with no usable tags, which is what makes every
 * caller fall back to the pick it made before this function existed.
 */
const BIG_SLOT_SUBJECT: Readonly<Record<string, number>> = {
  landscape: 3,
  seascape: 3,
  cityscape: 2,
  architecture: 1,
  animal: 1,
  // `night` is deliberately absent, and so is every other tag not listed
  // here: it says when the shutter opened, not what the picture is of, and it
  // always rides along with a subject tag that does. Given a weight it broke
  // a real page — a camera shake over a night street outscored a clean frame
  // of the same city, because both were `cityscape` and only the blur was
  // also `night`.
  crowd: -1,
  interior: -2,
  food: -2,
  drink: -2,
  detail: -2,
  artwork: -2,
  document: -6,
  screenshot: -6,
};

export function bigSlotScore(photo: BookPhoto): number | undefined {
  if (!photo.tags?.length) return undefined;
  let score = 0;
  for (const tag of photo.tags) score += BIG_SLOT_SUBJECT[tag] ?? 0;
  // The model's own "would print it", centred so 3 changes nothing — the
  // 2026-09-22 review. A block without it scores exactly as before.
  if (photo.printworthiness !== undefined) score += photo.printworthiness - 3;
  return score;
}

/**
 * The best of these for a whole-page slot, or `undefined` when not one of
 * them carries a block to judge by.
 *
 * Strictly greater, so an equal score keeps the earlier photograph: with no
 * evidence to separate two pictures the planner's old answer — the first one
 * — is still the answer, and the order a day was written in survives.
 */
function bestForABigSlot(photos: readonly BookPhoto[]): BookPhoto | undefined {
  let best: BookPhoto | undefined;
  let bestScore = -Infinity;
  for (const photo of photos) {
    const score = bigSlotScore(photo);
    if (score === undefined || score <= bestScore) continue;
    best = photo;
    bestScore = score;
  }
  return best;
}

/**
 * The back cover's single photograph, for `backStyle: "photo"` — B2216.
 *
 * The best-scoring of what this volume actually prints (`bestForABigSlot`,
 * the same judgement a day's hero photograph gets), excluding the front
 * cover's own photograph so the two panels of a closed book read as two
 * different pictures rather than the same one twice. `named`
 * (`BookOptions.backPhoto`) wins when it still names a photograph this volume
 * prints — the same "ignored, not an error" rule every other named
 * photograph in this file follows for a choice the arrangement has outlived.
 */
function pickBackPhoto(
  candidates: readonly BookPhoto[],
  named: string | undefined,
  frontPhoto: BookPhoto | undefined,
): BookPhoto | undefined {
  const byName = named ? candidates.find((p) => p.webSrc === named) : undefined;
  if (byName) return byName;
  const rest = candidates.filter((p) => p !== frontPhoto);
  return bestForABigSlot(rest) ?? rest[0] ?? candidates[0];
}

/**
 * The mosaic back cover's photographs, one per day where this volume printed
 * one, in day order — B2216. A volume with fewer than {@link
 * MOSAIC_PHOTO_COUNT} days fills the remaining tiles from the days that
 * already gave one, still in day order, rather than leaving tiles blank; a
 * volume with fewer than {@link MOSAIC_PHOTO_COUNT} photographs altogether
 * simply returns fewer than nine — the composer is what refuses the *style*
 * under nine, not this.
 */
function pickMosaicPhotos(days: readonly { date: string; photos: readonly BookPhoto[] }[]): BookPhoto[] {
  const chosen: BookPhoto[] = [];
  for (const day of days) {
    if (chosen.length >= MOSAIC_PHOTO_COUNT) break;
    const best = bestForABigSlot(day.photos) ?? day.photos[0];
    if (best && !chosen.includes(best)) chosen.push(best);
  }
  for (const day of days) {
    if (chosen.length >= MOSAIC_PHOTO_COUNT) break;
    for (const photo of day.photos) {
      if (chosen.length >= MOSAIC_PHOTO_COUNT) break;
      if (!chosen.includes(photo)) chosen.push(photo);
    }
  }
  return chosen;
}

/** The centre — every photograph's crop before B513, and still the default
 * for one nobody has tapped. */
const CENTRE: Focal = { x: 0.5, y: 0.5 };

/**
 * The one place a drawn rectangle's width and height are computed. Both come
 * from a single `scale` factor applied to the source's own dimensions, which
 * is what makes an anisotropic (non-uniform) scale structurally impossible
 * here — B641. `cover` and `contain` are this same arithmetic with a
 * different `Math.max`/`Math.min`, and the front cover in `render.ts` reuses
 * this too rather than repeating the formula a third time.
 */
function scaledRect(
  source: { width: number; height: number },
  slot: RectMm,
  fit: "cover" | "contain",
  focal: Focal = CENTRE,
): RectMm {
  const scale =
    fit === "cover"
      ? Math.max(slot.width / source.width, slot.height / source.height)
      : Math.min(slot.width / source.width, slot.height / source.height);
  const width = source.width * scale;
  const height = source.height * scale;
  if (fit === "contain") {
    return { x: slot.x + (slot.width - width) / 2, y: slot.y + (slot.height - height) / 2, width, height };
  }
  return {
    x: slot.x + (slot.width - width) * focal.x,
    y: slot.y + (slot.height - height) * (1 - focal.y),
    width,
    height,
  };
}

/**
 * Fills the slot, cropping the overflow. Used wherever a grid has to line up.
 *
 * `photo.focal` says which part survives the crop: `x` is a fraction across
 * the photograph and `y` a fraction down it, ordinary image-space, top-left
 * origin. This file's rectangles are **y-upwards** (see `mapProjector`'s own
 * note), so the two axes are not symmetric here — `x` scales the offset
 * directly, `y` scales the offset from the far side, `(1 - focal.y)`, so that
 * `y: 0` still means "keep the top" rather than "keep the bottom".
 *
 * At `CENTRE` this is exactly the old centring formula, and whenever a
 * dimension is not actually cropped (`slot.width - width` or
 * `slot.height - height` is 0) the corresponding half of `focal` has no
 * effect at all — a focal point on an uncropped photograph changes nothing.
 *
 * Exported so `renderCover` in `render.ts` can place the front cover through
 * the same arithmetic rather than a second copy of it.
 */
export function cover(photo: { width: number; height: number }, slot: RectMm, focal: Focal = CENTRE): RectMm {
  return scaledRect(photo, slot, "cover", focal);
}

/** Fits inside the slot without cropping. Used where the photograph, not the
 * grid, is the thing being respected. */
function contain(photo: BookPhoto, slot: RectMm): RectMm {
  return scaledRect(photo, slot, "contain");
}

/**
 * Fits inside the slot, and never larger than what the photograph's own
 * pixels support at `dpi` — B641. A grid cell asks for `cover`, which fills
 * every corner by cropping; a photograph without the resolution for that
 * would print visibly soft, so below the floor this shows the whole picture
 * instead, sized to what it can actually hold, with a margin rather than
 * blown-up pixels.
 */
function containWithinResolution(photo: BookPhoto, slot: RectMm, dpi: number): RectMm {
  const fitted = contain(photo, slot);
  const capMm = (photo.width / dpi) * 25.4;
  if (fitted.width <= capMm) return fitted;
  const scale = capMm / fitted.width;
  const width = fitted.width * scale;
  const height = fitted.height * scale;
  return {
    x: slot.x + (slot.width - width) / 2,
    y: slot.y + (slot.height - height) / 2,
    width,
    height,
  };
}

/**
 * `cover`, or a smaller `contain` when the photograph does not have the
 * pixels to fill the slot without going soft — B641. `clip` is the slot
 * itself for an ordinary cover-crop; when capped for resolution there is
 * nothing to crop, so `clip` is the same (smaller) rectangle as `draw`.
 */
function coverOrShrink(
  photo: BookPhoto,
  slot: RectMm,
  focal: Focal,
  dpi: number,
): { draw: RectMm; clip: RectMm } {
  const covered = cover(photo, slot, focal);
  const capMm = (photo.width / dpi) * 25.4;
  if (covered.width <= capMm) return { draw: covered, clip: slot };
  const shrunk = containWithinResolution(photo, slot, dpi);
  return { draw: shrunk, clip: shrunk };
}

function placement(
  photo: BookPhoto,
  slot: RectMm,
  mode: "cover" | "contain",
  caption?: string,
  captionHeight = 0,
): PhotoPlacement {
  const inner: RectMm =
    captionHeight > 0
      ? { ...slot, y: slot.y + captionHeight, height: slot.height - captionHeight }
      : slot;
  let draw: RectMm;
  let clip: RectMm;
  if (mode === "cover") {
    ({ draw, clip } = coverOrShrink(photo, inner, photo.focal ?? CENTRE, HERO_FLOOR_DPI));
  } else {
    draw = contain(photo, inner);
    clip = draw;
  }
  return {
    photo,
    clip,
    draw,
    caption,
    captionBox:
      captionHeight > 0
        ? { x: clip.x, y: slot.y, width: clip.width, height: captionHeight }
        : undefined,
    dpi: effectiveDpi(photo.width, draw.width),
  };
}

/**
 * Moves a photograph that fell back to `containWithinResolution` up out of
 * the running-foot band, without touching its size — B1407.
 *
 * The day page's own slot bleeds off the bottom edge on purpose (`:1531`
 * below), so a full-resolution photograph can run edge to edge under the
 * folio. Centring a *smaller* rectangle inside that same oversized box — the
 * shared centring formula every `contain` fit uses — is what put a shrunk
 * photograph in the same place: low enough that its own lower edge could
 * land on or past the folio. Only the day page's photo slot is bleed-
 * extended like this; every other layout's slot already ends at the safe
 * margin, which is why this is a call-site fix rather than a change to
 * `containWithinResolution` or `coverOrShrink` themselves.
 *
 * A photograph that filled the slot (`clip.height === slot.height`, the
 * `coverOrShrink` "covered" branch) is untouched — B641's edge-to-edge cover
 * is exactly what this slot exists for.
 */
function keepClearOfTheFoot(placed: PhotoPlacement, slot: RectMm, safeMm: number): PhotoPlacement {
  if (placed.clip.height >= slot.height) return placed;
  const boxTop = slot.y + slot.height; // unchanged: where the day's text ends
  const y = safeMm + (boxTop - safeMm - placed.draw.height) / 2;
  const draw = { ...placed.draw, y };
  return { ...placed, draw, clip: draw };
}

/**
 * Slots for a layout, in trim-relative millimetres.
 *
 * Everything except `full-bleed` and `panorama` stays inside the content box,
 * which already has the gutter on the correct side for this page.
 */
export function slotsFor(layout: PhotoLayout, spec: BookSpec, side: PageSide): RectMm[] {
  const c = contentBoxMm(spec, side);
  const b = bleedBoxMm(spec);
  switch (layout) {
    case "full-bleed":
      return [b];
    case "panorama":
      return [{ x: b.x, y: c.y + c.height / 4, width: b.width, height: c.height / 2 }];
    case "single":
      return [c];
    /**
     * One photograph, printed as though somebody chose to print it.
     *
     * `single` contains the image in the whole content box, which is square,
     * so a portrait photograph lands as a tall sliver with a hand's width of
     * paper either side of it and the caption stranded underneath. That is
     * not the deliberate white space a photobook wants — it is a picture
     * nobody placed.
     *
     * This bleeds to three edges and stops at the gutter, so the photograph
     * runs off the outer edge of the paper and the only margin left is the
     * one the binding needs. The page reads as composed from the fold
     * outwards, and every orientation fills it.
     */
    case "feature": {
      // The gutter, whichever side the spine is on — B1978. This used to give
      // a verso page `safeMm` instead, so a left-hand feature ran to 10 mm of
      // the fold where a right-hand one stopped at 16, and the picture
      // disappeared into the binding on every other page.
      const gutterSide = spec.gutterMm;
      const x = side === "right" ? gutterSide : -spec.bleedMm;
      return [
        {
          x,
          y: -spec.bleedMm,
          width: spec.size.trimWidthMm - gutterSide + spec.bleedMm,
          height: spec.size.trimHeightMm + spec.bleedMm * 2,
        },
      ];
    }
    case "pair-portrait": {
      const w = (c.width - GAP_MM) / 2;
      return [
        { x: c.x, y: c.y, width: w, height: c.height },
        { x: c.x + w + GAP_MM, y: c.y, width: w, height: c.height },
      ];
    }
    /**
     * Three portraits, side by side at their own aspect — B641. A phone
     * photograph is portrait far more often than a book planned around
     * landscape frames expects, and three sharing a page beats one stranded
     * on a spread with the other two each carrying a page of their own.
     */
    case "trio-portrait": {
      const w = (c.width - GAP_MM * 2) / 3;
      return [
        { x: c.x, y: c.y, width: w, height: c.height },
        { x: c.x + w + GAP_MM, y: c.y, width: w, height: c.height },
        { x: c.x + (w + GAP_MM) * 2, y: c.y, width: w, height: c.height },
      ];
    }
    case "pair-stacked": {
      const h = (c.height - GAP_MM) / 2;
      return [
        { x: c.x, y: c.y + h + GAP_MM, width: c.width, height: h },
        { x: c.x, y: c.y, width: c.width, height: h },
      ];
    }
    case "quad": {
      const w = (c.width - GAP_MM) / 2;
      const h = (c.height - GAP_MM) / 2;
      return [
        { x: c.x, y: c.y + h + GAP_MM, width: w, height: h },
        { x: c.x + w + GAP_MM, y: c.y + h + GAP_MM, width: w, height: h },
        { x: c.x, y: c.y, width: w, height: h },
        { x: c.x + w + GAP_MM, y: c.y, width: w, height: h },
      ];
    }
  }
}

function placeAll(
  layout: PhotoLayout,
  photos: BookPhoto[],
  spec: BookSpec,
  side: PageSide,
): PhotoPlacement[] {
  const slots = slotsFor(layout, spec, side);
  // A layout that runs off the paper has nowhere to put a caption: the words
  // would be printed over the photograph or trimmed off. Those pages are
  // captioned from the day's own index page instead.
  const bleeds = layout === "full-bleed" || layout === "panorama" || layout === "feature";
  /**
   * Whether *this row* loses a caption band, and therefore all of it does.
   *
   * Two faults at once until B1978. The band was `type.caption * 2.1` — a
   * number in **points**, subtracted from a rectangle in **millimetres**, so
   * a 7.4 pt caption reserved 15.5 mm instead of 5.5. And it was charged to
   * the captioned cell alone, so a trio with one caption printed one frame
   * 165 mm tall beside two at 180 and the row read as a mistake. A caption
   * belongs to a row of pictures, not to a picture.
   */
  const rows = new Map<number, boolean>();
  photos.forEach((photo, i) => {
    const slot = slots[Math.min(i, slots.length - 1)];
    rows.set(slot.y, (rows.get(slot.y) ?? false) || Boolean(photo.caption));
  });
  return photos.map((photo, i) => {
    const slot = slots[Math.min(i, slots.length - 1)];
    const captionHeight = !bleeds && rows.get(slot.y) ? CAPTION_BAND_MM : 0;
    return placement(
      photo,
      slot,
      layout === "single" ? "contain" : "cover",
      photo.caption,
      captionHeight,
    );
  });
}

/**
 * The owner's arrangement for one day, or the planner's if they made none.
 *
 * `groupPhotos` chooses by shape — is this a portrait, is that a panorama —
 * which is the right default and is what `auto` keeps. The named layouts are a
 * person overruling it for one particular day, so they force the grouping and
 * let `placeAll` crop to fit rather than asking again what shape anything is.
 *
 * `grid` still asks, because four photographs to a page only works when the
 * shapes allow it: forcing a panorama into a quarter-page crops it to a strip
 * of nothing. Where they do not, it falls back to pairs, which is the nearest
 * honest answer to "small, several to a page".
 */
function groupsFor(
  layout: DayLayout,
  photos: BookPhoto[],
  spec: BookSpec,
): { layout: PhotoLayout; photos: BookPhoto[] }[] {
  if (layout === "auto" || layout === "hero" || photos.length === 0) return groupPhotos(photos, spec);
  if (layout === "text") return [];
  // Through `layoutFor`, which is the one answer to "what layout does a lone
  // photograph get" — B1978. This said `feature` outright, so a panorama was
  // cropped to a page and a photograph without the pixels for a full page was
  // given one anyway, both of which `layoutFor` and `groupPhotos` had already
  // decided against. Two functions answering one question is how they drift.
  if (layout === "single") return photos.map((photo) => ({ layout: layoutFor([photo], spec), photos: [photo] }));

  const size = layout === "grid" ? 4 : 2;
  const groups: { layout: PhotoLayout; photos: BookPhoto[] }[] = [];
  for (let i = 0; i < photos.length; i += size) {
    const slice = photos.slice(i, i + size);
    if (slice.length === 1) {
      groups.push({ layout: layoutFor(slice, spec), photos: slice });
      continue;
    }
    const squarish = slice.every((p) => !isPanorama(p));
    if (size === 4 && slice.length === 4 && squarish) {
      groups.push({ layout: "quad", photos: slice });
      continue;
    }
    // Two at a time: side by side if both stand up, one above the other
    // otherwise, which is the arrangement that crops least.
    const portraits = slice.slice(0, 2).every((p) => orientation(p) === "portrait");
    groups.push({ layout: portraits ? "pair-portrait" : "pair-stacked", photos: slice.slice(0, 2) });
    if (slice.length > 2) {
      const tail = slice.slice(2);
      const tailPortraits = tail.every((p) => orientation(p) === "portrait");
      groups.push({
        layout: tail.length === 1 ? layoutFor(tail, spec) : tailPortraits ? "pair-portrait" : "pair-stacked",
        photos: tail,
      });
    }
  }
  return groups;
}

/**
 * How photographs are grouped onto pages. See the module note for why.
 *
 * `spec` is only consulted for the lone-photograph case below — B502. Every
 * other slot here (`pair-portrait`, `pair-stacked`, `quad`, `panorama`) is
 * already a grid or a shared page, never the whole trim, so a photograph
 * that made it in has already asked far less of its own pixels than a full
 * page would.
 */
/**
 * Whether a cover crop into a slot of this aspect can hold the photograph's
 * subject box — the 2026-09-22 review. A trio column is about 1:3.7 and a
 * phone portrait 3:4, so the column keeps roughly a quarter of the width;
 * two heads across the frame cannot both be in that quarter whatever the
 * anchor. No box means nothing to fail, which is today's answer.
 */
export function subjectFitsSlot(photo: BookPhoto, slotAspect: number): boolean {
  if (!photo.subject) return true;
  const photoAspect = photo.width / photo.height;
  // The fraction of the photograph's width (or height) a cover crop keeps.
  const keptWidth = Math.min(1, slotAspect / photoAspect);
  const keptHeight = Math.min(1, photoAspect / slotAspect);
  return photo.subject.width <= keptWidth && photo.subject.height <= keptHeight;
}

export function groupPhotos(
  photos: BookPhoto[],
  spec: BookSpec,
): { layout: PhotoLayout; photos: BookPhoto[] }[] {
  const trio = slotsFor("trio-portrait", spec, "right")[0];
  const trioAspect = trio.width / trio.height;
  const groups: { layout: PhotoLayout; photos: BookPhoto[] }[] = [];
  let i = 0;
  while (i < photos.length) {
    const [a, b, c, d] = [photos[i], photos[i + 1], photos[i + 2], photos[i + 3]];
    if (isPanorama(a)) {
      groups.push({ layout: "panorama", photos: [a] });
      i += 1;
    } else if (
      b &&
      c &&
      [a, b, c].every((p) => orientation(p) === "portrait" && subjectFitsSlot(p, trioAspect))
    ) {
      // Three in a row beats a pair plus a straggler — B641. A day of phone
      // photographs is often portrait for pages at a time, and two of them
      // sharing a page while the third gets stranded alone is exactly the
      // "stranded on a spread" the ticket names. A subject too wide for the
      // column — two heads across the frame — is excluded here rather than
      // cropped once placed: B2032.
      groups.push({ layout: "trio-portrait", photos: [a, b, c] });
      i += 3;
    } else if (b && orientation(a) === "portrait" && orientation(b) === "portrait") {
      groups.push({ layout: "pair-portrait", photos: [a, b] });
      i += 2;
    } else if (
      b &&
      c &&
      d &&
      [a, b, c, d].every((p) => orientation(p) !== "portrait" && !isPanorama(p))
    ) {
      groups.push({ layout: "quad", photos: [a, b, c, d] });
      i += 4;
    } else if (b && !isPanorama(b) && orientation(a) !== "portrait" && orientation(b) !== "portrait") {
      // Two landscapes (or squares) share a page, stacked.
      //
      // This once took *any* surviving two, portraits included — and a
      // portrait in a half-height landscape cell is cropped to a letterbox
      // through the middle of it, which on a journal that is 84% portrait
      // meant faces cut off on page after page (B1978). A portrait with no
      // portrait to pair with now takes the page below instead: cropped less
      // matters more than paired more.
      groups.push({ layout: "pair-stacked", photos: [a, b] });
      i += 2;
    } else {
      // A lone photograph with nothing to pair with. It would otherwise run
      // full-bleed to the outer edge (`feature`) — asked to do that only when
      // it has the pixels for it (B502); below the floor it fits inside the
      // content box instead (`single`), which is a smaller printed width and
      // therefore a lower bar.
      groups.push({ layout: fillsAFullPage(a, spec) ? "feature" : "single", photos: [a] });
      i += 1;
    }
  }
  return groups;
}

// ---------------------------------------------------------------------------
// Pacing — how many of a day's photographs the book has room for (B1978)
// ---------------------------------------------------------------------------

/**
 * A day's share of the book, and which of its photographs take it.
 *
 * The defect this exists for is measurable and was visible from across the
 * room: on the owner's own `ungarn-2026`, one Saturday carried forty
 * photographs while the Tuesday before it carried one, and that Saturday took
 * seventeen of the book's fifty pages. Fifteen of the journal's thirty trips
 * gave a single day more than a fifth of the whole book. Nothing paced
 * anything — every published photograph of every day was printed, in upload
 * order.
 *
 * Two passes, and both of them are arithmetic rather than judgement:
 *
 * 1. **How many** each day gets. Proportional to what the day actually has
 *    (`N · s_d / S`), floored at two so no day is reduced to a token, capped
 *    at twice the fair share so no day can take the book over, and settled by
 *    largest remainder so the parts add up to the whole.
 * 2. **Which ones**. Greedy by a score that prefers a captioned photograph,
 *    then a subject that suits a page (`bigSlotScore`, already written and
 *    already tuned for the cover), then one whose subject has not been seen
 *    yet today — and penalises the third, fourth and fifth frame of the same
 *    subject, which is what stops nine plates of one dinner. Then **the day's
 *    own media order is restored**: what to leave out is a question the
 *    planner may answer, what order the rest go in is the person's narrative
 *    and is not.
 *
 * A day the owner has pinned photographs on (`days[date].keep`) is still paced:
 * the pins are chosen first and come out of that day's own quota — B1982.
 *
 * A day the owner has arranged by hand (`days[date].photos`) is not touched
 * at all — theirs is the decision this is standing in for — and neither is a
 * book whose `photoBudget` is `"comprehensive"`, which is what every
 * arrangement saved before this existed reads back as.
 */
const CAPTION_WEIGHT = 3;
const FRESH_SUBJECT_WEIGHT = 1;
const REPEAT_SUBJECT_PENALTY = 1.5;
/** How many frames of one subject a day may have before the penalty starts. */
const REPEATS_BEFORE_PENALTY = 2;
/** No day is trimmed below this, however long the book wants to be — a day
 * reduced to one photograph reads as a day nobody had time for. */
const MIN_PER_DAY = 2;

/**
 * The tag a photograph is mostly *of*, for the repetition penalty.
 *
 * The describer's own first tag, which is the order it wrote them in. Not a
 * weighted pick: `BIG_SLOT_SUBJECT` orders photographs for a *page*, which is
 * a different question from what a picture is of, and borrowing it here would
 * make "nine plates of dinner" and "nine landscapes" score differently for no
 * reason anybody could state.
 */
function dominantTag(photo: BookPhoto): string | undefined {
  return photo.tags?.[0];
}

function tagSetKey(photo: BookPhoto): string {
  return [...(photo.tags ?? [])].sort().join("+");
}

/**
 * Which `count` of these photographs the day prints, in the day's own order.
 *
 * `pins` is the owner's pinned photographs (`DayPlan.keep`, B1982): those are chosen before
 * the greedy pass and count against `count` like any other photograph, so a
 * pinned frame costs the day one of its own places rather than suspending the
 * day's pacing. A day with more pins than quota prints all of them — the pin
 * is the whole point — and nothing else.
 */
function pickForDay(
  photos: readonly BookPhoto[],
  count: number,
  pins: ReadonlySet<string> = new Set(),
): BookPhoto[] {
  if (count >= photos.length) return [...photos];
  const pinned = photos.filter((p) => p.webSrc && pins.has(p.webSrc));
  const chosen: BookPhoto[] = [...pinned];
  const seenSets = new Set<string>(pinned.map(tagSetKey));
  const seenTags = new Map<string, number>();
  for (const p of pinned) {
    const tag = dominantTag(p);
    if (tag) seenTags.set(tag, (seenTags.get(tag) ?? 0) + 1);
  }
  const remaining = photos.filter((p) => !chosen.includes(p));
  while (chosen.length < count && remaining.length > 0) {
    let bestIndex = 0;
    let bestScore = -Infinity;
    remaining.forEach((photo, i) => {
      const tag = dominantTag(photo);
      const repeats = tag ? (seenTags.get(tag) ?? 0) : 0;
      const score =
        (photo.caption ? CAPTION_WEIGHT : 0) +
        (bigSlotScore(photo) ?? 0) +
        (seenSets.has(tagSetKey(photo)) ? 0 : FRESH_SUBJECT_WEIGHT) -
        (repeats >= REPEATS_BEFORE_PENALTY ? REPEAT_SUBJECT_PENALTY : 0);
      // Strictly greater, so an equal score keeps the earlier photograph —
      // the same tie-break `bestForABigSlot` makes, for the same reason.
      if (score > bestScore) {
        bestScore = score;
        bestIndex = i;
      }
    });
    const [photo] = remaining.splice(bestIndex, 1);
    chosen.push(photo);
    seenSets.add(tagSetKey(photo));
    const tag = dominantTag(photo);
    if (tag) seenTags.set(tag, (seenTags.get(tag) ?? 0) + 1);
  }
  const keep = new Set(chosen);
  return photos.filter((p) => keep.has(p));
}

/**
 * Every day's quota, by largest remainder, so the parts sum to the target.
 *
 * `sizes` is what each day has after the junk rules; the answer is what each
 * day prints. Exported for `paid/test/photobook-pacing.test.ts`, which is where the
 * arithmetic is actually pinned.
 */
export function photoQuotas(sizes: readonly number[], target: number): number[] {
  const total = sizes.reduce((n, s) => n + s, 0);
  if (total <= target || total === 0) return [...sizes];
  const fairShare = target / sizes.length;
  const ceiling = sizes.map((s) => Math.min(s, Math.max(Math.min(MIN_PER_DAY, s), Math.floor(2 * fairShare))));
  const floorOf = sizes.map((s) => Math.min(MIN_PER_DAY, s));
  const exact = sizes.map((s) => (target * s) / total);
  const quota = exact.map((x, i) => Math.min(ceiling[i], Math.max(floorOf[i], Math.floor(x))));
  let spare = target - quota.reduce((n, q) => n + q, 0);
  // Largest remainder: whoever lost the most to the floor gets the next seat,
  // and a day already at its ceiling is skipped rather than pushed past it.
  const order = exact
    .map((x, i) => ({ i, fraction: x - Math.floor(x) }))
    .sort((a, b) => b.fraction - a.fraction || a.i - b.i);
  let guard = 0;
  while (spare > 0 && guard++ < sizes.length * 2) {
    let gave = false;
    for (const { i } of order) {
      if (spare <= 0) break;
      if (quota[i] >= ceiling[i]) continue;
      quota[i] += 1;
      spare -= 1;
      gave = true;
    }
    if (!gave) break;
  }
  return quota;
}

/**
 * The days as the book will print them, plus a warning for every photograph
 * the pacing left out.
 *
 * Returns the days untouched — the same array objects — whenever there is
 * nothing to do, so a comprehensive book plans byte-identically to one
 * planned before this existed.
 */
function paceDays(
  days: BookDay[],
  options: BookOptions,
  warnings: BookWarning[],
): BookDay[] {
  const budget = options.photoBudget ?? "comprehensive";
  if (budget === "comprehensive") return days;
  const target = PHOTO_BUDGET_TARGETS[budget];

  // A day the owner arranged by hand keeps exactly what they put on it, and
  // its photographs come off the book's budget before anything is shared out:
  // their choice is a fact the arithmetic works around, not a bid.
  const arranged = (day: BookDay) => Boolean(options.days[day.date]?.photos);
  const free = days.filter((d) => !arranged(d));
  const spent = days.filter(arranged).reduce((n, d) => n + (options.days[d.date]?.photos?.length ?? 0), 0);
  const room = Math.max(0, target - spent);
  if (free.length === 0) return days;

  const quotas = photoQuotas(free.map((d) => d.photos.length), room);
  const printed = new Map<string, BookPhoto[]>();
  free.forEach((day, i) =>
    printed.set(day.date, pickForDay(day.photos, quotas[i], new Set(options.days[day.date]?.keep ?? []))),
  );

  return days.map((day) => {
    const keep = printed.get(day.date);
    if (!keep || keep.length === day.photos.length) return day;
    const kept = new Set(keep);
    for (const photo of day.photos) {
      if (kept.has(photo)) continue;
      warnings.push({
        code: "left-out-room",
        photos: photo.webSrc ? [photo.webSrc] : [],
        date: day.date,
        detail:
          `${photo.webSrc ?? labelOf(photo)} is not printed: ${day.date} has ` +
          `${day.photos.length} photographs and this book gives it ${keep.length}.`,
      });
    }
    return { ...day, photos: keep };
  });
}

// ---------------------------------------------------------------------------
// Chapters
// ---------------------------------------------------------------------------

type Chapter = {
  country: string;
  countryCode?: string;
  days: BookDay[];
};

/**
 * What each way of travelling is called in print.
 *
 * The site draws these as icons (`components/TravelScene.tsx`); a book has no
 * hover and no tooltip, so it says the word. Past tense, because the book is
 * written after the fact — "Flew", not "Flight".
 *
 * An unknown mode falls back to the raw value rather than being dropped: a
 * journal that invents `transportMode: "ferry"` should print "Ferry" and not
 * silently lose the leg.
 */
/** The verb for a day's own line — "Drove", "Gefahren". */
function modeVerb(mode: string, s: BookStrings): string {
  return s.modeVerb[mode] ?? mode.charAt(0).toUpperCase() + mode.slice(1);
}

/** The counted noun for the summary — "17 days driving", "1 flight". A book
 * that says "1 flights" is a book that was generated rather than written, so
 * every language spells both out rather than deriving one from the other. */
function modeCount(mode: string, days: number, s: BookStrings): string {
  const table = days === 1 ? s.modeOne : s.modeMany;
  if (table[mode]) return table[mode];
  return fill(days === 1 ? s.modeOtherOne : s.modeOtherMany, { mode });
}

/** Consecutive days in the same country. A country revisited later in the trip
 * becomes a second chapter, which is what actually happened.
 *
 * **The name is printed from `countryCode`, in the book's language** — B1907.
 * A journal's days are written by whatever exported them: one owner's German
 * journal carried "Hungary" on eight days, "Schweiz" on three and
 * "Deutschland" on one, because the country came out in the language of the
 * Mac that exported the photographs (B1540). The code is the fact those all
 * agree on, so the book translates that and the whole journal reads as one
 * book at once. A day with a name and no code keeps the name as the owner
 * wrote it: a country nobody can name in code is still a country they named.
 *
 * **A trip's first or last chapter never names no country** — also B1907. The
 * day driven to a trip and the day driven home name none, and each was
 * becoming its own chapter, so a nine-day Hungarian book opened and closed on
 * "Anderswo". They fold into the neighbouring chapter rather than printing a
 * divider of their own: the days themselves still print (a chapter is what
 * carries its days into the book), and the journey there belongs to the
 * country it was going to.
 *
 * Only at the ends, and only with a neighbour to fold into. A country-less run
 * *between* two named countries stays its own chapter — B1814 — because that
 * nothing may be a real elsewhere; and a trip that names no country anywhere
 * keeps its single chapter, since there is nowhere else for its days to go. */
/**
 * A day with no country of its own inherits the one before it — B1978.
 *
 * `asia-2018` crosses four countries and printed **ten** dividers, because
 * the days in between — a night train, a border, a day nobody wrote a country
 * on — each broke the run and started a chapter of their own. A day between
 * two Thai days is in Thailand; that is not a guess about where somebody was,
 * it is what "the run has not ended" means. The first days of a trip, before
 * any country is named at all, take the first one that is.
 */
function labelDays(days: BookDay[], elsewhere: string, locale: BookLocale): string[] {
  const own = days.map((d) => countryName(d.countryCode, locale) || d.country || "");
  const labels = [...own];
  for (let i = 1; i < labels.length; i++) if (!labels[i]) labels[i] = labels[i - 1];
  for (let i = labels.length - 2; i >= 0; i--) if (!labels[i]) labels[i] = labels[i + 1];
  return labels.map((l) => l || elsewhere);
}

/**
 * How few days a run needs before it is worth a divider of its own.
 *
 * One. A single day in a country is a stop, not a chapter — the day driven
 * across Austria to get to Hungary was opening a book with "Chapter 1 of 3:
 * Austria" over one page of motorway. It folds into whichever neighbour it
 * has.
 */
const MIN_CHAPTER_DAYS = 2;

export function chaptersOf(days: BookDay[], elsewhere = "Elsewhere", locale: BookLocale = "en"): Chapter[] {
  const labels = labelDays(days, elsewhere, locale);
  const chapters: Chapter[] = [];
  days.forEach((day, i) => {
    const last = chapters[chapters.length - 1];
    if (last && last.country === labels[i]) {
      last.days.push(day);
      return;
    }
    chapters.push({ country: labels[i], countryCode: day.countryCode, days: [day] });
  });

  // A run too short to be a chapter joins a neighbour — the previous one when
  // there is one, so the days stay in order, and the following one for a trip
  // that opens with a single day somewhere. Repeated until nothing is short,
  // because folding two one-day runs together can leave a third still short.
  let merged = true;
  let guard = 0;
  while (merged && chapters.length > 1 && guard++ < days.length + 2) {
    merged = false;
    for (let i = 0; i < chapters.length; i++) {
      if (chapters[i].days.length >= MIN_CHAPTER_DAYS) continue;
      const into = i > 0 ? i - 1 : 1;
      if (into > i) chapters[into].days.unshift(...chapters[i].days);
      else chapters[into].days.push(...chapters[i].days);
      chapters.splice(i, 1);
      merged = true;
      break;
    }
  }
  return chapters;
}

// ---------------------------------------------------------------------------
// Drafts — pages before they know their number, and therefore their gutter
// ---------------------------------------------------------------------------

type Draft =
  /** `intro` means the trip's introduction is printed on this page rather
   * than on one of its own — B2028. The lines themselves are measured again
   * in `materialise`, the same way `introFit` is called twice rather than
   * carried on a draft. */
  | {
      kind: "title";
      align: "recto";
      style: TitleStyle;
      intro?: true;
      /** See `BookPage`'s title variant — B2049. */
      mapStyle: MapStyle;
      mapPlaces: boolean;
      mapTerrain: boolean;
    }
  /** `skipLines` is how many of the introduction's wrapped lines already ran
   * on an earlier page — B1978, the same shape the day page's own run-on
   * uses. Absent means the first page. */
  | { kind: "intro"; skipLines?: number }
  | {
      kind: "route";
      half: "left" | "right" | "full";
      align?: "verso";
      mapStyle: MapStyle;
      mapPlaces: boolean;
      mapTerrain: boolean;
    }
  | { kind: "chapter"; chapter: Chapter; index: number; of: number; align: "recto"; style: ChapterStyle }
  | {
      kind: "day";
      day: BookDay;
      captions: string[];
      photo?: BookPhoto;
      /**
       * A second photograph beside the first at the foot — the 2026-09-22
       * review (Algarve p. 15, 30): a day of two sentences printed one
       * narrow portrait under half a page of white. Set only by the run-on
       * branch when the words are short and the next group is a lone
       * photograph; the ordinary day page never carries it.
       */
      secondPhoto?: BookPhoto;
      /** How many of the day's wrapped lines already ran on an earlier page —
       * B517. Set only on a continuation page; a normal day page starts at 0
       * implicitly by leaving this out. */
      skipLines?: number;
      /** This page's own overflow continues onto a following page rather
       * than being cut — B517. Set on the *first* page of a run-on day so
       * `materialise` neither truncates it nor warns about it; the
       * continuation page carries no such flag, so it truncates and warns
       * exactly as any other day page would if it still runs long. */
      continuesOnNextPage?: true;
      /** A named text-shape override for this day — B1815, sketch quality.
       * Absent is today's page exactly, `runOn` included. See
       * `DayPlan.textForm`. */
      textForm?: TextSetting;
      /** Where a `"twocolumn"` page's second column starts, as a line index
       * into this page's own slice — set by `twoColumnDayDrafts`, read back
       * by `materialise` rather than recomputed there so the two cannot
       * disagree about where the page's own text was actually cut. */
      columnSplit?: number;
    }
  | {
      kind: "photos";
      layout: PhotoLayout;
      photos: BookPhoto[];
      /** Set when this page's arrangement was chosen by a person rather than
       * by `groupPhotos`. `expandToMinimum` leaves it alone — see there. */
      chosen?: true;
      /** The day this page belongs to — see `BookPage`'s "photos" variant. */
      date?: string;
    }
  // No `align` on any of these since B1978 — see `draftsForBack`.
  | { kind: "followers" }
  | { kind: "transport" }
  | { kind: "costs" }
  | { kind: "analytics"; topic: "spend" | "weather" }
  | { kind: "colophon" }
  | { kind: "blank" };

/**
 * How much of a day's page is left for its own prose, once the heading, the
 * caption index (when there is no shared photo) and the shared photograph
 * (when there is one) have taken their share — B517.
 *
 * Pulled out of `materialise`'s "day" case so `draftsForChapter` can ask the
 * same question while a day is still a draft, before it has a page number.
 * `contentBoxMm`'s width and height do not depend on `side` — only its `x`
 * does, for the gutter — so either side answers this the same way.
 */
/** The fraction of the trim a day's shared photograph takes. */
const DEFAULT_PHOTO_SHARE = 0.52;

/**
 * At or under this many wrapped lines a day is "short": its page has room
 * for two photographs at the foot instead of one — the 2026-09-22 review.
 * Six lines is about two sentences at the square trim. ponytail: one
 * number for every trim; make it a share of `maxLines` if the pocket book
 * gets this wrong.
 */
const SHORT_DAY_LINES = 6;

/**
 * The fixed gaps `render.ts`'s "day" case draws around a day's heading
 * block — from the top of the content box to the eyebrow, the eyebrow to the
 * title, the title to the location line, the location to a travel line when
 * there is one, and whichever of those is last to the rule beneath it.
 * `dayHeadingHeightMm` and `render.ts` both read these instead of each
 * carrying their own copy — B1895 was two copies that disagreed.
 */
export const DAY_HEADING_TOP_MM = 4;
export const DAY_HEADING_TITLE_GAP_MM = 8;
export const DAY_HEADING_LOCATION_GAP_MM = 9;
export const DAY_HEADING_LEG_GAP_MM = 5;
export const DAY_HEADING_RULE_GAP_MM = 8;

/**
 * How tall a day page's heading block actually draws, in millimetres from
 * the top of the content box to where the body text may start — B1895.
 * `dayTextBudget` used to reserve a flat `type.heading * 3.4` for this
 * regardless of how many lines the title wrapped to or whether the day
 * carried a travel line; `render.ts` draws the eyebrow, the wrapped title,
 * the location, an optional travel line and a rule, in that order, and
 * nothing checked the two against each other. This is that arithmetic,
 * shared so both sides use the same number.
 */
export function dayHeadingHeightMm(
  title: string,
  type: ReturnType<typeof typeScale>,
  columnWidthMm: number,
  hasLeg: boolean,
): number {
  const toMm = (points: number) => points / mm(1);
  const titleLines = Math.max(1, wrap(title, type.heading, mm(columnWidthMm), "bold").length);
  return (
    DAY_HEADING_TOP_MM +
    DAY_HEADING_TITLE_GAP_MM +
    titleLines * toMm(type.heading * 1.2) +
    DAY_HEADING_LOCATION_GAP_MM +
    (hasLeg ? DAY_HEADING_LEG_GAP_MM : 0) +
    DAY_HEADING_RULE_GAP_MM
  );
}

function dayTextBudget(
  spec: BookSpec,
  type: ReturnType<typeof typeScale>,
  hasPhoto: boolean,
  captionCount: number,
  title: string,
  hasLeg: boolean,
): { columnWidthMm: number; availableHeightMm: number; photoHeightMm: number } {
  const c = contentBoxMm(spec, "right");
  const toMm = (points: number) => points / mm(1);
  const photoShare = DEFAULT_PHOTO_SHARE;
  // Slightly over half the trim reads as a photograph with a caption above
  // it — see PHOTO_SHARE's own note where it used to live, in `materialise`.
  const photoHeightMm = hasPhoto ? spec.size.trimHeightMm * photoShare : 0;
  const captionRoomMm = hasPhoto ? 0 : toMm(captionCount * type.caption * 1.6 + type.body * 2);
  const headingHeightMm = dayHeadingHeightMm(title, type, c.width, hasLeg);
  // The photograph bleeds to the true bottom of the trim, not to the content
  // box's own bottom margin (`c.y`) — only the slice of it that actually
  // falls inside the content box competes with the words for room. Counting
  // the full `photoHeightMm` against `c.height` alone double-charged that
  // margin as if it were both outside the content box and inside it — B1895.
  const availableHeightMm =
    (hasPhoto ? c.y : 0) + c.height - headingHeightMm - captionRoomMm - photoHeightMm;
  return { columnWidthMm: c.width, availableHeightMm, photoHeightMm };
}

/**
 * How much bigger a day's own body and caption type run under `textForm:
 * "bigshort"` — B1815. One number, read by both the planner's own
 * measurement (`draftsForChapter`, `materialise`) and the renderer's drawing,
 * so a page that measured itself at this scale is drawn at the same one —
 * exactly the fault this ticket exists to fix, not reintroduced here.
 */
export function textFormScale(form?: TextSetting): number {
  return form === "bigshort" ? 1.6 : 1;
}

/** How much of a full, photo-free page `textForm: "textpage"` needs its
 * words to fill before the form is honoured — B1815's owner verdict, "only
 * useful when the text is at least like half a page long." Read by
 * `draftsForChapter` alone; `materialise` never sees a `textForm: "textpage"`
 * draft that failed this, because the draft is never made. */
/** A day of "a few words" for B2047's automatic large setting: its lines at
 * the ordinary size fill no more than this share of a full text page. */
const FEW_WORDS_SHARE = 0.25;

/** For `textForm: "twocolumn"` — measured
 * against one half-width column's own capacity, which is roughly the column
 * an untouched day's shared-photo page already gives its words. A day that
 * would not even fill half of *that* is not "more text", whichever of the
 * form's two shapes (see `sideBySidePhotoDayDraft`) would end up drawing it. */
const MIN_TWOCOLUMN_SHARE = 0.5;

/**
 * Whether one day's own words would still fit under `"bigshort"`'s enlarged
 * type — the same test the per-day branch below makes, pulled out so
 * `planBook` can ask it of every day in the book before honouring the form
 * anywhere in it — read per day since B2047.
 *
 * Measured against the *harder* of the two budgets `dayTextBudget` can give a
 * day — as if it shared its page with a photograph — because whether a
 * particular day actually gets one depends on hero rhythm and layout choices
 * this book-wide check runs ahead of. A day that fits the harder budget fits
 * the easier one too; the reverse is not asked here, so this can only ever
 * turn "bigshort" off for a book it would have looked fine on, never the
 * other way round.
 */
function fitsBigshort(
  paragraphs: string[],
  captionCount: number,
  type: ReturnType<typeof typeScale>,
  spec: BookSpec,
  title: string,
  hasLeg: boolean,
): boolean {
  const scale = textFormScale("bigshort");
  const bigType = { ...type, body: type.body * scale, caption: type.caption * scale };
  const budget = dayTextBudget(spec, bigType, true, captionCount, title, hasLeg);
  const fit = fitDayText(paragraphs, bigType, budget.columnWidthMm, budget.availableHeightMm);
  return !fit.truncated;
}

/**
 * Wraps a day's paragraphs and says how many of the resulting lines fit in
 * the room `dayTextBudget` measured out — the one place this happens, called
 * from `draftsForChapter` to decide whether a day needs a second page and
 * from `materialise` to render both. Two callers computing this separately
 * is how a book truncates on a page the planner thought was fine.
 */
function fitDayText(
  paragraphs: string[],
  type: ReturnType<typeof typeScale>,
  columnWidthMm: number,
  availableHeightMm: number,
): { lines: string[]; maxLines: number; truncated: boolean } {
  const lines = paragraphs.flatMap((p) => [...wrap(p, type.body, mm(columnWidthMm)), ""]);
  // The blank after the last paragraph is paragraph spacing, not writing, and
  // it must not be the thing that overflows the page — B1815. It used to be:
  // a day whose words fit exactly was measured as one line too long, which
  // raised `text-truncated` about nothing (three of them on one real trip at
  // the pocket trim) and, once running on became automatic, spent a whole
  // continuation page printing a blank line. Trailing only: a blank *between*
  // two paragraphs is real spacing and stays.
  while (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();
  const toMm = (points: number) => points / mm(1);
  const maxLines = Math.max(0, Math.floor(availableHeightMm / toMm(type.body * type.leading)));
  return { lines, maxLines, truncated: lines.length > maxLines };
}

/**
 * The paper between the top of the introduction's content box and its first
 * line of prose: the eyebrow, the rule under it, and the air around both, as
 * `render.ts` and `preview.ts` both draw them. One number, shared, so the
 * page that was measured is the page that is drawn.
 */
export const INTRO_TOP_MM = 24;

/**
 * The introduction, wrapped, and how many of its lines one page holds —
 * B1978.
 *
 * Pure and cheap, so `draftsForFront` (which has to know how many pages to
 * make) and `materialise` (which has to slice the right ones) each call it
 * rather than passing wrapped lines around on a draft — the same shape
 * `fitDayText` already has, and for the same reason: two callers measuring
 * this separately is how a book overflows a page the planner thought was
 * fine.
 */
export function introFit(intro: string, spec: BookSpec): { lines: string[]; maxLines: number } {
  const type = typeScale(spec);
  const c = contentBoxMm(spec, "right");
  const lines = intro
    .split(/\n{2,}/)
    .flatMap((p) => [...wrap(p.replace(/\s*\n\s*/g, " ").trim(), type.body, mm(c.width)), ""]);
  while (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();
  const toMm = (points: number) => points / mm(1);
  const maxLines = Math.max(1, Math.floor((c.height - INTRO_TOP_MM) / toMm(type.body * type.leading)));
  return { lines, maxLines };
}

/**
 * Where the title page's own text block starts, as a share of the content
 * box measured up from its foot — `drawTitleTextBlock` draws from this
 * baseline downwards. Here rather than as a literal in `render.ts` so the
 * planner, which has to know what the block leaves under it, and the
 * renderer, which draws it, cannot drift apart (B2028).
 */
export const TITLE_BASELINE_SHARE = 0.34;

/** The paper between the last line of the title block and the first line of
 * an introduction printed under it. */
export const TITLE_INTRO_GAP_MM = 8;

/**
 * The most lines of introduction a title page will take — the owner's own
 * number ("up to about six lines"), and a ceiling on top of the measured
 * room rather than instead of it. A longer introduction keeps its own page.
 */
export const TITLE_INTRO_MAX_LINES = 6;

/**
 * How much paper each title style lends the introduction, as a share of the
 * content box's height — B2028, and the one table the decision is made from.
 *
 * Measured, not chosen: at today's baseline the title block already ends a
 * few millimetres above the foot of the content box, so "what is free under
 * the byline" is nothing at all. The block therefore *rises* by this share
 * on a page that carries an introduction, and the share is what appears
 * under the names. Which is also what the owner drew: a title page whose
 * type sits higher, with the introduction beneath the date and the names.
 *
 *  - `journal`, `tone`: nothing above the block but paper, so the full share.
 *  - `magazine`, `map`: the same, and the quiet strip under the type grows
 *    with the block (`titleIntroRoomShare` is added to its own share) so the
 *    words never climb off it onto the photograph.
 *  - `window`, `places`: a photograph and a list of places already occupy the
 *    paper the block would rise into, so half of it — two or three lines, and
 *    a longer introduction keeps its own page.
 *  - `fullbleed`, `grid`: none. `fullbleed` reverses its type onto a dark
 *    strip sized for the block alone and `grid` fills everything above that
 *    block with four photographs; on those two the introduction always has a
 *    page of its own.
 */
const TITLE_INTRO_ROOM: Record<TitleStyle, number> = {
  journal: 0.22,
  tone: 0.22,
  magazine: 0.22,
  map: 0.22,
  window: 0.1,
  places: 0.1,
  fullbleed: 0,
  grid: 0,
};

/** See {@link TITLE_INTRO_ROOM}. Read by `render.ts` and `preview.ts` to lift
 * the title block, and to grow the quiet strip under it by the same amount. */
export function titleIntroRoomShare(style: TitleStyle): number {
  return TITLE_INTRO_ROOM[style];
}

/**
 * The share of the content box the quiet paper band under a `"map"` or
 * `"magazine"` title's type covers — B1815's own number, kept in one place
 * so `render.ts`'s ink and `preview.ts`'s HTML agree on where the band
 * starts without each carrying its own copy of it.
 */
const TITLE_MAP_BAND_SHARE = 0.46;

/**
 * Where the title map's band starts, in the same trim-relative, y-upward
 * millimetres every other rect in this file uses — B2049. The map style is
 * drawn into the page *above* this line (see `routeMapShapes`'s `titleBand`
 * parameter) so nothing of the route prints where the band then covers it.
 */
export function titleMapBandTopMm(
  contentHeightMm: number,
  style: TitleStyle,
  hasIntro: boolean,
): number {
  const lift = hasIntro ? titleIntroRoomShare(style) : 0;
  return contentHeightMm * (TITLE_MAP_BAND_SHARE + lift);
}

/**
 * The introduction, wrapped for the title page, or `null` when it does not
 * belong there — B2028, the owner's option B.
 *
 * Wrapped by `introFit`, which is the introduction page's own rule (B1815's
 * contract: nothing written is cut), and then measured against the room the
 * chosen title style lends it. A text that needs more than that room, or
 * more than {@link TITLE_INTRO_MAX_LINES}, keeps its own page.
 */
export function titleIntroLines(
  trip: { intro: string },
  spec: BookSpec,
  style: TitleStyle,
): string[] | null {
  if (!trip.intro.trim()) return null;
  const c = contentBoxMm(spec, "right");
  const type = typeScale(spec);
  const room = titleIntroRoomShare(style) * c.height - TITLE_INTRO_GAP_MM;
  const lineMm = (type.body * type.leading) / mm(1);
  const maxLines = Math.min(TITLE_INTRO_MAX_LINES, Math.floor(room / lineMm));
  if (maxLines < 1) return null;
  const { lines } = introFit(trip.intro, spec);
  return lines.length > 0 && lines.length <= maxLines ? lines : null;
}

/** How tall the whole title block draws, measured up and down from the
 * baseline `drawTitleTextBlock` starts at — B2045.
 *
 * Not a second measurement: this mirrors that function's own arithmetic
 * (title lines, the tagline, the rule, the dates/names line, the
 * introduction) line for line, so a page that changes there has to change
 * here too, but the two cannot silently drift the way `fullbleed`'s band and
 * its type did — `render.ts` and `preview.ts` both read the same number
 * instead of each doing this sum by hand.
 */
export interface TitleBlockExtent {
  /** mm the block's top (the first title line's ascender) sits above the
   * baseline. */
  riseMm: number;
  /** mm the block's bottom (its last drawn line, plus a little air for
   * descenders) sits below the baseline. */
  dropMm: number;
}

export function titleBlockExtent(
  plan: { title: string; tagline?: string; volume?: string; intro?: string[] },
  type: ReturnType<typeof typeScale>,
  contentWidthMm: number,
  underGapMm = 0,
): TitleBlockExtent {
  const toMm = (pt: number) => pt / mm(1);
  const titleLines = wrap(plan.title, type.display, mm(contentWidthMm), "bold");
  const riseMm = toMm(type.display * 0.72);
  let y = 0;
  y -= (titleLines.length - 1) * toMm(type.display * 1.16);
  y -= toMm(type.display * 1.5) + underGapMm;
  if (plan.tagline) {
    const taglineLines = wrap(plan.tagline, type.subheading, mm(contentWidthMm), "regular");
    y -= taglineLines.length * toMm(type.subheading * 1.4);
    y -= 4;
  }
  y -= 7; // the rule, and the air `drawTitleTextBlock` leaves under it
  y -= 6; // the dates line
  let bottom = y; // the names line sits here without moving y further
  if (plan.volume) bottom = y - 6;
  if (plan.intro && plan.intro.length > 0) {
    const introTop = (plan.volume ? y - 6 : y) - TITLE_INTRO_GAP_MM;
    bottom = introTop - (plan.intro.length - 1) * toMm(type.body * type.leading);
  }
  const descenderMm = toMm(type.body * 0.3);
  return { riseMm, dropMm: -bottom + descenderMm };
}

/** The paper between the title and the dates/names line under it, on top of
 * what `drawTitleTextBlock` already leaves — the owner's addition to B2045,
 * for `"fullbleed"` only: the style whose band this same ticket had to
 * re-measure anyway. Every other style keeps its existing spacing, so its
 * raster stays exactly what it was. */
export const TITLE_UNDER_GAP_MM = 6;

/** The paper `"fullbleed"`'s ink band always had under the title, before
 * B2045 started sizing it to the block — the floor a short title still gets,
 * so it never shrinks the band to a sliver. */
const FULLBLEED_BAND_FLOOR = 0.4;

/** Paper the band keeps above and below the block once it is sized to fit
 * it, split by centring the block inside the band. */
const FULLBLEED_BAND_MARGIN_MM = 10;

/** The most of the content box the band is ever allowed to take, however
 * long the title — a sliver of the photograph stays visible rather than the
 * band swallowing the whole page. Past this, the title's own type shrinks
 * instead (see {@link FullbleedTitleLayout.displayScale}). */
const FULLBLEED_BAND_MAX_SHARE = 0.86;

/** How far the title's type is ever allowed to shrink to make room —
 * further than this and a title that long has bigger problems than its
 * point size. */
const FULLBLEED_DISPLAY_FLOOR = 0.72;

export interface FullbleedTitleLayout {
  /** Height of `"fullbleed"`'s ink band, as a share of the content box —
   * `render.ts` and `preview.ts` both draw the strip at this share instead
   * of each choosing a number of their own. */
  bandShare: number;
  /** Where `drawTitleTextBlock` starts its baseline, as the same kind of
   * share `TITLE_BASELINE_SHARE` is elsewhere — sized so the block sits
   * centred in the band rather than at its foot. */
  baselineShare: number;
  /** Trim-relative y (page-bottom up) of the top of the whole block — what
   * `preview.ts` positions its spacer against, so the two renderers cannot
   * put the block in different places. */
  topOfBlockMm: number;
  /** 1 for every title this style will ever realistically carry. Below 1
   * only when the block would still overflow the page even at
   * {@link FULLBLEED_BAND_MAX_SHARE} — `render.ts` and `preview.ts` both
   * multiply the title's own display size by this and nothing else, so a
   * title that long shrinks instead of running off the trim. */
  displayScale: number;
}

/**
 * Sizes `"fullbleed"`'s ink band around the title block it actually carries,
 * and centres the block inside it — B2045. `render.ts` and `preview.ts` both
 * call this rather than each drawing the band and placing the block by
 * their own arithmetic, which is exactly how the band stopped covering the
 * type in the first place (B2028 grew the block without growing the band).
 */
export function fullbleedTitleLayout(
  plan: { title: string; tagline?: string; volume?: string; intro?: string[]; style: TitleStyle },
  type: ReturnType<typeof typeScale>,
  c: RectMm,
): FullbleedTitleLayout {
  const introLiftShare = plan.intro && plan.intro.length > 0 ? titleIntroRoomShare(plan.style) : 0;
  const floorShare = FULLBLEED_BAND_FLOOR + introLiftShare;

  let displayScale = 1;
  let extent = titleBlockExtent(plan, type, c.width, TITLE_UNDER_GAP_MM);
  let requiredShare = (extent.riseMm + extent.dropMm + FULLBLEED_BAND_MARGIN_MM * 2) / c.height;
  if (requiredShare > FULLBLEED_BAND_MAX_SHARE) {
    const capMm = FULLBLEED_BAND_MAX_SHARE * c.height - FULLBLEED_BAND_MARGIN_MM * 2;
    const raw = capMm / (extent.riseMm + extent.dropMm);
    displayScale = Math.max(FULLBLEED_DISPLAY_FLOOR, Math.round(raw * 100) / 100);
    const scaledType = { ...type, display: Math.round(type.display * displayScale * 10) / 10 };
    extent = titleBlockExtent(plan, scaledType, c.width, TITLE_UNDER_GAP_MM);
    requiredShare = (extent.riseMm + extent.dropMm + FULLBLEED_BAND_MARGIN_MM * 2) / c.height;
  }
  const bandShare = Math.max(floorShare, Math.min(FULLBLEED_BAND_MAX_SHARE, requiredShare));
  const bandTopTrimY = c.height * bandShare;
  const blockCentreTrimY = bandTopTrimY / 2;
  const baselineTrimY = blockCentreTrimY - (extent.riseMm - extent.dropMm) / 2;
  const baselineShare = (baselineTrimY - c.y) / c.height;
  return { bandShare, baselineShare, topOfBlockMm: baselineTrimY + extent.riseMm, displayScale };
}

/** Looks a photograph's crop up by `webSrc` and attaches it, if it has one. A
 * hand-built fixture with no `webSrc` — every planner test — simply never
 * matches, which is the same "nobody has touched it" default as a real
 * photograph with no entry. */
function withFocal(photo: BookPhoto, focalPoints: BookOptions["focalPoints"]): BookPhoto {
  const focal = photo.webSrc ? focalPoints[photo.webSrc] : undefined;
  return focal ? { ...photo, focal } : photo;
}

/**
 * Generalises B517's `runOn` from one fixed continuation page to as many as
 * a day's words actually need — B1815's `"runon-auto"` and `"textpage"`
 * forms.
 *
 * `firstPhoto` shares the first page with the text, or is `undefined` for
 * `"textpage"`, which never shares its page with a photograph at all.
 * `spare`, when given, rides along on the first continuation page only,
 * exactly as B517's own run-on did — never manufactured, never a second
 * photograph nobody chose. Every page after that is plain text at the full
 * column width. The loop does not stop until every wrapped line has a page,
 * however many that takes, which is the whole point: nothing written is
 * dropped.
 */
function spillDayDrafts(
  written: BookDay,
  captions: string[],
  firstPhoto: BookPhoto | undefined,
  spare: BookPhoto | undefined,
  type: ReturnType<typeof typeScale>,
  spec: BookSpec,
): { drafts: Draft[]; usedSpare: boolean } {
  const hasLeg = Boolean(written.transport);
  const firstBudget = dayTextBudget(spec, type, Boolean(firstPhoto), captions.length, written.title, hasLeg);
  const fit = fitDayText(written.paragraphs, type, firstBudget.columnWidthMm, firstBudget.availableHeightMm);
  if (!fit.truncated) {
    return { drafts: [{ kind: "day", day: written, captions, photo: firstPhoto }], usedSpare: false };
  }
  const noPhotoBudget = dayTextBudget(spec, type, false, 0, written.title, hasLeg);
  const noPhotoFit = fitDayText(written.paragraphs, type, noPhotoBudget.columnWidthMm, noPhotoBudget.availableHeightMm);
  const spareBudget = spare ? dayTextBudget(spec, type, true, 0, written.title, hasLeg) : undefined;
  const spareFit = spareBudget
    ? fitDayText(written.paragraphs, type, spareBudget.columnWidthMm, spareBudget.availableHeightMm)
    : undefined;

  const drafts: Draft[] = [{ kind: "day", day: written, captions, photo: firstPhoto, continuesOnNextPage: true }];
  let skip = fit.maxLines;
  let usedSpare = false;
  let first = true;
  // A page so narrow nothing fits on it at all would loop forever; bail
  // rather than hang. `materialise` still truncates and warns honestly about
  // whatever this leaves unplaced — that page's own budget is simply too
  // small for its type, which is a spec problem, not something this loop can
  // paper over. ponytail: a fixed guard rather than proving termination.
  let guard = 0;
  while (skip < fit.lines.length && guard++ < 200) {
    const useSpare = first && Boolean(spare);
    const localFit = useSpare ? spareFit! : noPhotoFit;
    if (localFit.maxLines <= 0) break;
    const remaining = fit.lines.length - skip;
    const isLast = remaining <= localFit.maxLines;
    drafts.push({
      kind: "day",
      day: written,
      captions: [],
      photo: useSpare ? spare : undefined,
      skipLines: skip,
      ...(isLast ? {} : { continuesOnNextPage: true }),
    });
    if (useSpare) usedSpare = true;
    skip += localFit.maxLines;
    first = false;
  }
  return { drafts, usedSpare };
}

/**
 * A day set as two columns of running text on a page by itself — B1815's
 * `"twocolumn"` form. Halving the column's width roughly doubles how much
 * text the same page height holds; spills onto further two-column pages
 * exactly like `spillDayDrafts` when even that is not enough — nothing
 * written is dropped here either.
 */
/** The paper between `textForm: "twocolumn"`'s two columns — read by
 * `materialise` (to wrap and to slice the same way `twoColumnDayDrafts`
 * measured its page breaks) and by `render.ts` (to draw the second column at
 * the matching offset). One number, so the three cannot disagree. */
export const TWO_COLUMN_GUTTER_MM = 8;

function twoColumnDayDrafts(
  written: BookDay,
  captions: string[],
  type: ReturnType<typeof typeScale>,
  spec: BookSpec,
): Draft[] {
  const budget = dayTextBudget(spec, type, false, captions.length, written.title, Boolean(written.transport));
  const halfWidth = (budget.columnWidthMm - TWO_COLUMN_GUTTER_MM) / 2;
  const fit = fitDayText(written.paragraphs, type, halfWidth, budget.availableHeightMm);
  if (fit.lines.length === 0) {
    return [{ kind: "day", day: written, captions, photo: undefined, textForm: "twocolumn", columnSplit: 0 }];
  }
  const perPage = Math.max(fit.maxLines * 2, 1);
  const drafts: Draft[] = [];
  let skip = 0;
  let guard = 0;
  while (skip < fit.lines.length && guard++ < 200) {
    const isLast = skip + perPage >= fit.lines.length;
    drafts.push({
      kind: "day",
      day: written,
      captions: skip === 0 ? captions : [],
      photo: undefined,
      skipLines: skip,
      textForm: "twocolumn",
      columnSplit: fit.maxLines,
      ...(isLast ? {} : { continuesOnNextPage: true }),
    });
    skip += perPage;
  }
  return drafts;
}

/**
 * A single day page with one column of running text and a photograph
 * standing beside it, filling the other half of the content box — the
 * owner's other `"twocolumn"` verdict: "maybe add on the right or left a
 * picture instead" of sending it to the facing page. Contained within the
 * margins rather than bled to the trim, because it now shares the page with
 * a full column of type and a bled photograph would sit under nothing.
 *
 * Only offered when the day's words fit this single half-width column
 * without spilling — `undefined` tells the caller to fall back to the
 * all-text two columns and a facing photo instead, which already handles
 * however long the day's words are. ponytail: no attempt to spill a
 * continuation page still carrying the photo beside it; the existing
 * fallback already spills safely, it just moves the photo to the facing
 * page instead of keeping it beside the text.
 */
function sideBySidePhotoDayDraft(
  written: BookDay,
  captions: string[],
  photo: BookPhoto,
  type: ReturnType<typeof typeScale>,
  spec: BookSpec,
): Draft | undefined {
  const budget = dayTextBudget(spec, type, false, captions.length, written.title, Boolean(written.transport));
  const halfWidth = (budget.columnWidthMm - TWO_COLUMN_GUTTER_MM) / 2;
  const fit = fitDayText(written.paragraphs, type, halfWidth, budget.availableHeightMm);
  if (fit.truncated) return undefined;
  // No `columnSplit` — that field means "two text columns split here", and
  // this page has only one. `materialise` tells the two shapes apart by
  // whether the draft carries a photo at all, the same way the ordinary day
  // page and `"twocolumn"`'s all-text page already differ.
  return { kind: "day", day: written, captions, photo, textForm: "twocolumn" };
}

function draftsForChapter(
  chapter: Chapter,
  index: number,
  of: number,
  options: BookOptions,
  spec: BookSpec,
  /**
   * Whether `textForm: "bigshort"` is honoured anywhere in this book —
   * B1815's owner verdict: "should only be used when all are rather short
   * ... or else it feels like a mix." A day's own `chosen.textForm` can ask
   * for it, but whether the book actually gives it that treatment is decided
   * once, by `planBook`, for every chapter — never here, per day, which is
   * exactly the per-day decision the owner ruled out. See `planBook`'s
   * (B2047 made it the planner's own per-day reading of the words.)
   */
): Draft[] {
  const type = typeScale(spec);
  // A divider for the only chapter says "Chapter 1 of 1" over a country the
  // title page named two leaves ago, and buys a blank verso to do it —
  // 22 of the owner's 30 trips printed one. B1978: a book with one chapter
  // has no chapters, it has days.
  const drafts: Draft[] =
    options.includeChapters && of > 1
      ? [{ kind: "chapter", chapter, index, of, align: "recto", style: options.chapterStyle ?? DEFAULT_CHAPTER_STYLE }]
      : [];
  for (const [dayIndex, chapterDay] of chapter.days.entries()) {
    /**
     * What the owner said about this day, if anything.
     *
     * Keyed by date, which is what a day is here. A day nobody touched has no
     * entry and everything below runs exactly as it did before per-day plans
     * existed — which is the promise this feature has to keep, because most
     * days in most books will never be touched.
     */
    const chosen = options.days[chapterDay.date];

    /**
     * The photographs, in the order the owner put them.
     *
     * `chosen.photos` names them by their gallery `src`, so the day is rebuilt
     * from that list rather than filtered by it — which is what makes
     * reordering possible at all. A named photograph the day does not have is
     * dropped rather than invented: the list can outlive an entry being
     * edited, and a book must not print a picture that is no longer there.
     *
     * An empty list is a day the owner emptied on purpose, and is not the same
     * as never having said.
     */
    const chosenDay = chosen?.photos
      ? {
          ...chapterDay,
          photos: chosen.photos
            .map((src) => chapterDay.photos.find((p) => p.webSrc === src))
            .filter((p): p is BookPhoto => Boolean(p)),
        }
      : chapterDay;
    // Every photograph the day is about to place, carrying whatever crop the
    // owner tapped — B513. Done once, here, rather than at `cover()`'s call
    // sites: a photograph keeps its focal point through `hero`, through the
    // day's own shared photo, and through every grid it lands in, because it
    // is a property of the photograph for the length of this book, not of one
    // placement.
    const day = { ...chosenDay, photos: chosenDay.photos.map((p) => withFocal(p, options.focalPoints)) };

    const layout = chosen?.layout ?? "auto";
    /**
     * Whether this day's words are printed — B703.
     *
     * The book's own switch, narrowed by the day's. A day may only take text
     * away (`text: false`); `true` on a book printed without text prints
     * nothing, which is what makes the book-level switch the one that decides.
     */
    const wantsText = options.includeText && chosen?.text !== false;
    const captions = wantsText
      ? day.photos.map((p) => p.caption).filter((c): c is string => Boolean(c))
      : [];
    // Text off still leaves a dated page in front of each day: a photo album
    // that cannot say when it was is worse than one with a heading.
    const written = wantsText ? day : { ...day, paragraphs: [] };

    /**
     * Which photograph, if any, gets the whole page to itself.
     *
     * Every day's first photograph used to run full bleed. Nineteen days
     * meant nineteen full-bleed pages, and a book where every photograph is
     * the loudest is a book with no loud photographs in it — the rhythm never
     * changes, so nothing stands out. A hero is now the opening day of a
     * chapter and then roughly every third day, which leaves the others to be
     * grouped and gives the eye somewhere to arrive.
     */
    // Never at the cost of the day's own page: a day with one photograph
    // spends it beside the words rather than on a hero, because the
    // alternative is a page of prose with nothing on it facing a page of
    // photograph with nothing to say.
    // `auto` is the rhythm described above. Anything else is the owner having
    // looked at this particular day and decided, which outranks a rule about
    // every third one.
    const wantsHero = layout === "hero" || (layout === "auto" && (dayIndex === 0 || dayIndex % 3 === 0));
    /**
     * Which photograph runs big, when one is going to.
     *
     * The owner's pick if they made one and it is still in the day; otherwise
     * the first, which is what the planner has always chosen. Somebody looking
     * at four pictures knows which is the one — the planner only knows which
     * is first — so this is a hint worth honouring and never a decision worth
     * demanding.
     *
     * That hint still has to have the pixels for the page it is about to take
     * — B502. `layout === "hero"` is the owner overruling the *rhythm*, not
     * the resolution question, and is honoured regardless: they named this
     * day, and `checkResolution` still tells them if it prints soft. The
     * automatic rhythm (`auto`) gets no such say-so; if its usual pick is too
     * small it looks for another photograph of the day that qualifies before
     * giving up the hero page entirely.
     */
    const picked = chosen?.hero
      ? day.photos.find((p) => p.webSrc === chosen.hero)
      : undefined;
    let hero: BookPhoto | undefined;
    // A one-photo day spends its picture beside the words — unless the owner
    // chose that picture as the big one, which is B2044's rule: a choice
    // made by name is honoured, and `checkResolution` still says if it
    // prints soft.
    if (wantsHero && (day.photos.length > 1 || (layout === "hero" && picked))) {
      // B1956 — "the day's first photograph" is the fallback now, not the
      // rule. Judged only among the ones that could actually take the page
      // (`fillsAFullPage`, B502), so the score never nominates a photograph
      // the resolution gate is about to refuse; when none of them carries a
      // block to judge by, `bestForABigSlot` is `undefined` and this is the
      // line it has always been.
      const first = picked ?? bestForABigSlot(day.photos.filter((p) => fillsAFullPage(p, spec))) ?? day.photos[0];
      hero =
        layout === "hero" || fillsAFullPage(first, spec)
          ? first
          : day.photos.find((p) => fillsAFullPage(p, spec));
    }
    const rest = layout === "text" ? [] : hero ? day.photos.filter((p) => p !== hero) : day.photos;

    /**
     * The day's words share their page with a photograph.
     *
     * A heading, a location and three lines of prose occupy the top third of
     * a 210mm page; the rest was white. Printed, that reads as a mistake
     * rather than as space. The first of the day's remaining photographs now
     * fills the lower half, so the page carries both and the book stops
     * alternating between walls of text and lone pictures.
     */
    // B1978 — the day page's photograph fills 52% of the trim, which makes it
    // the third-loudest slot in the book after the cover and the hero, and it
    // was chosen by position: whatever the day happened to upload first. On
    // one real day that was a hotel Wi-Fi card (tagged document + interior,
    // score -8), printed at over half a page. Scored the same way the cover
    // and the hero already are; `undefined` for a day whose photographs carry
    // no blocks, and then this is the line it has always been.
    const withText = bestForABigSlot(rest) ?? rest[0];
    let grouped = withText ? rest.filter((p) => p !== withText) : rest;

    if (written.paragraphs.length > 0 || day.photos.length > 0) {
      let textForm: TextSetting | undefined = chosen?.textForm;
      // "runon-auto" is a stored name for the same ordinary day page an
      // untouched day already gets. Folded into `undefined` here so the two
      // plan identically, including B2033's short-day `secondPhoto` rule.
      if (textForm === "runon-auto") textForm = undefined;
      /**
       * Typography follows the words — B2047. The owner chooses only where
       * the words go; how they are set is read off how many there are. A day
       * that would run past one full page of the ordinary column takes the
       * page in two columns instead; a day of a few words, and only when the
       * enlarged setting actually fits with its captions, is set large.
       * Everything else is the ordinary page. "textpage" is honoured as
       * asked — it used to decline for short text, which was the one thing
       * the tile promised and did not do.
       */
      if (textForm === undefined && written.paragraphs.length > 0) {
        const fullPage = dayTextBudget(spec, type, false, 0, written.title, Boolean(written.transport));
        const fit = fitDayText(written.paragraphs, type, fullPage.columnWidthMm, fullPage.availableHeightMm);
        if (fit.maxLines > 0 && fit.lines.length > fit.maxLines) {
          // Two columns only when they hold the whole day on one page; a
          // day longer than that runs on the ordinary way, page after page,
          // because nothing written is ever dropped.
          const halfWidth = (fullPage.columnWidthMm - TWO_COLUMN_GUTTER_MM) / 2;
          const inColumns = fitDayText(written.paragraphs, type, halfWidth, fullPage.availableHeightMm);
          if (inColumns.lines.length <= inColumns.maxLines * 2) textForm = "twocolumn";
        } else if (
          // A day with a second photograph to print beside its words keeps
          // the ordinary page and B2033's pair; large type is for a day whose
          // few words would otherwise stand beside one picture and paper.
          grouped.length === 0 &&
          fit.maxLines > 0 &&
          fit.lines.length <= Math.ceil(fit.maxLines * FEW_WORDS_SHARE) &&
          fitsBigshort(written.paragraphs, captions.length, type, spec, written.title, Boolean(written.transport))
        ) {
          textForm = "bigshort";
        }
      }
      if (textForm === "twocolumn") {
        const fullPage = dayTextBudget(spec, type, false, 0, written.title, Boolean(written.transport));
        const halfWidth = (fullPage.columnWidthMm - TWO_COLUMN_GUTTER_MM) / 2;
        const fit = fitDayText(written.paragraphs, type, halfWidth, fullPage.availableHeightMm);
        // Measured against *one* half-width column's own capacity, not both
        // combined — the ordinary column an untouched day already gets is
        // roughly this wide before it shares its page with a photo, so a day
        // that would not even fill half of one still reads as "not enough
        // text" no matter how many columns this form draws it into.
        const filledShare = fit.maxLines > 0 ? Math.min(fit.lines.length, fit.maxLines) / fit.maxLines : 0;
        if (filledShare < MIN_TWOCOLUMN_SHARE) textForm = undefined;
      }
      // Whichever facing photo a form below hands to a "photos" draft
      // carries its own caption inline (`placeAll`'s `"single"` layout does
      // show one) — the day's own caption index must not repeat it. It is
      // string equality on the caption text, which is a ponytail shortcut:
      // two different photographs sharing one caption would lose it from the
      // index once, a cosmetic gap rather than a dropped word.
      const withoutFacingCaption = (facing: BookPhoto | undefined) =>
        facing?.caption ? captions.filter((c) => c !== facing.caption) : captions;

      if (textForm === "textpage") {
        // A long day gets as many pages as its words need — B1815 — and
        // "textpage" never keeps the shared photograph on the first of
        // them, following Polarsteps' own rule that a step too long for one
        // column loses its photo outright; the photo (if there was one)
        // moves to the page it now faces instead of being dropped. (The
        // "runon-auto" that used to share this branch is folded into
        // `undefined` above and takes the ordinary day's own branch below.)
        const dayCaptions = withoutFacingCaption(withText);
        // `spillDayDrafts` is called with no spare below, so `usedSpare` is
        // always false here — nothing to consume from `grouped`, unlike the
        // other two call sites which pass a real spare.
        const { drafts: spill } = spillDayDrafts(
          written,
          dayCaptions,
          undefined,
          undefined,
          type,
          spec,
        );
        drafts.push(
          ...spill.map((d) => (d.kind === "day" ? ({ ...d, textForm } satisfies Draft) : d)),
        );
        if (withText) {
          drafts.push({ kind: "photos", layout: "single", photos: [withText], date: chapterDay.date, chosen: true });
        }
      } else if (textForm === "bigshort") {
        // A day under about 25 words, set large and generous instead of as a
        // narrow column on a page built for ten times as much — the owner's
        // per-day call, not something detected from a word count here.
        const scale = textFormScale(textForm);
        const bigType = { ...type, body: type.body * scale, caption: type.caption * scale };
        const budget = dayTextBudget(spec, bigType, Boolean(withText), captions.length, written.title, Boolean(written.transport));
        const fit = fitDayText(written.paragraphs, bigType, budget.columnWidthMm, budget.availableHeightMm);
        if (fit.truncated) {
          // The enlarged setting does not actually fit this day — fall back
          // to the ordinary page rather than lose a word to a treatment
          // meant for a much shorter one. ponytail: no shrink-to-fit search
          // for a size in between; add one if this keeps firing on days
          // that are not actually short.
          //
          // Through `spillDayDrafts` rather than a bare page, for B1815's
          // rule: a fallback must not be the one path that still cuts. The
          // day is set at the ordinary scale and runs on if it needs to.
          const { drafts: spill, usedSpare } = spillDayDrafts(
            written,
            captions,
            withText,
            grouped[0],
            type,
            spec,
          );
          drafts.push(...spill);
          if (usedSpare) grouped = grouped.slice(1);
        } else {
          drafts.push({ kind: "day", day: written, captions, photo: withText, textForm });
        }
      } else if (textForm === "twocolumn") {
        // The photograph rides beside the single column when the day's
        // words are short enough to fit it that way — B1815's "maybe add on
        // the right or left a picture instead." A day too long for that
        // still gets the old shape: two full-width text columns and the
        // photo moved to the facing page, which already spills across as
        // many pages as the words need.
        const sideBySide = withText
          ? sideBySidePhotoDayDraft(written, withoutFacingCaption(withText), withText, type, spec)
          : undefined;
        if (sideBySide) {
          drafts.push(sideBySide);
        } else {
          drafts.push(...twoColumnDayDrafts(written, withoutFacingCaption(withText), type, spec));
          if (withText) {
            drafts.push({ kind: "photos", layout: "single", photos: [withText], date: chapterDay.date, chosen: true });
          }
        }
      } else if (chosen?.runOn === false) {
        /**
         * The owner has said, for this day, that it may be cut — B1815.
         *
         * This is the *only* branch left that can drop a word somebody
         * wrote, and it takes an explicit `runOn: false` on that day's own
         * plan to reach. `materialise` still measures and still raises
         * `text-truncated` here, which is now what that warning means: not
         * "the planner ran out of room", but "you asked for this page to
         * stay one page and your words do not fit on it".
         */
        drafts.push({ kind: "day", day: written, captions, photo: withText });
      } else {
        /**
         * A day's words run on for as long as they need — B1815, and the
         * generalisation of B517's opt-in `runOn` into the default.
         *
         * B517 made running on a per-day switch because "a day nobody has
         * touched must plan exactly as it did before this existed", and
         * before it existed a day that did not fit was cut and a warning was
         * raised. B1815's owner decision overrules that: nothing the person
         * wrote may be cut, so the escape hatch becomes the behaviour and the
         * switch becomes a way to refuse it (`runOn: false`, above).
         *
         * A day whose words *do* fit is untouched — `spillDayDrafts` returns
         * the single ordinary page in that case, the same draft this branch
         * always pushed — so this changes nothing for the ordinary day, only
         * for the one that used to lose its ending. `runOn: true` still
         * works and now means what it said: as many pages as the words need
         * rather than exactly one continuation.
         *
         * `grouped[0]` is the day's next photograph, which rides along on the
         * first continuation page rather than being manufactured or leaving a
         * half-empty one — B517's ruling, kept.
         */

        // A short day takes its next photograph too, beside the first one
        // at the foot, rather than leaving one narrow picture over a page
        // of white — the owner's decision on the 2026-09-22 review (Algarve
        // p. 15, 30), B2033. `grouped[0]` is the day's own next photograph
        // in the order the day itself has them (the same one a lone
        // continuation page would otherwise have ridden along with, or a
        // "photos" page below would otherwise have opened with) — taken
        // whenever at least one remains, not only when exactly one does.
        let secondPhoto: BookPhoto | undefined;
        // Only the automatic rhythm folds a leftover photo into the day
        // page — an owner who named a layout for this day (`"single"`,
        // `"grid"`, …) asked for every photograph to get the page that
        // layout gives it, and B2033 must not take that back.
        if (layout === "auto" && withText && grouped.length > 0) {
          const budget = dayTextBudget(spec, type, true, captions.length, written.title, Boolean(written.transport));
          const fit = fitDayText(written.paragraphs, type, budget.columnWidthMm, budget.availableHeightMm);
          if (!fit.truncated && fit.lines.length <= SHORT_DAY_LINES) {
            secondPhoto = grouped[0];
            grouped = grouped.slice(1);
          }
        }

        const { drafts: spill, usedSpare } = spillDayDrafts(
          written,
          captions,
          withText,
          grouped[0],
          type,
          spec,
        );
        drafts.push(
          ...spill.map((d, i) => (i === 0 && secondPhoto && d.kind === "day" ? { ...d, secondPhoto } : d)),
        );
        if (usedSpare) grouped = grouped.slice(1);
      }
    }
    if (hero) {
      drafts.push({ kind: "photos", layout: "full-bleed", photos: [hero], date: chapterDay.date });
    }
    for (const group of groupsFor(layout, grouped, spec)) {
      drafts.push({
        kind: "photos",
        layout: group.layout,
        photos: group.photos,
        date: chapterDay.date,
        ...(layout === "auto" ? {} : { chosen: true as const }),
      });
    }
  }
  return drafts;
}

function draftsForFront(source: BookSource, options: BookOptions, spec: BookSpec): Draft[] {
  // The book starts on the back of the title page, and that is deliberate.
  // B1542 gave the title leaf its own blank verso, which is the printing
  // convention and is what every chapter opener gets out of `align: "recto"`;
  // the owner looked at the result and said the white pages were unnecessary.
  // A book of sixty pages that a person is paying to have printed is theirs to
  // spend paper on, so this is settled: no blank after the title.
  const style = options.titleStyle ?? DEFAULT_TITLE_STYLE;
  /**
   * A short introduction is printed on the title page itself — B2028, the
   * owner's option B. The page "the idea" was a near-empty leaf for a text of
   * two sentences, and with a two-page map it was what forced a blank page
   * before the map. Measured, never guessed: `titleIntroLines` wraps the text
   * the introduction page's own way and answers `null` when it needs more
   * room than the chosen title style leaves under its byline.
   *
   * `introOnTitle: false` is the owner saying no in the guided pass; absent
   * means yes.
   */
  const onTitle =
    source.trip.intro.trim() && options.includeText && options.introOnTitle !== false
      ? titleIntroLines(source.trip, spec, style)
      : null;
  // Resolved once, here, and reused for the title's own map (B2049) and the
  // route spread below — one book, one map arrangement, wherever it draws.
  const mapStyle = options.mapStyle ?? DEFAULT_MAP_STYLE;
  const mapPlaces = options.mapPlaces === true;
  const mapTerrain = options.mapTerrain === true;
  const drafts: Draft[] = [
    { kind: "title", align: "recto", style, mapStyle, mapPlaces, mapTerrain, ...(onTitle ? { intro: true as const } : {}) },
  ];
  if (source.trip.intro.trim() && options.includeText && !onTitle) {
    // As many pages as the introduction needs — B1978. It used to be one
    // page and every line of it, drawn from a fixed y downwards with nothing
    // measuring anything, so a long introduction ran off the bottom of the
    // paper and was trimmed off by the guillotine. The same rule the day
    // page has had since B1815: nothing written is dropped, and nothing
    // written leaves its page.
    const fit = introFit(source.trip.intro, spec);
    const pages = Math.max(1, Math.ceil(fit.lines.length / Math.max(1, fit.maxLines)));
    for (let i = 0; i < pages; i++) {
      // The introduction that keeps its own page asks for no side. It is a
      // flexible page for the gap solver (B2027): forcing it onto a recto
      // bought a blank behind the title on every book with a long intro,
      // which is the paper the owner asked not to spend. Where it lands is the
      // solver's business — behind the map, when that is what saves a leaf.
      drafts.push(i > 0 ? { kind: "intro", skipLines: i * fit.maxLines } : { kind: "intro" });
    }
  }
  if (options.includeMap && source.route.length >= 2) {
    const pageAspect = spec.size.trimWidthMm / spec.size.trimHeightMm;
    // Decided on the stops the map will actually *frame*, not on every stop
    // the trip recorded — B1978. `routeMap.ts` drops a transit hop at either
    // end before it fits the projection, so a Hungarian holiday flown out of
    // Bangkok was given a two-page spread for a map that then framed
    // Hungary, and the left leaf printed sea.
    if (routeFitsOnePage(excludeLongLegs(source.route), pageAspect)) {
      drafts.push({ kind: "route", half: "full", mapStyle, mapPlaces, mapTerrain });
    } else {
      drafts.push({ kind: "route", half: "left", align: "verso", mapStyle, mapPlaces, mapTerrain });
      drafts.push({ kind: "route", half: "right", mapStyle, mapPlaces, mapTerrain });
    }
  }
  return drafts;
}

/**
 * The pages after the last day.
 *
 * **Nothing here is aligned to a recto any more** — B1978. Each of these
 * pages used to ask for a right-hand page and buy a blank verso to get one,
 * and a book could end with fourteen blank leaves between five pages of
 * numbers. A back-matter page falls where it falls, and transport and costs
 * are adjacent so that on most books they face each other.
 *
 * **What the trip recorded decides whether a page exists**, not a drawing
 * switch. `includeVehicles` is back to what B737 named it for — whether the
 * vehicles are *drawn* on the transport page — rather than whether the page
 * is in the book at all, because a switch called "draw the vehicles" turning
 * off "8 days at the wheel" is what made the owner report it as dead in the
 * other direction (B1524).
 */
function draftsForBack(source: BookSource, options: BookOptions): Draft[] {
  const drafts: Draft[] = [];
  // Seven or more is a page; fewer is two lines of the colophon — B2036. Six
  // names at body size are one line on the narrowest trim, and one line
  // under one sentence on a leaf of its own is the page the owner called
  // empty. Seven starts a second line and the page has a shape.
  // Their own switch since B2037; `available` below still lists the page,
  // so a stop that is out of the book can be put back.
  if (options.includeFollowers !== false && source.followers && source.followers.length >= FOLLOWERS_PAGE_MIN) {
    drafts.push({ kind: "followers" });
  }
  // Present only when the trip said how it moved. A page reading "0 days
  // driving" on a journal that never filled the field in is worse than no
  // page, and most journals never fill it in.
  // Its own switch since B2048; `available` still lists the page so the
  // stop can be put back from the pass.
  if (options.includeTransport !== false && source.days.some((d) => d.transport)) {
    drafts.push({ kind: "transport" });
  }
  if (source.costs && options.includeCosts) drafts.push({ kind: "costs" });
  // The chart spread, and only the halves the trip has something to show for.
  // A trip with no costs and no readings gets no pages at all rather than a
  // page apologising for being empty — off is a legitimate answer here and so
  // is having nothing to say.
  if (options.includeCharts) {
    // The money chart follows the money switch too — B1524. "Include the cost
    // summary" took the costs page out and left the spend-against-budget
    // chart standing, which reads as a switch that half works. Both switches
    // can now remove it and neither adds a page on its own: `includeCharts`
    // is still the only one here that brings pages with it.
    const spend = options.includeCosts && source.costs && source.costs.byDay.length > 0;
    const weather = source.weather && source.weather.measured > 0;
    if (spend) drafts.push({ kind: "analytics", topic: "spend" });
    if (weather) drafts.push({ kind: "analytics", topic: "weather" });
  }
  drafts.push({ kind: "colophon" });
  return drafts;
}

/**
 * Inserts the blank pages that alignment demands, and nothing more.
 *
 * Since B2027 this is the fallback, not the policy: `solveGaps` has already
 * satisfied every alignment demand it could without paper, and every blank it
 * could not avoid is in the draft list with a warning to its name. Kept here
 * so a draft list that never went through the solver (and the page-count
 * estimate below, which runs before it) still emits a printable book.
 */
function emit(drafts: Draft[]): Draft[] {
  const out: Draft[] = [];
  for (const draft of drafts) {
    const align = "align" in draft ? draft.align : undefined;
    if (align) {
      const wanted: PageSide = align === "recto" ? "right" : "left";
      if (sideOf(out.length + 1) !== wanted) out.push({ kind: "blank" });
    }
    out.push(draft);
  }
  return out;
}

// ---------------------------------------------------------------------------
// The gap solver — B2027
// ---------------------------------------------------------------------------

/**
 * A page that may hop across an obstacle to save a blank leaf — B2027.
 *
 * Everything here falls where it falls: none of it asks for a hand, and none
 * of it is inside a day. A day page and a chapter's run of pages are the two
 * things that never move, because moving either would reorder the trip.
 */
const FLEXIBLE_KINDS = new Set(["intro", "followers", "transport", "costs", "analytics", "colophon"]);

function isFlexible(draft: Draft | undefined): boolean {
  if (!draft) return false;
  // A two-page map is the obstacle, not the thing that hops; a one-page map
  // is just another page of front matter.
  if (draft.kind === "route") return draft.half === "full";
  return FLEXIBLE_KINDS.has(draft.kind);
}

/**
 * The flexible unit containing `i`, as a half-open range.
 *
 * An introduction that runs to three pages is one unit — B1978 let it have as
 * many pages as its words need, and moving the second of them alone would cut
 * a sentence in half. Everything else is one page, the two chart pages
 * included: they are a pair that wants to face, not a unit that travels.
 */
function flexibleUnit(drafts: Draft[], i: number): { start: number; end: number } | null {
  const draft = drafts[i];
  if (!draft || !isFlexible(draft)) return null;
  if (draft.kind !== "intro") return { start: i, end: i };
  let start = i;
  let end = i;
  while (start - 1 >= 0 && drafts[start - 1].kind === "intro") start--;
  while (end + 1 < drafts.length && drafts[end + 1].kind === "intro") end++;
  return { start, end };
}

/** The last page of the block that has to stay together with `at`. */
function blockEnd(drafts: Draft[], at: number): number {
  const draft = drafts[at];
  if (draft.kind === "route" && draft.half === "left" && drafts[at + 1]?.kind === "route") return at + 1;
  return at;
}

/** The date of the last day printed before `at`, whose pages moves 2 and 3 work on. */
function dateBefore(drafts: Draft[], at: number): string | undefined {
  for (let i = at - 1; i >= 0; i--) {
    const draft = drafts[i];
    if (draft.kind === "photos" && draft.date) return draft.date;
    if (draft.kind === "day") return draft.day.date;
  }
  return undefined;
}

/** One photo page as two — the move `expandToMinimum` grows a short book with. */
function splitPhotoPage(group: Extract<Draft, { kind: "photos" }>, spec: BookSpec): Draft[] {
  const half = Math.ceil(group.photos.length / 2);
  return [group.photos.slice(0, half), group.photos.slice(half)].map((photos) => ({
    kind: "photos" as const,
    layout: layoutFor(photos, spec),
    photos,
    date: group.date,
  }));
}

/** Every photograph already on a page, so nothing is printed twice. */
function srcsIn(drafts: Draft[]): Set<string> {
  const srcs = new Set<string>();
  for (const draft of drafts) {
    if (draft.kind === "photos") for (const p of draft.photos) if (p.webSrc) srcs.add(p.webSrc);
    if (draft.kind === "day" && draft.photo?.webSrc) srcs.add(draft.photo.webSrc);
    if (draft.kind === "day" && draft.secondPhoto?.webSrc) srcs.add(draft.secondPhoto.webSrc);
  }
  return srcs;
}

/** A photograph the book left out, and the day it belongs to — move 3's pool. */
type LeftOutPhoto = { photo: BookPhoto; date: string };

/** Why a blank leaf is still there, for the sheet that lists them. */
type BlankReason = "map" | "chapter" | "binding";

type GapSolution = {
  pages: Draft[];
  blanks: { page: number; reason: BlankReason; chapter?: number }[];
  /** `webSrc` of every photograph a gap put back in the book. */
  broughtBack: string[];
};

/**
 * Satisfies every alignment demand with as little paper as possible — B2027.
 *
 * The planner used to insert a blank the moment a draft asked for a side it
 * would not get, which on a trip whose map needs two pages put a white
 * right-hand page 3 between the introduction and the map, and on a four
 * chapter book could put three of them mid-book. The owner's decision of
 * 2026-09-22: a blank only where a printed book would have one anyway, and
 * every one of them explained.
 *
 * Four moves, in order, first one that satisfies the demand:
 *
 * 1. A flexible page hops across the obstacle. Only an odd-length unit can:
 *    moving two pages across leaves the hand of everything after them exactly
 *    as it was.
 * 2. The last day before the gap splits its largest arranged-by-machine photo
 *    page in two — `expandToMinimum`'s own move, confined to that day.
 * 3. That day takes back a photograph the book left out, as a page of its own.
 * 4. A blank, behind the title page or behind a chapter opener, which is where
 *    a printed book puts one — never on the hand the gap fell on, never inside
 *    a day, and never without saying why.
 *
 * Pure: the drafts handed in are not touched.
 */
function solveGaps(drafts: Draft[], spec: BookSpec, leftOut: Map<string, LeftOutPhoto>): GapSolution {
  const out = [...drafts];
  const blanks: GapSolution["blanks"] = [];
  const broughtBack: string[] = [];
  const pool = new Map(leftOut);
  for (const src of srcsIn(out)) pool.delete(src);

  const gap = (): number =>
    out.findIndex((draft, i) => {
      const align = "align" in draft ? draft.align : undefined;
      return Boolean(align) && sideOf(i + 1) !== (align === "recto" ? "right" : "left");
    });

  for (let guard = 0; guard < 200; guard++) {
    const at = gap();
    if (at < 0) break;
    if (moveFlexible(out, at) || splitBefore(out, at, spec) || bringBack(out, at, spec, pool, broughtBack)) {
      continue;
    }
    // Behind the title, or behind the nearest chapter opener: the one place
    // before this gap where a blank verso is the printing convention rather
    // than an accident, and the one place that cannot land inside a day.
    // But never across another aligned block: a blank behind the title with
    // the map spread between them flips the map onto the wrong hand, whose
    // own blank flips it back, for ever. Then the blank goes directly before
    // the obstacle, which is behind the block that came before it.
    let where = at;
    for (let i = at - 1; i >= 0; i--) {
      if (out[i].kind === "title" || out[i].kind === "chapter") {
        where = i + 1;
        break;
      }
      const passed = out[i];
      if ("align" in passed && passed.align) break;
    }
    const obstacle = out[at];
    out.splice(where, 0, { kind: "blank" });
    blanks.push({
      page: where + 1,
      reason: obstacle.kind === "route" ? "map" : obstacle.kind === "chapter" ? "chapter" : "binding",
      ...(obstacle.kind === "chapter" ? { chapter: obstacle.index } : {}),
    });
  }

  pairAnalytics(out);
  return { pages: out, blanks, broughtBack };
}

/** Move 1 — a flexible page hops across the obstacle. */
function moveFlexible(drafts: Draft[], at: number): boolean {
  const end = blockEnd(drafts, at);
  const before = flexibleUnit(drafts, at - 1);
  // Front matter stays front matter: the whole-trip map or the introduction
  // must not hop behind a chapter opener, where it would read as the first
  // page of that chapter. A gap before a chapter is solved from the day
  // side (moves 2 and 3) or with the blank behind the opener, never by
  // demoting a page of the book's front.
  if (before && before.end === at - 1 && drafts[at].kind !== "chapter") {
    const length = before.end - before.start + 1;
    // An even unit changes nothing: the pages after it keep the hand they had.
    if (length % 2 === 1) {
      const unit = drafts.splice(before.start, length);
      drafts.splice(end + 1 - length, 0, ...unit);
      return true;
    }
  }
  const after = flexibleUnit(drafts, end + 1);
  if (after && after.start === end + 1) {
    const length = after.end - after.start + 1;
    if (length % 2 === 1) {
      const unit = drafts.splice(after.start, length);
      drafts.splice(at, 0, ...unit);
      return true;
    }
  }
  return false;
}

/** Move 2 — the last day before the gap gives its biggest photo page a second page. */
function splitBefore(drafts: Draft[], at: number, spec: BookSpec): boolean {
  const date = dateBefore(drafts, at);
  if (!date) return false;
  let best = -1;
  let bestSize = 1;
  for (let i = 0; i < at; i++) {
    const draft = drafts[i];
    // A page somebody arranged by hand is left alone here for the same reason
    // `expandToMinimum` leaves it alone.
    if (draft.kind !== "photos" || draft.date !== date || draft.chosen) continue;
    if (draft.photos.length > bestSize) {
      bestSize = draft.photos.length;
      best = i;
    }
  }
  if (best === -1) return false;
  drafts.splice(best, 1, ...splitPhotoPage(drafts[best] as Extract<Draft, { kind: "photos" }>, spec));
  return true;
}

/** The best of a pool of left-out photographs for a page of its own. */
function bestLeftOut(entries: [string, LeftOutPhoto][]): [string, LeftOutPhoto] | undefined {
  let best: [string, LeftOutPhoto] | undefined;
  let bestScore = -Infinity;
  for (const entry of entries) {
    const score = bigSlotScore(entry[1].photo) ?? -Infinity;
    if (best && score <= bestScore) continue;
    best = entry;
    bestScore = score;
  }
  return best;
}

/** Move 3 — a photograph the book left out comes back rather than a blank going in. */
function bringBack(
  drafts: Draft[],
  at: number,
  spec: BookSpec,
  pool: Map<string, LeftOutPhoto>,
  broughtBack: string[],
): boolean {
  const date = dateBefore(drafts, at);
  if (!date) return false;
  const picked = bestLeftOut([...pool].filter(([, v]) => v.date === date));
  if (!picked) return false;
  drafts.splice(endOfDay(drafts, date, at), 0, {
    kind: "photos",
    layout: layoutFor([picked[1].photo], spec),
    photos: [picked[1].photo],
    date,
  });
  pool.delete(picked[0]);
  broughtBack.push(picked[0]);
  return true;
}

/** Where a day's pages stop, so a page added to it lands inside its own run. */
function endOfDay(drafts: Draft[], date: string, before: number): number {
  for (let i = Math.min(before, drafts.length) - 1; i >= 0; i--) {
    const draft = drafts[i];
    const own = draft.kind === "photos" ? draft.date : draft.kind === "day" ? draft.day.date : undefined;
    if (own === date) return i + 1;
  }
  return before;
}

/**
 * The chart pages are a pair that wants to face each other — B2027.
 *
 * Neither asks for a hand (B1978 took that away, and rightly: it bought
 * rectos with blank leaves), so the fold between them is not a fault and
 * never worth paper. It is worth a hop: if the first lands on a recto, the
 * transport or costs page in front of them crosses over and both halves of
 * the spread are then on one sheet.
 */
function pairAnalytics(drafts: Draft[]): void {
  const first = drafts.findIndex((d) => d.kind === "analytics");
  if (first < 0 || drafts[first + 1]?.kind !== "analytics") return;
  if (sideOf(first + 1) === "left") return;
  const before = drafts[first - 1];
  if (!before || (before.kind !== "transport" && before.kind !== "costs")) return;
  drafts.splice(first + 2, 0, ...drafts.splice(first - 1, 1));
}

/**
 * One more page for the best photograph the book left out — B2027's end
 * padding, which used to be blank leaves and nothing else.
 *
 * Returns a new draft list, or `undefined` when there is nothing left to put
 * back: a trip whose days the book printed in full still ends in paper.
 */
function addLeftOutPage(
  drafts: Draft[],
  spec: BookSpec,
  leftOut: Map<string, LeftOutPhoto>,
): { drafts: Draft[]; src: string } | undefined {
  const printed = srcsIn(drafts);
  const dates = new Set(
    drafts.flatMap((d) => (d.kind === "photos" && d.date ? [d.date] : d.kind === "day" ? [d.day.date] : [])),
  );
  const picked = bestLeftOut(
    [...leftOut].filter(([src, v]) => !printed.has(src) && dates.has(v.date)),
  );
  if (!picked) return undefined;
  const out = [...drafts];
  out.splice(endOfDay(out, picked[1].date, out.length), 0, {
    kind: "photos",
    layout: layoutFor([picked[1].photo], spec),
    photos: [picked[1].photo],
    date: picked[1].date,
  });
  return { drafts: out, src: picked[0] };
}

/**
 * Grows a short book instead of padding it with emptiness.
 *
 * A three-day trip has perhaps a dozen pages of content and a binder that will
 * not take fewer than thirty-two. The wrong answer is twenty blank leaves. The
 * right one is to let the photographs breathe: multi-photo pages are broken up
 * into single-photo pages, largest groups first, until the count is met.
 */
function expandToMinimum(drafts: Draft[], target: number, spec: BookSpec): Draft[] {
  const out = [...drafts];
  let guard = 0;
  while (out.length < target && guard++ < 500) {
    let bestIndex = -1;
    let bestSize = 1;
    out.forEach((d, i) => {
      // Never break apart a page somebody arranged. A short trip needs
      // thirty-two pages and this is how it gets them — by splitting
      // multi-photo pages until there are enough — which would quietly undo a
      // grid the owner chose and leave them pressing the same button again.
      // Padding with blanks is the worse outcome only when nobody has said
      // what they wanted.
      if (d.kind === "photos" && d.chosen) return;
      if (d.kind === "photos" && d.photos.length > bestSize) {
        bestSize = d.photos.length;
        bestIndex = i;
      }
    });
    if (bestIndex === -1) break;
    const group = out[bestIndex] as Extract<Draft, { kind: "photos" }>;
    out.splice(bestIndex, 1, ...splitPhotoPage(group, spec));
  }
  return out;
}

function layoutFor(photos: BookPhoto[], spec: BookSpec): PhotoLayout {
  if (photos.length === 1) {
    if (isPanorama(photos[0])) return "panorama";
    return fillsAFullPage(photos[0], spec) ? "feature" : "single";
  }
  return groupPhotos(photos, spec)[0].layout;
}

/**
 * Whether this photograph is big enough for the size it is printed at.
 *
 * Shared, because a photograph is soft on paper wherever it was placed and a
 * check that only ran on `photos` pages would go quiet the moment a picture
 * moved onto a day's own page — which is exactly what happened when it did.
 * This is the class of fault the whole warning list exists for: invisible on
 * screen, obvious once it is printed.
 */
/**
 * Whether a caption fits the strip of paper reserved for it — B1978.
 *
 * `drawPhoto` prints `CAPTION_MAX_LINES` of it and drops the rest, because a
 * third line would be printed across the photograph under it. That is still
 * what happens; what changed is that the plan now says so, naming the
 * photograph, rather than letting somebody's own words disappear between the
 * composer and the press.
 */
function checkCaption(
  p: PhotoPlacement,
  type: ReturnType<typeof typeScale>,
  warnings: BookWarning[],
): void {
  if (!p.caption || !p.captionBox) return;
  const lines = wrap(p.caption, type.caption, mm(p.captionBox.width));
  if (lines.length <= CAPTION_MAX_LINES) return;
  warnings.push({
    code: "caption-truncated",
    photos: p.photo.webSrc ? [p.photo.webSrc] : [],
    detail:
      `The caption on ${labelOf(p.photo)} needs ${lines.length} lines and the band under it ` +
      `holds ${CAPTION_MAX_LINES}, so it prints "${lines.slice(0, CAPTION_MAX_LINES).join(" ")}…".`,
  });
}

function checkResolution(p: PhotoPlacement, spec: BookSpec, warnings: BookWarning[]): void {
  const need = requiredPixels(p.draw.width, spec.dpi);
  if (p.photo.width >= need) return;
  warnings.push({
    code: "low-resolution",
    photos: p.photo.webSrc ? [p.photo.webSrc] : [],
    detail:
      `${labelOf(p.photo)} is ${p.photo.width}px wide but is printed ` +
      `${p.draw.width.toFixed(0)}mm wide, which needs ${need}px — it will print ` +
      `at about ${p.dpi} DPI.` +
      // Resolution alone reads as "the photograph is small", which sends
      // somebody looking for a bigger one they may already have.
      (p.photo.fallbackReason ? ` This is the web copy: ${p.photo.fallbackReason}.` : ""),
  });
}

// ---------------------------------------------------------------------------
// Materialising a draft into a measured page
// ---------------------------------------------------------------------------

function materialise(
  draft: Draft,
  number: number,
  spec: BookSpec,
  source: BookSource,
  volume: { index: number; of: number },
  warnings: BookWarning[],
  s: BookStrings,
  /**
   * The narrow slice of `BookOptions` this function actually needs — B727
   * and B737's two drawing switches, and B1815's title-photo choices. Named
   * rather than handed the whole options object, so a wider argument does
   * not invite reading more of it here than belongs here.
   */
  marks: {
    figures: boolean;
    vehicles: boolean;
    /** The followers' lines in the colophon — B2037, the same switch as their page. */
    followers: boolean;
    titlePhoto?: string;
    titlePhotos?: readonly string[];
    /** Whether a page this book actually prints draws OSM's parks
     * (`mapPlaces`) or GeoNames'/HydroSHEDS' towns, peaks and rivers
     * (`mapTerrain`) — B2212/B2260. Resolved by the volumes loop from the
     * printed page list, not read verbatim from `options`: a switch that is
     * on but whose only map page got left out of the book earns no credit.
     * The colophon's source-attribution paragraph is conditioned on these,
     * the same way its followers' note is conditioned on `followers`. */
    mapPlaces: boolean;
    mapTerrain: boolean;
  },
): BookPage {
  const side = sideOf(number);
  const type = typeScale(spec);
  const c = contentBoxMm(spec, side);

  switch (draft.kind) {
    case "title": {
      const base = {
        number,
        side,
        kind: "title" as const,
        title: source.trip.title,
        tagline: source.trip.tagline,
        dates: formatDateRange(source.trip.start, source.trip.end, s),
        travellers: source.travellers.join(" & "),
        figures: source.figures,
        volume:
          volume.of > 1
            ? fill(s.volume, { index: String(volume.index), of: String(volume.of) })
            : undefined,
        style: draft.style,
        mapStyle: draft.mapStyle,
        mapPlaces: draft.mapPlaces,
        mapTerrain: draft.mapTerrain,
        // Verbatim, wrapped the introduction page's own way — B2028. Measured
        // here rather than carried on the draft, for the reason `introFit`
        // gives: one function, two callers, no wrapped lines travelling.
        ...(draft.intro ? { intro: titleIntroLines(source.trip, spec, draft.style) ?? [] } : {}),
      };
      // Undressed, whichever photograph is picked below — B1815 sketch
      // quality does not thread `options.focalPoints` this far, so a crop
      // the owner tapped on a day page is not honoured here. Fine for a
      // comparison drawing; would need fixing before any of these shipped.
      const allPhotos = source.days.flatMap((d) => d.photos);
      const bleedSlot: RectMm = {
        x: -spec.bleedMm,
        y: -spec.bleedMm,
        width: spec.size.trimWidthMm + spec.bleedMm * 2,
        height: spec.size.trimHeightMm + spec.bleedMm * 2,
      };
      switch (draft.style) {
        case "magazine":
        case "fullbleed": {
          // The photo fills the whole bleed, but most of it prints under a
          // scrim (see `render.ts`'s `drawQuietStrip`) — a landscape
          // photograph loses less to that crop than a portrait one does.
          const chosen = pickTitlePhoto(
            allPhotos,
            marks.titlePhoto,
            source.trip.cover,
            (p) => orientation(p) === "landscape",
            source.titleCandidates ?? allPhotos,
          );
          if (!chosen) return base;
          const photo = placement(chosen, bleedSlot, "cover");
          checkResolution(photo, spec, warnings);
          return { ...base, photo };
        }
        case "window": {
          // The window is the taller-than-wide shape a portrait or square
          // photograph actually fills, rather than a landscape one stretched
          // and cropped down to it.
          const chosen = pickTitlePhoto(
            allPhotos,
            marks.titlePhoto,
            source.trip.cover,
            (p) => orientation(p) !== "landscape",
            source.titleCandidates ?? allPhotos,
          );
          if (!chosen) return base;
          const slot: RectMm = { x: c.x, y: c.y + c.height * 0.56, width: c.width * 0.6, height: c.height * 0.36 };
          const photo = placement(chosen, slot, "cover");
          checkResolution(photo, spec, warnings);
          return { ...base, photo };
        }
        case "grid": {
          // Confined to the upper part of the content box rather than
          // `placeAll("quad", …)`'s full box — B1815's "title beneath" needs
          // that lower part left for `drawTitleTextBlock`.
          const four = pickTitlePhotos(allPhotos, marks.titlePhotos, source.trip.cover, 4, source.titleCandidates ?? allPhotos);
          if (four.length === 0) return base;
          const gridTop = c.y + c.height * 0.42;
          const gridHeight = c.height * 0.58;
          const w = (c.width - GAP_MM) / 2;
          const h = (gridHeight - GAP_MM) / 2;
          const slots: RectMm[] = [
            { x: c.x, y: gridTop + h + GAP_MM, width: w, height: h },
            { x: c.x + w + GAP_MM, y: gridTop + h + GAP_MM, width: w, height: h },
            { x: c.x, y: gridTop, width: w, height: h },
            { x: c.x + w + GAP_MM, y: gridTop, width: w, height: h },
          ];
          const photos = four.map((photo, i) => placement(photo, slots[i], "cover"));
          for (const p of photos) checkResolution(p, spec, warnings);
          return { ...base, photos };
        }
        case "places": {
          const places: string[] = [];
          for (const p of source.route) {
            if (p.location && places[places.length - 1] !== p.location) places.push(p.location);
          }
          return { ...base, places };
        }
        case "map": {
          const plottable = source.route.filter(isPlottable);
          if (plottable.length === 0) return base;
          const view = routeView(plottable, spec.size.trimWidthMm / spec.size.trimHeightMm, false);
          const points = plottable.map((p) => ({
            location: p.location,
            country: p.country,
            countryCode: p.countryCode,
            lat: p.lat,
            lng: p.lng,
            ...projectEquirectangular(p.lat, p.lng),
          }));
          return { ...base, route: { view, points } };
        }
        case "tone":
        case "journal":
        default:
          return base;
      }
    }

    case "intro": {
      const skip = draft.skipLines ?? 0;
      const fit = introFit(source.trip.intro, spec);
      return {
        number,
        side,
        from: "includeText",
        kind: "intro",
        // The heading belongs to the first page of the introduction; a
        // continuation page carries the same "continued" word a day's own
        // second page does, so neither reads as a second introduction.
        // fernscout-mini: a wedding's dedication page sets its own heading (often none).
        heading: skip > 0 ? s.continuedLabel : source.trip.introHeading ?? s.intro,
        lines: fit.lines.slice(skip, skip + fit.maxLines),
      };
    }

    case "route": {
      // Filtered once, here, rather than only inside `routeView`: `points`
      // below is projected and drawn straight into the PDF path/dots by
      // `drawRoutePage` without going through `routeView` at all, so a stop
      // without coordinates would still reach the page as `NaN` even with the
      // bounding box fixed.
      const plottable = source.route.filter(isPlottable);
      const view =
        draft.half === "full"
          ? routeView(plottable, spec.size.trimWidthMm / spec.size.trimHeightMm, false)
          : // A spread is two trim pages side by side, so its real aspect is
            // twice the page's own — not the hardcoded 2 this called with
            // until B1813 (right for the three square trims, wrong for the
            // 210x280 portrait book, whose spread is 420x280, 1.5:1).
            routeView(plottable, (spec.size.trimWidthMm * 2) / spec.size.trimHeightMm);
      const points = plottable.map((p) => ({
        location: p.location,
        country: p.country,
        countryCode: p.countryCode,
        lat: p.lat,
        lng: p.lng,
        ...projectEquirectangular(p.lat, p.lng),
      }));
      return {
        number,
        side,
        from: "includeMap",
        kind: "route",
        half: draft.half,
        view,
        points,
        caption: `${plottable.length} stops, ${formatDateRange(source.trip.start, source.trip.end, s)}`,
        mapStyle: draft.mapStyle,
        mapPlaces: draft.mapPlaces,
        mapTerrain: draft.mapTerrain,
      };
    }

    case "chapter": {
      const days = draft.chapter.days;
      const photos = days.reduce((n, d) => n + d.photos.length, 0);
      const base = {
        number,
        side,
        from: "includeChapters" as const,
        kind: "chapter" as const,
        label: fill(s.chapter, { index: String(draft.index), of: String(draft.of) }),
        // Clipped at the column — B1978. A country's name is translated now
        // (B1907), and "Vereinigte Arabische Emirate" set at display size is
        // wider than a 140 mm trim.
        country: clipToWidth(draft.chapter.country, type.display, c.width, "bold"),
        countryCode: draft.chapter.countryCode,
        dates: clipToWidth(formatDateRange(days[0].date, days[days.length - 1].date, s), type.caption, c.width),
        // B1979 — this line used to be two English literals, printed as they
        // are into a German or Hungarian book. Clipped at the column — B1978.
        stats: clipToWidth(
          `${fill(days.length === 1 ? s.statDayOne : s.statDayMany, { count: String(days.length) })} · ${fill(
            photos === 1 ? s.statPhotoOne : s.statPhotoMany,
            { count: String(photos) },
          )}`,
          type.caption,
          c.width,
        ),
        // Once per book, not once per country — B749. Three appearances is
        // the most any book makes of them now (here, the title page and the
        // colophon), however many countries it crosses; six identical
        // drawings in a four-country book was the complaint.
        figures: marks.figures && draft.index === 1 ? source.figures : [],
        index: draft.index,
        of: draft.of,
        style: draft.style,
      };
      if (draft.style === "fullbleed") {
        const firstPhoto = days.flatMap((d) => d.photos)[0];
        if (!firstPhoto) return base;
        const bleedSlot: RectMm = {
          x: -spec.bleedMm,
          y: -spec.bleedMm,
          width: spec.size.trimWidthMm + spec.bleedMm * 2,
          height: spec.size.trimHeightMm + spec.bleedMm * 2,
        };
        const photo = placement(firstPhoto, bleedSlot, "cover");
        checkResolution(photo, spec, warnings);
        return { ...base, photo };
      }
      // The stops of this chapter — for the "map" divider, which is made of
      // them, and for the default "stats" divider, whose country outline and
      // route inset are drawn from them (B1979).
      if (draft.style === "map" || draft.style === "stats") {
        // Matched through the same label `chaptersOf` grouped by — B1907. The
        // chapter's name is now the localised one, so comparing a raw route
        // point's `country` against it would drop every stop of a chapter
        // whose name came from its code.
        const plottable = source.route.filter(
          (p) => (countryName(p.countryCode, s.locale) || p.country) === draft.chapter.country && isPlottable(p),
        );
        if (plottable.length === 0) return base;
        const view = routeView(plottable, spec.size.trimWidthMm / spec.size.trimHeightMm, false);
        const points = plottable.map((p) => ({
          location: p.location,
          country: p.country,
          countryCode: p.countryCode,
          lat: p.lat,
          lng: p.lng,
          ...projectEquirectangular(p.lat, p.lng),
        }));
        return { ...base, route: { view, points } };
      }
      return base;
    }

    case "day": {
      const day = draft.day;
      const skip = draft.skipLines ?? 0;
      const hasLeg = Boolean(day.transport);
      // A continuation page (`skip > 0`) says so in its own heading rather
      // than printing the day's date and title again -- B517 -- so this is
      // the title `dayTextBudget` below and `render.ts` will both actually
      // draw, not always `day.title`. Computed here, before the budget
      // calls, so the two cannot disagree about how many lines the heading
      // block wraps to -- B1895.
      const title = skip > 0 ? fill(s.continuedTitle, { title: day.title }) : day.title;
      /**
       * The day's own reading, or nothing — B1978.
       *
       * Out of `source.weather.byDay`, which `lib/weatherStats.ts` built from
       * the days themselves, so this is the same measurement the weather page
       * charts and the site shows. A day the archive could not answer for
       * appears in `byDay` with nothing in it, and then this is `undefined`
       * and the page says nothing rather than guessing.
       */
      const reading = source.weather?.byDay.find((w) => w.date === day.date);
      const dayWeather = weatherLine(reading);
      const weatherWidthMm = dayWeather ? measure(dayWeather, type.caption, "regular") / mm(1) : 0;
      // "bigshort" measures and draws at a larger scale than the rest of
      // the book -- textFormScale is the one number both sides read, so
      // this cannot drift the way the un-scaled preview once did (B1815).
      const scale = textFormScale(draft.textForm);
      const scaledType = scale === 1 ? type : { ...type, body: type.body * scale, caption: type.caption * scale };

      let lines: string[];
      let truncated: boolean;
      let photo: PhotoPlacement | undefined;
      let secondPhoto: PhotoPlacement | undefined;
      let columnSplit: number | undefined;

      if (draft.textForm === "twocolumn" && !draft.photo) {
        /**
         * Two columns of running text on a page with no photograph -- B1815.
         * Halving the column width is what twoColumnDayDrafts measured its
         * page breaks against; this must repeat the same arithmetic rather
         * than trust a stored line count, for the same reason every other
         * text form here re-derives from dayTextBudget/fitDayText instead of
         * carrying pre-wrapped lines on the draft.
         */
        const budget = dayTextBudget(spec, type, false, draft.captions.length, title, hasLeg);
        const halfWidth = (budget.columnWidthMm - TWO_COLUMN_GUTTER_MM) / 2;
        const fit = fitDayText(day.paragraphs, type, halfWidth, budget.availableHeightMm);
        const perPage = Math.max(fit.maxLines * 2, 1);
        lines = fit.lines.slice(skip, skip + perPage);
        columnSplit = Math.min(draft.columnSplit ?? fit.maxLines, lines.length);
        truncated = fit.lines.length > skip + perPage && !draft.continuesOnNextPage;
        photo = undefined;
        if (truncated) {
          warnings.push({
            code: "text-truncated",
            detail: `${day.date} "${day.title}": overflowed even two columns.`,
            date: day.date,
          });
        }
      } else if (draft.textForm === "twocolumn" && draft.photo) {
        /**
         * One column of running text with the day's photograph standing
         * beside it in the other half -- B1815, "maybe add on the right or
         * left a picture instead." Contained within the margins rather than
         * bled, since it now has a full column of type to share the page
         * with rather than sitting under nothing the way the ordinary
         * foot-of-page photo does. `sideBySidePhotoDayDraft` only ever hands
         * this a day that fits one page, so there is no `skip` to honour and
         * no continuation to warn about.
         */
        const budget = dayTextBudget(spec, type, false, draft.captions.length, title, hasLeg);
        const halfWidth = (budget.columnWidthMm - TWO_COLUMN_GUTTER_MM) / 2;
        const fit = fitDayText(day.paragraphs, type, halfWidth, budget.availableHeightMm);
        lines = fit.lines.slice(0, fit.maxLines);
        truncated = false;
        const photoSlot: RectMm = {
          x: c.x + halfWidth + TWO_COLUMN_GUTTER_MM,
          y: c.y,
          width: halfWidth,
          height: c.height,
        };
        photo = placement(draft.photo, photoSlot, "cover");
        checkResolution(photo, spec, warnings);
      } else {
        /**
         * A photograph across the foot of the page, and the words above it.
         *
         * It bleeds off three edges rather than sitting in the content box: the
         * page then reads as one composition instead of a picture parked under
         * some type. The words keep the column they always had, only shorter.
         *
         * `dayTextBudget`'s default 0.52 is the fraction of the trim the
         * photograph takes. Much less and it is a decoration; much more and a
         * day with anything to say gets truncated, which the warning below
         * would then report on every page. Slightly over half reads as a
         * photograph with a caption above it, which is what this page is.
         */
        const budget = dayTextBudget(spec, scaledType, Boolean(draft.photo), draft.captions.length, title, hasLeg);
        const fullSlot = {
          x: -spec.bleedMm,
          y: -spec.bleedMm,
          width: spec.size.trimWidthMm + spec.bleedMm * 2,
          height: budget.photoHeightMm + spec.bleedMm,
        };
        // A short day's second photograph rides beside the first, splitting
        // the same foot slot in two rather than opening a page of its own
        // after a page of white — B2033.
        const halfWidth = (fullSlot.width - GAP_MM) / 2;
        const leftSlot = draft.secondPhoto ? { ...fullSlot, width: halfWidth } : fullSlot;
        const rightSlot = { ...fullSlot, x: fullSlot.x + halfWidth + GAP_MM, width: halfWidth };
        // ponytail: each half runs `keepClearOfTheFoot` on its own resolution,
        // so two photos of different aspect can end up nudged to different
        // heights instead of a shared line; align both to the lower of the
        // two tops if a two-photo foot ever needs to read as one row.
        photo = draft.photo
          ? keepClearOfTheFoot(placement(draft.photo, leftSlot, "cover"), leftSlot, spec.safeMm)
          : undefined;
        if (photo) checkResolution(photo, spec, warnings);
        secondPhoto = draft.secondPhoto
          ? keepClearOfTheFoot(placement(draft.secondPhoto, rightSlot, "cover"), rightSlot, spec.safeMm)
          : undefined;
        if (secondPhoto) checkResolution(secondPhoto, spec, warnings);
        const fit = fitDayText(day.paragraphs, scaledType, budget.columnWidthMm, budget.availableHeightMm);
        lines = fit.lines.slice(skip, skip + fit.maxLines);
        // A page whose overflow already has a continuation page waiting for it
        // -- B517 -- is not truncated: it is exactly as long as it was always
        // going to be. Only the *last* page of a day can honestly say the rest
        // is gone.
        truncated = fit.lines.length > skip + fit.maxLines && !draft.continuesOnNextPage;
        if (truncated) {
          warnings.push({
            code: "text-truncated",
            detail: `${day.date} "${day.title}": ${fit.lines.length - skip} lines written, ${fit.maxLines} fit on the page.`,
            date: day.date,
          });
        }
      }
      if (!photo) {
        for (const cap of draft.captions) {
          if (clipToWidth(cap, type.caption, c.width) === cap) continue;
          warnings.push({
            code: "caption-truncated",
            date: day.date,
            detail: `A caption in ${day.date}'s index is wider than the column and prints clipped: "${cap}".`,
          });
        }
      }
      // Two facing (or near-facing) pages carrying the same date would read
      // as two days that happen to share one, not as one day that ran long,
      // so the date eyebrow is dropped here rather than repeated -- B517.
      return {
        number,
        side,
        kind: "day",
        date: day.date,
        // A continuation page's eyebrow used to be left blank once the date
        // was dropped (see the note above) -- which read as a mistake on the
        // page rather than a signal. `continuedLabel` is the same word that
        // ends the title, so the two lines agree about what this page is.
        dateLabel: skip > 0 ? s.continuedLabel : formatDate(day.date, s),
        title,
        location: clipToWidth(
          [day.location, day.country].filter(Boolean).join(", "),
          type.caption,
          // The weather line shares this baseline, at the other end of it.
          c.width - (dayWeather ? weatherWidthMm + 4 : 0),
        ),
        ...(dayWeather ? { weather: dayWeather } : {}),
        lines,
        truncated,
        // A captioned photograph on the page makes the foot-of-page caption
        // index redundant, and there is no room for it either.
        continued: s.continued,
        // Each clipped to the one line `render.ts` draws for it, here rather
        // than there, so a caption that lost its ending is reported — B1978.
        captions: photo ? [] : draft.captions.map((cap) => clipToWidth(cap, type.caption, c.width)),
        photo,
        ...(secondPhoto ? { secondPhoto } : {}),
        leg: day.transport
          ? {
              mode: day.transport.mode,
              // "Drove . Zion -> Bryce" when both ends were recorded, and just
              // the verb when they were not: an arrow with nothing on one side
              // of it is worse than no arrow.
              text: [
                modeVerb(day.transport.mode, s),
                [day.transport.from, day.transport.to].every(Boolean)
                  ? `${day.transport.from} \u2192 ${day.transport.to}`
                  : "",
              ]
                .filter(Boolean)
                .join("  \u00b7  ")
                // Clipped at the column, like the location above it — a leg
                // naming both ends of a long drive is the one heading line
                // that genuinely runs off a small trim. B1978.
                .slice(0, 400),
            }
          : undefined,
        ...(draft.textForm ? { textForm: draft.textForm } : {}),
        ...(columnSplit !== undefined ? { columnSplit } : {}),
      };
    }

    case "photos": {
      const placements = placeAll(draft.layout, draft.photos, spec, side);
      for (const p of placements) {
        checkResolution(p, spec, warnings);
        checkCaption(p, type, warnings);
      }
      return { number, side, kind: "photos", layout: draft.layout, placements, date: draft.date };
    }

    case "followers": {
      const names = (source.followers ?? []).map((n) => clipToWidth(n, type.body, c.width));
      const note = followersNote(names.length, s);
      const fit = followersLayout(c, note, names, type);
      if (fit.truncated) {
        warnings.push({
          code: "followers-truncated",
          detail: `${names.length} followed; the page names the first ${fit.nameLines.length} lines' worth.`,
        });
      }
      return { number, side, kind: "followers", heading: s.followers, note, names };
    }

    case "transport": {
      const counts = new Map<string, number>();
      for (const day of source.days) {
        if (day.transport) counts.set(day.transport.mode, (counts.get(day.transport.mode) ?? 0) + 1);
      }
      const modes = [...counts.entries()]
        .sort((a, b) => b[1] - a[1])
        .map(([mode, days]) => ({ mode, label: modeCount(mode, days, s), days }));
      const named = source.days.filter((d) => d.transport?.from && d.transport?.to);
      const note =
        named.length > 0
          ? fill(s.transportNote, {
              count: String(named.length),
              from: named[0].transport!.from,
              to: named[named.length - 1].transport!.to,
            })
          : undefined;
      return {
        number,
        side,
        kind: "transport",
        heading: s.transport,
        modes,
        note,
        shapes: transportShapes(c, s.transport, modes, note, type, marks.vehicles, source.days.length),
      };
    }

    case "costs": {
      const costs = source.costs ?? EMPTY_COSTS;
      const labels = {
        total: s.costsTotal,
        before: s.costsBefore,
        onRoad: s.costsOnRoad,
        perDay: s.costsPerDay,
        budgeted: s.costsBudgeted,
        spent: s.costsSpent,
        where: s.costsWhere,
        budgetVsActual: s.costsBudgetVsActual,
        byCountry: s.costsByCountry,
        nights: s.nights,
      };
      return {
        number,
        side,
        from: "includeCosts",
        kind: "costs",
        costs,
        labels,
        heading: s.costs,
        shapes: costsShapes(c, s.costs, costs, labels, moneyIn(costs.baseCurrency), type),
      };
    }

    case "analytics": {
      const heading = draft.topic === "spend" ? s.chartsSpend : s.chartsWeather;
      // The trip's own first and last day, written as the book writes a date.
      // Formatting belongs here rather than in `charts.ts`, which draws.
      const spanOf = (dates: string[]) => ({
        firstLabel: formatDate(dates[0] ?? source.trip.start, s),
        lastLabel: formatDate(dates[dates.length - 1] ?? source.trip.end, s),
      });
      const shapes =
        draft.topic === "spend"
          ? spendPageShapes(
              c,
              {
                heading,
                ...spanOf((source.costs?.byDay ?? []).map((d) => d.date)),
                byDay: source.costs?.byDay ?? [],
                budgetCurve: source.costs?.budgetCurve,
                budgetLabel: s.chartsBudgetLine,
                cumulativeLabel: s.chartsCumulative,
                dailyLabel: s.chartsDaily,
                averageLabel: s.chartsAverage,
              },
              moneyIn(source.costs?.baseCurrency ?? ""),
              type,
            )
          : weatherPageShapes(
              c,
              {
                heading,
                ...spanOf((source.weather?.byDay ?? []).map((d) => d.date)),
                byDay: source.weather?.byDay ?? [],
                avgHigh: source.weather?.avgHigh,
                avgLow: source.weather?.avgLow,
                highLowLabel: s.chartsHighLow,
                rainLabel: s.chartsRain,
                avgHighLabel: s.chartsAvgHigh,
                avgLowLabel: s.chartsAvgLow,
                missingNote:
                  source.weather && source.weather.missing > 0
                    ? fill(s.chartsMissing, { count: String(source.weather.missing) })
                    : undefined,
                credit:
                  source.weather && source.weather.sources.length > 0
                    ? fill(s.chartsSource, { source: source.weather.sources.join(", ") })
                    : undefined,
              },
              type,
            );
      return { number, side, from: "includeCharts", kind: "analytics", topic: draft.topic, heading, shapes };
    }

    case "colophon": {
      // B2260 — a source is credited only when a page this book actually
      // prints draws from it, not merely because the switch is on: `marks`
      // here already carries `osmOn`/`terrainOn` resolved from the printed
      // page list (see the volumes loop below), not the raw options a
      // route/title page might have been left out of entirely.
      const mapCreditGates = {
        osm: marks.mapPlaces,
        places: marks.mapPlaces || marks.mapTerrain,
        rivers: marks.mapTerrain,
      };
      return {
        number,
        side,
        kind: "colophon",
        figures: source.figures,
        heading: s.colophon,
        mapCreditGates,
        // `elevationRegions: null` — nothing here yet knows whether relief
        // was actually fetched; `applyElevationCredit` rebuilds this once
        // the pre-pass says so.
        mapCredit: mapCreditLine(s, { ...mapCreditGates, elevationRegions: null }, source.mapCreditUrl),
        lines: [
          source.trip.title,
          formatDateRange(source.trip.start, source.trip.end, s),
          "",
          source.travellers.length > 0
        ? fill(s.colophonBy, { names: source.travellers.join(" & ") })
        : s.colophonByNobody,
          source.siteUrl ? fill(s.colophonPublished, { url: source.siteUrl }) : "",
          "",
          fill(s.colophonMade, { date: formatDate(source.madeOn, s) }),
          // The trim size, which is what a colophon conventionally names. The
          // bleed and the DPI target used to be here too — a print
          // technician's readout, in English whatever the book's language,
          // on a page somebody's family reads. B547.
          // In the book's own language — B1979. `spec.size.name` is the
          // English the composer and the printer trade in.
          `${s.sizes[spec.size.id] ?? spec.size.name}.`,
          // The people who followed from home, when there are too few for a
          // page of their own — B2036. The same sentence the page would have
          // carried, then the names as the page sets them.
          ...(marks.followers && source.followers && source.followers.length > 0 && source.followers.length < FOLLOWERS_PAGE_MIN
            ? ["", followersNote(source.followers.length, s), source.followers.join("  \u00b7  ")]
            : []),
        ]
          .filter((l, i, all) => !(l === "" && all[i - 1] === ""))
          // B1978 — the colophon's lines are drawn unwrapped. A journal's own
          // URL and a byline of four names are both longer than the smallest
          // trim's column. `mapCredit` above is exempt — B2260 — it wraps
          // instead (`render.ts`/`preview.ts`), so it is never truncated.
          .map((l) => clipToWidth(l, type.body, c.width)),
      };
    }

    case "blank":
      return { number, side, kind: "blank" };
  }
}

// ---------------------------------------------------------------------------
// The route map, in the same equirectangular space as lib/worldLand.json
// ---------------------------------------------------------------------------

function projectEquirectangular(lat: number, lng: number): { x: number; y: number } {
  return {
    x: ((lng + 180) / 360) * MAP_SPACE.width,
    y: ((90 - lat) / 180) * MAP_SPACE.height,
  };
}

/**
 * The window on the world that this trip needs, as a 2:1 rectangle so that the
 * spread it is drawn across is not distorted.
 *
 * `isPlottable` is imported rather than reimplemented (B269): a stop whose
 * `lat`/`lng` is not a finite number — a day written without coordinates,
 * same as everywhere else in the app — took the whole bounding box to `NaN`
 * here for the same reason it did in `lib/mapFrame.ts`'s `frameRoute` before
 * B265: `Math.min`/`Math.max` over a `NaN` is `NaN`.
 *
 * This is a second, independent implementation of that bounding-box maths
 * rather than a caller of `frameRoute`, and deliberately so — not an oversight
 * left for later:
 *
 *  - `frameRoute`'s frame corrects x by `cos(latitude)` so a unit means the
 *    same ground distance on both axes (see that file). This map's window is
 *    culled and projected in the *same, uncorrected* equirectangular space as
 *    the baked land paths in `lib/worldLand.json` (`MAP_SPACE`, matching
 *    `mapProjector`'s `view.x/y/width/height`) — applying `lngScale` here
 *    would shift every coastline and marker out of registration with the
 *    window `mapProjector`/`drawRoutePage` cull against.
 *  - The shape is fixed at exactly 2:1, because a book spread is two trim
 *    widths across one trim height; `frameRoute`'s `TARGET_ASPECT` (1.6) is
 *    chosen for a browser layout, an unrelated constraint.
 *  - The padding floor here (30/15 "map units") is sized against the *print*
 *    frame directly; `frameRoute`'s floor is a real distance
 *    (`MIN_SPAN_KM` via `KM_PER_UNIT`), which is only a meaningful unit once
 *    `lngScale` has been applied — the same correction the first point says
 *    cannot be introduced here.
 *
 * Consolidating would mean either rewriting `mapProjector` and the renderer's
 * window-culling to work in a latitude-corrected space, or having `frameRoute`
 * grow an uncorrected mode — both bigger than the NaN hole this task closes.
 */
/**
 * The fraction of a spread's width the fold makes hard to read (B518).
 *
 * `mapProjector` puts `view`'s horizontal midpoint on the spine, so this
 * fraction of `view.width`, centred there, is the band a stop should not
 * fall in. `routeView` has no `BookSpec` to ask for the real gutter, so this
 * is sized against the default one instead (`paid/photobook/lib/photobook/spec.ts`): a
 * 16mm gutter on each of two 210mm pages is 32mm of a 420mm spread, about
 * 8% — close enough for the other sizes on offer, and a constant here keeps
 * `routeView` pure.
 */
const FOLD_BAND_FRACTION = 0.08;

/**
 * The horizontal centre `routeView` should use instead of the frame's own
 * midpoint, so the fold's band (`FOLD_BAND_FRACTION` of `width`, which does
 * not change) costs the route less.
 *
 * Shifts rather than widens (B518): looks for the gap between two stops, or
 * between a stop and empty space beyond the rest, that is nearest the
 * middle and wide enough to hold the band whole, and puts the band there.
 * Never moves far enough to let a stop reach the frame's own edge — that
 * would break `routeView`'s contract that every stop stays inside `view`.
 *
 * A shift is only worth taking if it is actually better, so every candidate
 * is scored — first by how many stops still fall in the band, then by how
 * many times the route (in travel order, which is what `xs` is passed in)
 * crosses it — and the frame's own untouched midpoint is scored the same
 * way and kept unless some candidate beats it outright. On `parks-2025`
 * (B518) every gap on offer left a stop in the band and doubled the
 * crossings over doing nothing, which is what made the first version of
 * this function a regression rather than a fix: it shifted whenever a gap
 * existed, without checking the shift was an improvement. Ties keep the
 * untouched midpoint — a frame centred on the journey is worth giving up
 * only for a real gain.
 *
 * A perfectly clear band is not reachable for every route this way: with
 * the band at 8% of the frame, a sufficiently spread-out or evenly-covered
 * route has no gap wide enough anywhere near the middle, and the honest
 * result is "no worse than the fold got no consideration at all", not "the
 * gutter is always empty".
 */
function centreAwayFromFold(xs: number[], x: number, width: number): number {
  const cx0 = x + width / 2;
  const band = width * FOLD_BAND_FRACTION;
  const half = band / 2;
  const sorted = [...xs].sort((a, b) => a - b);
  const minX = sorted[0];
  const maxX = sorted[sorted.length - 1];

  // How far the centre can move before a stop would reach the frame's edge.
  const eps = Math.max(width * 1e-9, 1e-9);
  let lo = maxX - width / 2 + eps;
  let hi = minX + width / 2 - eps;

  /**
   * ...and how far it may move before the cure is worse than the disease.
   *
   * Those two bounds alone let the frame slide until a stop touches the
   * *edge*, which for a route much narrower than the frame means the winning
   * candidate is "put the fold beyond every stop" — and that lands the whole
   * journey on one page with the facing page showing nothing but graticule.
   * A blank page is a worse outcome than a stop near the gutter, and it is
   * what the Alps spread actually printed.
   *
   * So the frame's centre may wander at most a sixth of its width from the
   * route's own centre. That is room to slide the fold out of a gap, and not
   * room to abandon half the spread. (The centre itself is not read here —
   * the bounds below carry the constraint — B1979.)
   */

  /**
   * The fold must stay *within* the journey, so both pages carry some of it.
   *
   * Without this the bounds above let the frame slide until a stop reaches
   * the frame's edge, and for a route far narrower than its frame — which
   * forcing the spread's 2:1 shape makes common, since a tall compact journey
   * gets a frame many times its own width — the best-scoring candidate is
   * "put the fold beyond the last stop". Four passes in the Alps printed
   * wholly on the right-hand page with a blank sheet of graticule facing it.
   * A blank page is a worse fault than a stop near the gutter.
   *
   * A single stop is the exception and keeps the older, wider licence: it
   * cannot straddle anything, so nudging it off the fold is the only thing
   * that can be done for it, and it empties no page by moving.
   */
  if (maxX > minX) {
    lo = Math.max(lo, minX);
    hi = Math.min(hi, maxX);
  }

  const inBand = (c: number) => sorted.filter((v) => Math.abs(v - c) < half).length;
  const crossings = (c: number) => {
    let count = 0;
    let side: boolean | undefined;
    for (const v of xs) {
      const thisSide = v < c;
      if (side !== undefined && thisSide !== side) count++;
      side = thisSide;
    }
    return count;
  };
  const score = (c: number): [number, number] => [inBand(c), crossings(c)];
  const better = (a: [number, number], b: [number, number]) => a[0] < b[0] || (a[0] === b[0] && a[1] < b[1]);

  let best = cx0;
  let bestScore = score(cx0);
  if (lo <= hi) {
    // A hair past the band's edge, so a candidate that just clears a stop
    // does so with room rather than landing it exactly on the line.
    const candidates = [minX - half - eps, maxX + half + eps];
    for (let i = 1; i < sorted.length; i++) {
      if (sorted[i] - sorted[i - 1] >= band) candidates.push((sorted[i] + sorted[i - 1]) / 2);
    }
    for (const raw of candidates) {
      const c = Math.max(lo, Math.min(hi, raw));
      const s = score(c);
      if (better(s, bestScore)) {
        best = c;
        bestScore = s;
      }
    }
  }
  return best;
}

/**
 * Whether a route's own padded shape sits closer, in log space, to one trim
 * page's own aspect than to a two-page spread's (`pageAspect * 2`) — B1000.
 *
 * A compact, north-south journey cannot fill a forced 2:1 spread: the frame
 * has to widen sideways to reach it, and the route ends up occupying a
 * fraction of the spread's width however it is placed. A single page whose
 * own aspect is already close to the route's needs far less padding to fill.
 *
 * Duplicates `routeView`'s padding arithmetic rather than sharing it — the
 * two need the same numbers, not the same control flow, and `routeView` is
 * deliberately kept free of `BookSpec` (see its own comment).
 */
export function routeFitsOnePage(route: RoutePoint[], pageAspect: number): boolean {
  const plottable = route.filter(isPlottable);
  if (plottable.length === 0) return false;
  const points = plottable.map((p) => projectEquirectangular(p.lat, p.lng));
  const minX = Math.min(...points.map((p) => p.x));
  const maxX = Math.max(...points.map((p) => p.x));
  const minY = Math.min(...points.map((p) => p.y));
  const maxY = Math.max(...points.map((p) => p.y));
  const padX = Math.max((maxX - minX) * 0.15, 1.2);
  const padY = Math.max((maxY - minY) * 0.15, 0.8);
  const raw = (maxX - minX + padX * 2) / (maxY - minY + padY * 2);
  const spreadAspect = pageAspect * 2;
  return Math.abs(Math.log(raw / pageAspect)) < Math.abs(Math.log(raw / spreadAspect));
}

export function routeView(route: RoutePoint[], targetAspect = 2, hasFold = true): RouteView {
  const plottable = route.filter(isPlottable);
  if (plottable.length === 0) {
    return { x: 0, y: 0, width: MAP_SPACE.width, height: MAP_SPACE.height };
  }
  const points = plottable.map((p) => projectEquirectangular(p.lat, p.lng));
  const minX = Math.min(...points.map((p) => p.x));
  const maxX = Math.max(...points.map((p) => p.x));
  const minY = Math.min(...points.map((p) => p.y));
  const maxY = Math.max(...points.map((p) => p.y));

  /**
   * Enough margin to sit in a place, and no more.
   *
   * This used to be 35% of the span or 30 units, whichever was larger. The
   * floor is what did the damage: `MAP_SPACE` is 1000 units for 360°, so 30
   * units is about eleven degrees of longitude *on each side*. A fortnight's
   * driving across Utah spans about twelve degrees, so the route was given a
   * frame three times its own width and printed as a squiggle in one corner
   * of a two-page spread — with the whole American west around it for
   * company.
   *
   * 15% and a floor of 6 units (a bit over two degrees) keeps a coastline in
   * view without letting the frame run away from the journey.
   *
   * The floor was still far too large for a *compact* trip, which is the
   * common case rather than the exception. Four days round the Alps spans
   * about 0.6 degrees of longitude — under two map units — so a 6-unit floor
   * gave it a frame twelve times its own width and printed the route as a
   * thumbnail-sized squiggle on an otherwise empty two-page spread. The floor
   * now only rescues a degenerate span (one stop, or several at one place):
   * 1.2 units is a little under half a degree, so a single-place trip still
   * gets a frame about a hundred kilometres across rather than a point.
   */
  const padX = Math.max((maxX - minX) * 0.15, 1.2);
  const padY = Math.max((maxY - minY) * 0.15, 0.8);
  let x = minX - padX;
  let y = minY - padY;
  let width = maxX - minX + padX * 2;
  let height = maxY - minY + padY * 2;

  // Force the target aspect — 2:1 for a spread, or one page's own aspect
  // when `routeFitsOnePage` chose a single page instead (B1000).
  if (width / height > targetAspect) {
    const wanted = width / targetAspect;
    y -= (wanted - height) / 2;
    height = wanted;
  } else {
    const wanted = height * targetAspect;
    x -= (wanted - width) / 2;
    width = wanted;
  }

  // Slide the frame so the fold — the spine `mapProjector` puts at this
  // frame's horizontal midpoint — lands off the route rather than on it.
  // A single unpaired page (B1000) has no fold to dodge.
  if (hasFold) {
    x = centreAwayFromFold(points.map((p) => p.x), x, width) - width / 2;
  }

  return { x, y, width, height };
}

/**
 * Maps the equirectangular map space onto one half of a two-page spread.
 *
 * Shared by the PDF renderer and the web preview so that both draw the same
 * map — the preview exists to catch mistakes, which it cannot do if it is
 * projecting the world differently.
 *
 * The window is fitted with a cover rather than a contain, so no white band
 * appears when the trip's shape and the page's shape disagree. Both halves use
 * one transform, so the coastline runs across the gutter without a step.
 *
 * Returns trim-relative millimetres, y upwards, like every other rectangle in
 * this file.
 */
export function mapProjector(view: RouteView, spec: BookSpec, half: "left" | "right" | "full") {
  // A `"full"` page (B1000) is not half of anything — it is the whole spread
  // width in itself, unpaired, so `spreadWidth` here is one trim page's own
  // width rather than two.
  const spreadWidth = half === "full" ? spec.size.trimWidthMm : spec.size.trimWidthMm * 2;
  const spreadHeight = spec.size.trimHeightMm;
  const scale = Math.max(spreadWidth / view.width, spreadHeight / view.height);
  const cx = view.x + view.width / 2;
  const cy = view.y + view.height / 2;
  const offsetX = half === "right" ? spec.size.trimWidthMm : 0;

  /** The slice of map space this page shows, for culling coastlines. */
  const halfWidthMap = spec.size.trimWidthMm / scale;
  const window = {
    x: half === "right" ? cx : cx - halfWidthMap,
    y: cy - spreadHeight / 2 / scale,
    width: halfWidthMap,
    height: spreadHeight / scale,
  };

  return {
    scale,
    window,
    project: (mx: number, my: number): [number, number] => [
      spreadWidth / 2 + (mx - cx) * scale - offsetX,
      spreadHeight / 2 - (my - cy) * scale,
    ],
  };
}

/**
 * The part of a page a route map is allowed to fill: bleed on the outer
 * edges, hard up against the spine on the inner one.
 *
 * A `"full"` page (B1000) is not paired with a facing half, so there is no
 * spine to hold back from — bleed runs on all four edges, like any other
 * standalone page.
 */
export function mapClipMm(spec: BookSpec, half: "left" | "right" | "full"): RectMm {
  if (half === "full") return bleedBoxMm(spec);
  return {
    x: half === "left" ? -spec.bleedMm : 0,
    y: -spec.bleedMm,
    width: spec.size.trimWidthMm + spec.bleedMm,
    height: spec.size.trimHeightMm + spec.bleedMm * 2,
  };
}

/** A stop already projected onto the page, in whatever unit the caller draws
 * in — see `routeLabelPlacements`. */
export type ProjectedStop = { location: string; x: number; y: number };

/**
 * Keeps only the first stop of each distinct name, for *labelling* only —
 * every stop still gets its own dot, drawn from the caller's own unfiltered
 * list; this is only ever handed to the label-placement functions below.
 *
 * Named "consecutive" in the ticket that asked for this, on the assumption
 * that a repeat is always a neighbour in travel order — `routeFor`'s source
 * merges consecutive *days* at the same place only sometimes, so a day kept
 * as its own stop without naming anywhere new can sit right next to an
 * identically-named one. Reading a real example journal this was filed
 * against found a different shape of the same fault: two stops sharing a
 * name several stops apart in the itinerary — an out-and-back, revisiting
 * the same place — which still land beside each other *on the page* because
 * the printed frame does not care about travel order. A same-name check tied
 * to array position would have missed that one, so this drops every repeat
 * of a name, wherever in the list it falls, not only an immediate
 * neighbour — the same instinct as `routeLabelPlacements` comparing a stop
 * to only the *previous* one in travel order (B1813's first fault) rather
 * than to everything already placed.
 */
function dedupeConsecutiveStops<T extends { location: string }>(points: readonly T[]): T[] {
  const out: T[] = [];
  const seen = new Set<string>();
  for (const p of points) {
    if (seen.has(p.location)) continue;
    seen.add(p.location);
    out.push(p);
  }
  return out;
}

/** One stop's name, placed — see `routeLabelPlacements`. */
export type RouteLabelPlacement = { location: string; x: number; y: number; anchorX: number };

/**
 * Which stops on a route spread get a name, and which side of the dot it goes
 * on. B519.
 *
 * Every dot is drawn; only some are labelled, because on a long trip the
 * names simply overlap. A stop is skipped when its dot falls outside this
 * page's own content box — both halves draw every stop, but only the page a
 * dot actually lands on names it, or a label prints half on each side of the
 * fold — and when it is closer than `minGap` to the last labelled stop,
 * unless it is the route's final stop.
 *
 * A name goes to the right of its dot, to the left if it will not fit there,
 * and is pushed back inside the margin if it fits on neither: bounded by
 * `leftEdge`/`rightEdge`, which already carry the gutter on the correct side
 * for this page.
 *
 * Unit-agnostic on purpose: pass `leftEdge`, `rightEdge`, `gap`, `minGap` and
 * `widthOf`'s return value all in the same unit the caller already draws
 * in — PDF points for the renderer, millimetres for the preview — and the
 * same decisions come out both times. `render.ts`'s `drawRoutePage` and
 * `preview.ts`'s `routeSvg` each called this rule out by hand until B552;
 * `mapProjector` and `graticuleStep` were already shared and this one was not,
 * which is exactly the shape B519 and B518 both found drifting.
 *
 * `ownerEdges`, when given, decides *whether a stop belongs to this page* —
 * normally the page's own trim, so every stop belongs to exactly one of the
 * two facing pages. Without it that question was asked with `leftEdge`/
 * `rightEdge` themselves, which are the *safe* content box and stop short of
 * the gutter on the spine side — so a stop whose dot fell inside the gutter
 * band (B518's `FOLD_BAND_FRACTION`, wider than the gap between some stops)
 * belonged to neither page's content box and was never labelled at all
 * (B1000). The label itself still only ever anchors inside `leftEdge`/
 * `rightEdge`, via the existing clamp below — this only decides which page
 * claims the stop, not where its name is allowed to sit.
 */
export function routeLabelPlacements(
  points: readonly ProjectedStop[],
  leftEdge: number,
  rightEdge: number,
  gap: number,
  minGap: number,
  widthOf: (location: string) => number,
  ownerEdges?: { left: number; right: number },
): RouteLabelPlacement[] {
  const ownerLeft = ownerEdges?.left ?? leftEdge;
  const ownerRight = ownerEdges?.right ?? rightEdge;
  const deduped = dedupeConsecutiveStops(points);
  const out: RouteLabelPlacement[] = [];
  let lastLabel: { x: number; y: number } | null = null;
  deduped.forEach((p, i) => {
    if (p.x < ownerLeft || p.x > ownerRight) return;
    const far = !lastLabel || Math.hypot(p.x - lastLabel.x, p.y - lastLabel.y) > minGap;
    if (!far && i !== deduped.length - 1) return;
    const width = widthOf(p.location);
    // A stop `ownerEdges` claims from inside the gutter band sits outside
    // `leftEdge`/`rightEdge` itself — the "left of the dot" branch below
    // otherwise assumed the dot was already in the safe box, so a label
    // placed just left of a dot that is not would still poke past
    // `rightEdge`. Doing the left/right arithmetic from the clamped position
    // keeps every label inside the safe box regardless of where its own dot
    // actually is (B1000).
    const px = Math.min(Math.max(p.x, leftEdge), rightEdge);
    const right = px + gap;
    const left = px - gap - width;
    const anchorX =
      right + width <= rightEdge
        ? right
        : left >= leftEdge
          ? left
          : Math.min(Math.max(right, leftEdge), rightEdge - width);
    out.push({ location: p.location, x: p.x, y: p.y, anchorX });
    lastLabel = { x: p.x, y: p.y };
  });
  return out;
}

// ---------------------------------------------------------------------------
// Sketch-quality route map variants — B1813.
//
// Everything above this line is `"auto"`, today's map, and stays exactly as
// it was so every existing test and printed book is unchanged. Everything
// below is only reached when `BookOptions.mapStyle` names one of the new
// styles, and is pure geometry — no PdfBuilder, no PDF operators — for the
// same reason the rest of this file is: `render.ts` owns ink, this owns
// layout, and a projection choice is layout.
// ---------------------------------------------------------------------------

/** A leg longer than this is a flight, not a day's drive. Used only to tell
 *  a transit hop at either end from a real last stop that happens to be far
 *  from the one before it — Shanghai after a week of Taiwan hops, 2026-09-22.
 *  Bachenbülach→Bangkok is 9 000 km; Taipei→Shanghai is 700. */
const TRANSIT_LEG_KM = 2000;

/**
 * Drops the flight in and out from *framing*, without dropping the stops
 * themselves from the map.
 *
 * Framing on the whole route puts the transit legs across the page and
 * squeezes the trip actually taken into a corner — learned by drawing it, in
 * B1813's research. A leg more than about six times the median leg in a route
 * is almost always the flight rather than the journey; Polarsteps drops it on
 * the same reasoning. Only ever drops an *endpoint* — the first or last stop —
 * because an interior leg that long is a real long drive or a real long
 * crossing, not a transit hop, and never drops both ends of a three-stop
 * route down to one.
 *
 * A ratio alone flagged a real last stop as a transit hop: Asia 2018's
 * Shanghai sits 700 km past a week of short Taiwan hops, so it is a huge
 * ratio jump but still a day the trip actually had (B2034). `TRANSIT_LEG_KM`
 * adds an absolute floor — only a leg that is *also* at least 2 000 km is
 * ever dropped, which still drops Bachenbülach→Bangkok (~9 000 km) on
 * Thailand 2025 but keeps Shanghai. If the owner later wants "no photos"
 * instead of a distance, this is the one line to change: replace
 * `km(i) > TRANSIT_LEG_KM` with a check on a `mediaCount` carried through
 * `RoutePoint`.
 */
export function excludeLongLegs<T extends { lat: number; lng: number }>(points: readonly T[]): T[] {
  if (points.length < 3) return [...points];
  const projected = points.map((p) => projectEquirectangular(p.lat, p.lng));
  const legs = projected.slice(1).map((p, i) => Math.hypot(p.x - projected[i].x, p.y - projected[i].y));
  const sorted = [...legs].sort((a, b) => a - b);
  // With exactly two legs (a three-stop route) `sorted[Math.floor(n/2)]`
  // picks the *longer* of the two as its own "median", so
  // `threshold = median * 6` could never be smaller than the very leg it was
  // judging — a three-stop route could never drop an endpoint no matter how
  // extreme the ratio. Special-cased rather than folded into the general
  // formula so every route with three or more legs keeps its threshold
  // untouched (B2034).
  const median = sorted.length === 2 ? sorted[0] : sorted[Math.floor(sorted.length / 2)];
  if (!(median > 0)) return [...points];
  const threshold = median * 6;
  const km = (i: number) => distanceKm(points[i].lat, points[i].lng, points[i + 1].lat, points[i + 1].lng);
  const drop = new Set<number>();
  if (legs[0] > threshold && km(0) > TRANSIT_LEG_KM) drop.add(0);
  const last = legs.length - 1;
  if (legs[last] > threshold && km(last) > TRANSIT_LEG_KM) drop.add(points.length - 1);
  return points.filter((_, i) => !drop.has(i));
}

/**
 * A projection chosen for the route's own shape, per B1813's research.
 *
 * Conic equal-area for a route that runs mostly east-west — it keeps
 * parallels straight and true along the belt the journey actually spans,
 * which is what a conic projection is for. Azimuthal equal-area, centred on
 * the route, for everything else: a compact trip, a north-south one, or one
 * with no strong east-west grain. Both are area-true, which matters more here
 * than shape: a filled country should not appear to grow or shrink as the
 * frame changes.
 *
 * Returned at `scale(1).translate([0, 0])` — an un-fitted projection, meant to
 * be handed to `fitGeoProjection`, which is the step that actually places it
 * on a page.
 */
export function chooseGeoProjection(points: readonly { lat: number; lng: number }[]): GeoProjection {
  const lats = points.map((p) => p.lat);
  const lngs = points.map((p) => p.lng);
  const minLat = Math.min(...lats);
  const maxLat = Math.max(...lats);
  const minLng = Math.min(...lngs);
  const maxLng = Math.max(...lngs);
  const centerLat = (minLat + maxLat) / 2;
  const centerLng = (minLng + maxLng) / 2;
  const lngSpan = maxLng - minLng;
  const latSpan = maxLat - minLat;
  const eastWest = lngSpan > latSpan * 1.6 && lngSpan > 3;
  const projection = eastWest
    ? geoConicEqualArea()
        .parallels([minLat, maxLat])
        .rotate([-centerLng, 0])
        .center([0, centerLat])
    : geoAzimuthalEqualArea().rotate([-centerLng, -centerLat]);
  return projection.scale(1).translate([0, 0]);
}

/** A `chooseGeoProjection` fitted onto one page's map box. */
export type GeoFit = {
  /** Degrees in, trim-relative millimetres out — y upwards, like every other
   * coordinate in this file. Null only when the projection itself rejects the
   * point (behind the horizon of an azimuthal projection, which a route's own
   * stops never are once centred on their own bounding box). */
  project: (lat: number, lng: number) => [number, number] | null;
  /**
   * The exact inverse of `project` — B2217, for the relief layer, which has
   * to ask "what ground is under this printed pixel" rather than "where does
   * this ground print". Built from the same `scale`/`translate`/`cx`/`cy`
   * this fit already computed for `project`, so the two can never disagree
   * about where the frame sits — a second, independently-derived fit box
   * would be exactly the drift this whole file exists to prevent. Null off
   * the projection's own horizon, the same case `project` reports as null.
   */
  invert: (mmX: number, mmY: number) => [number, number] | null;
};

/**
 * Fits an un-fitted `chooseGeoProjection` result onto a page box, framed on
 * `frameLatLng` — normally the route with `excludeLongLegs` already applied,
 * or a country's own outline for the "countries" style.
 *
 * Contain, not cover: unlike `mapProjector`'s spread fit, nothing here is
 * required to fill the whole page, so the frame is never cropped away from
 * what was computed — B1813's second fault. 15% padding on each side, the
 * same fraction `routeView` already uses.
 */
export function fitGeoProjection(
  projection: GeoProjection,
  frameLatLng: readonly { lat: number; lng: number }[],
  box: { x: number; y: number; width: number; height: number },
): GeoFit {
  const projected = frameLatLng
    .map((p) => projection([p.lng, p.lat]))
    .filter((p): p is [number, number] => p !== null);
  if (projected.length === 0) {
    const cx = box.x + box.width / 2;
    const cy = box.y + box.height / 2;
    return { project: () => [cx, cy], invert: () => null };
  }
  const xs = projected.map((p) => p[0]);
  const ys = projected.map((p) => p[1]);
  const minX = Math.min(...xs);
  const maxX = Math.max(...xs);
  const minY = Math.min(...ys);
  const maxY = Math.max(...ys);
  const spanX = Math.max(maxX - minX, 1e-6);
  const spanY = Math.max(maxY - minY, 1e-6);
  // 12% on each side, not 15% — B1813's third reported defect was a compact,
  // inland trip still reading as mostly empty page even with figure-ground
  // and the basemap layers added, and the padding here was part of why: a
  // tighter frame is the other lever besides drawing more under it, and it
  // costs nothing the route needs (a stop right at the edge is still a
  // stop, not a stop half off the page).
  const paddedW = spanX * 1.24;
  const paddedH = spanY * 1.24;
  const scale = Math.min(box.width / paddedW, box.height / paddedH);
  const cx = (minX + maxX) / 2;
  const cy = (minY + maxY) / 2;
  const boxCx = box.x + box.width / 2;
  const boxCy = box.y + box.height / 2;
  return {
    project: (lat, lng) => {
      const p = projection([lng, lat]);
      if (!p) return null;
      return [boxCx + (p[0] - cx) * scale, boxCy - (p[1] - cy) * scale];
    },
    invert: (mmX, mmY) => {
      const px = cx + (mmX - boxCx) / scale;
      const py = cy - (mmY - boxCy) / scale;
      const inv = projection.invert([px, py]);
      if (!inv) return null;
      const [lng, lat] = inv;
      return [lat, lng];
    },
  };
}

/** One stop's name, placed by `routeLabelPlacementsV2` — B1813. */
export type RouteLabelPlacementV2 = {
  location: string;
  /** The dot's own position. */
  x: number;
  y: number;
  /** Where the text is drawn — its left edge, and its baseline. */
  anchorX: number;
  anchorY: number;
  align: "left" | "right";
  /** Whether the label sits away from its dot and needs a connecting line —
   * only true once the adjacent, level positions on both sides collided with
   * an already-placed label. */
  leader: boolean;
};

/**
 * The label-collision rule the "closeup" family uses instead of
 * `routeLabelPlacements`, which only ever compares a stop to the previous one
 * in travel order (B1813) — so a loop, an out-and-back, or a region revisited
 * prints two names on top of each other the moment they land near each other
 * on the page despite being far apart in the itinerary.
 *
 * This compares every candidate position against every label already placed,
 * anywhere on the page, not just the last one. For each stop, in order: try
 * beside the dot, right then left; if both collide, try again further out
 * with a small vertical offset either way — a short leader line back to the
 * dot; if every candidate still collides, or none fits inside `box`, the
 * label is dropped rather than drawn on top of another one.
 *
 * Left unshared with `preview.ts`'s `routeSvg` for now: the web preview keeps
 * drawing today's map for every style. See the B1813 sketch-variants report
 * for what that means for parity.
 */
export function routeLabelPlacementsV2(
  points: readonly ProjectedStop[],
  box: { left: number; right: number; top: number; bottom: number },
  gap: number,
  widthOf: (location: string) => number,
  lineHeight: number,
  /**
   * Rectangles already spoken for before this call places a single label —
   * B2049. The map-detail toggles place town names against the same box a
   * route's own stop labels already occupy, and this is how a town name is
   * kept from landing on a stop's: the stop labels are placed first, and
   * their rects are handed back in here as ground already taken.
   */
  seed: readonly { left: number; right: number; top: number; bottom: number }[] = [],
): RouteLabelPlacementV2[] {
  type Rect = { left: number; right: number; top: number; bottom: number };
  const overlaps = (a: Rect, b: Rect) =>
    a.left < b.right && a.right > b.left && a.bottom < b.top && a.top > b.bottom;
  const placed: Rect[] = [...seed];
  const out: RouteLabelPlacementV2[] = [];
  const halfH = lineHeight / 2;

  for (const p of dedupeConsecutiveStops(points)) {
    const w = widthOf(p.location);
    let chosen: { anchorX: number; anchorY: number; align: "left" | "right"; leader: boolean } | null =
      null;

    for (const leader of [false, true] as const) {
      const dGap = leader ? gap * 3 : gap;
      const offsets = leader ? [lineHeight, -lineHeight, lineHeight * 2, -lineHeight * 2] : [0];
      for (const dy of offsets) {
        for (const align of ["right", "left"] as const) {
          const anchorX = align === "right" ? p.x + dGap : p.x - dGap - w;
          const anchorY = p.y + dy;
          if (anchorX < box.left || anchorX + w > box.right) continue;
          if (anchorY - halfH < box.bottom || anchorY + halfH > box.top) continue;
          const candidate: Rect = { left: anchorX, right: anchorX + w, bottom: anchorY - halfH, top: anchorY + halfH };
          if (placed.some((b) => overlaps(b, candidate))) continue;
          chosen = { anchorX, anchorY, align, leader };
          break;
        }
        if (chosen) break;
      }
      if (chosen) break;
    }

    if (!chosen) continue;
    placed.push({
      left: chosen.anchorX,
      right: chosen.anchorX + w,
      bottom: chosen.anchorY - halfH,
      top: chosen.anchorY + halfH,
    });
    out.push({ location: p.location, x: p.x, y: p.y, ...chosen });
  }
  return out;
}

/**
 * The countries a route touches, in the order first reached — for the
 * "countries" map style. Keyed by `countryCode` when a stop has one (most
 * do — see `RoutePoint`), falling back to the country name for the rare stop
 * that does not, which still groups correctly but cannot be matched against
 * `lib/worldCountries.json`'s ISO-2 keys.
 */
export function visitedCountries(
  points: readonly RoutePoint[],
): { key: string; country: string; countryCode?: string }[] {
  const seen = new Map<string, { key: string; country: string; countryCode?: string }>();
  for (const p of points) {
    const key = p.countryCode ?? p.country;
    if (!key || seen.has(key)) continue;
    seen.set(key, { key, country: p.country, countryCode: p.countryCode });
  }
  return [...seen.values()];
}

// ---------------------------------------------------------------------------
// The plan
// ---------------------------------------------------------------------------

function coverFor(
  source: BookSource,
  spec: BookSpec,
  interiorPages: number,
  volume: { index: number; of: number },
  frontPhoto: BookPhoto | undefined,
  s: BookStrings,
  /** The owner's own spine text, where they have set one — B1544. */
  spineText: string | undefined,
  /**
   * The back panel's own layout, and what it needs to draw it — B2216. The
   * same per-volume photographs `firstPhoto`/`candidates` are already chosen
   * from at the call site, so "photo" and "mosaic" pick from exactly what
   * this volume prints and never from a photograph it left out.
   */
  back: {
    style: BackStyle;
    named: string | undefined;
    candidates: readonly BookPhoto[];
    days: readonly { date: string; photos: readonly BookPhoto[] }[];
  },
): CoverPlan {
  const geometry = computeCoverGeometry(spec, interiorPages);
  return {
    widthMm: geometry.sheetWidthMm,
    heightMm: geometry.sheetHeightMm,
    spineWidthMm: geometry.spineWidthMm,
    geometry,
    frontPhoto,
    title: source.trip.title,
    subtitle: volume.of > 1 ? fill(s.volume, { index: String(volume.index), of: String(volume.of) }) : source.trip.tagline,
    dates: formatDateRange(source.trip.start, source.trip.end, s),
    spineText: spineTextFor(source.trip.title, source.trip.start, spineText),
    // The back panel's hinge is on its right, so the measure loses the gutter
    // there and keeps the outer margin on the left — the mirror of the front
    // panel in `renderCover`, and the reason a blurb no longer runs into the
    // spine on a thick book.
    route: source.route,
    figures: source.figures,
    backLines: wrap(
      source.trip.intro.split(/\n{2,}/)[0]?.replace(/\s*\n\s*/g, " ").trim() ?? "",
      typeScale(spec).body,
      mm(spec.size.trimWidthMm - spec.safeMm - spec.gutterMm),
    ).slice(0, 8),
    backStyle: back.style,
    ...(back.style === "photo" ? { backPhoto: pickBackPhoto(back.candidates, back.named, frontPhoto) } : {}),
    ...(back.style === "mosaic" ? { backPhotos: pickMosaicPhotos(back.days) } : {}),
  };
}

/**
 * Splits chapter blocks across volumes.
 *
 * Greedy and deliberately simple: fill a volume until the next chapter would
 * not fit, then start another. A single chapter longer than a whole volume is
 * cut at a day boundary, never mid-day.
 */
function splitIntoVolumes(
  blocks: Draft[][],
  frontLength: number,
  backLength: number,
  max: number,
): Draft[][][] {
  // Alignment can add a blank before each chapter and before the back matter.
  const slack = 4;
  const capacity = Math.max(4, max - frontLength - backLength - slack);
  const volumes: Draft[][][] = [];
  let current: Draft[][] = [];
  let used = 0;

  const flush = () => {
    if (current.length > 0) volumes.push(current);
    current = [];
    used = 0;
  };

  for (const block of blocks) {
    for (const piece of block.length > capacity ? cutBlock(block, capacity) : [block]) {
      if (used > 0 && used + piece.length > capacity) flush();
      current.push(piece);
      used += piece.length;
    }
  }
  flush();
  return volumes.length > 0 ? volumes : [[]];
}

/** Cuts an over-long chapter at day boundaries, repeating its opener. */
function cutBlock(block: Draft[], capacity: number): Draft[][] {
  const opener = block[0];
  const rest = block.slice(1);
  const pieces: Draft[][] = [];
  let piece: Draft[] = [opener];
  for (const draft of rest) {
    if (piece.length >= capacity && draft.kind === "day") {
      pieces.push(piece);
      piece = [opener];
    }
    piece.push(draft);
  }
  pieces.push(piece);
  return pieces;
}

export function planBook(
  source: BookSource,
  spec: BookSpec,
  options: BookOptions = DEFAULT_OPTIONS,
): Photobook {
  // A design with its own layout: planned as usual for the title, cover text and
  // route, then every page and the cover replaced by the helper's own (free.ts).
  if (options.free) return freeBook(planBook(source, spec, { ...options, free: undefined }), source, spec, options.free);
  // The book's own words — headings, labels, the names of the ways of
  // travelling — in the language the owner chose. Saved translations of the
  // trip and day prose were selected before the planner reached this module.
  const s = bookStrings(options.locale);
  const warnings: BookWarning[] = [...(source.notes ?? [])];

  // A day the owner left out — B564 — never reaches `chaptersOf`, so its page,
  // its photographs and its place in the chapter are all gone; a chapter left
  // with no remaining days simply never appears, since `chaptersOf` only ever
  // groups the days it is given. Everything else (`source.route`, the front
  // and back matter) still reads the untouched `source.days` below: an
  // excluded day is a place the trip did not print, not a place it did not go.
  const kept = source.days.filter((d) => !options.days[d.date]?.excluded);

  // How many photographs this book has room for, and which ones — B1978. Run
  // before anything counts or groups them, so the page count, the chapter
  // stats, the cover candidates and the "no photographs" refusal all speak
  // about the book that is actually printed.
  const paced = paceDays(kept, options, warnings);

  /**
   * A day with neither a photograph nor a word prints no page — B1978's
   * "days without photographs fold into the neighbouring day's page".
   *
   * Folded rather than printed, and only when there is genuinely nothing on
   * it: a day that still carries the person's own writing keeps its page and
   * its date, because dropping either would be this planner deciding that
   * what somebody wrote was not worth a heading. A day whose photographs the
   * pacing above thinned still has at least two of them (`MIN_PER_DAY`), so
   * this only ever catches a day that arrived empty.
   */
  const printedDays = paced.filter((d) => d.photos.length > 0 || d.paragraphs.length > 0);

  // Counted from what is actually going to be placed, not from `source.days`
  // — B1279. A day excluded above still had photographs on it; counting them
  // is how the order button and the "needs at least one photograph" refusal
  // could disagree with what the reader actually sees on the page.
  const photoCount = printedDays.reduce((n, d) => n + d.photos.length, 0);
  if (photoCount === 0) {
    warnings.push({
      code: "no-photos",
      detail: "This trip has no photographs, so the book is text only.",
    });
  }

  // A day with no coordinates cannot be a stop on the map — B2035. Asia 2018
  // said "12 stops" for 22 days and nothing said which ten were missing.
  // Checked against every day, not only `printedDays`: a day folded into its
  // neighbour above still owns the date this warning names.
  if (options.includeMap) {
    for (const day of source.days) {
      if (isPlottable(day)) continue;
      warnings.push({
        code: "no-place",
        date: day.date,
        detail: `${day.date} "${day.title}" has no coordinates, so it is not a stop on the map.`,
      });
    }
  }

  /**
   * The photographs a gap could put back — B2027's move 3.
   *
   * Only the ones the pacing left out: `buildBookSource`'s own rejects
   * (screenshots, paper, near-duplicates, photographs too dark or too small
   * to print) are gone from `source.days` before the planner sees them, and
   * a blank leaf is a better outcome than printing a photograph the book
   * already judged unprintable.
   */
  const leftOut = new Map<string, LeftOutPhoto>();
  for (const warning of warnings) {
    if (warning.code !== "left-out-room" || !warning.date) continue;
    const day = kept.find((d) => d.date === warning.date);
    for (const src of warning.photos ?? []) {
      const photo = day?.photos.find((p) => p.webSrc === src);
      if (photo) leftOut.set(src, { photo, date: warning.date });
    }
  }

  const chapters = chaptersOf(printedDays, s.elsewhere, s.locale);
  const front = draftsForFront(source, options, spec);
  const back = draftsForBack(source, options);

  /**
   * Whether `textForm: "bigshort"` is honoured anywhere in this book —
   * B1815's owner verdict: "should only be used when all are rather short
   * and all pages can have same big size, or else it feels like a mix." A
   * day's own `chosen.textForm` says it *wants* the treatment; whether the
   * book actually gives it that treatment is this one book-wide answer, not
   * a per-day one, which is the whole point of the ticket.
   *
   * Read literally: "all are rather short", not "all the ones somebody
   * marked" — a day nobody set `"bigshort"` on still has to fit the larger
   * scale for the *book* to qualify, because a book with three big pages and
   * seven ordinary short-day pages is exactly the mix the owner is against,
   * even though every one of those seven would have fit fine. Only relevant
   * at all when at least one day actually asked for the treatment.
   *
   * `type` is fixed for the whole book (it comes from `spec`, not from a
   * day), so measuring it once here rather than once per day is the same
   * arithmetic, not an approximation of it.
   */
  const type = typeScale(spec);
  const blocks = chapters.map((ch, i) =>
    draftsForChapter(ch, i + 1, chapters.length, options, spec),
  );

  // Every photograph in the trip was too small for a full page — B502. The
  // floor already steered every one of them onto a grid slot instead, which
  // is the quiet, correct outcome; this is the one place that says so out
  // loud, once for the whole book rather than once per photograph.
  const hasFullPage = blocks.some((chapterDrafts) =>
    chapterDrafts.some((d) => d.kind === "photos" && (d.layout === "full-bleed" || d.layout === "feature")),
  );
  if (photoCount > 0 && !hasFullPage) {
    warnings.push({
      code: "no-large-photo",
      detail:
        "No photograph in this trip has the pixels to run a full page, so " +
        "none do — every photograph in this book is on a grid slot instead.",
    });
  }

  const grouped = splitIntoVolumes(blocks, front.length, back.length, spec.pageCount.max);
  if (grouped.length > 1) {
    warnings.push({
      code: "split-into-volumes",
      detail:
        `The trip does not fit in one ${spec.pageCount.max}-page book, so it is ` +
        `${grouped.length} volumes. Each is a complete book with its own cover.`,
    });
  }

  /**
   * The owner's choice of front cover, if it is still in the book — B512.
   *
   * Searched across every chapter rather than one volume's slice of them,
   * because the choice is the owner's for the whole trip and a multi-volume
   * split is an accident of page count, not something they were asked about.
   * Looked up once, outside the per-volume loop below, for the same reason
   * `firstPhoto` there is per-volume: each volume still falls back to its own
   * first photograph when this is absent or gone, exactly as `hero` falls
   * back to a day's own first photograph.
   */
  const chosenCover = options.cover
    ? blocks
        .flat()
        .flatMap((d) =>
          d.kind === "photos"
            ? d.photos
            : d.kind === "day"
              ? [d.photo, d.secondPhoto].filter((p): p is BookPhoto => Boolean(p))
              : [],
        )
        .find((p) => p.webSrc === options.cover)
    : undefined;

  const volumes: BookVolume[] = grouped.map((chapterBlocks, i) => {
    const meta = { index: i + 1, of: grouped.length };
    let drafts = [...front, ...chapterBlocks.flat(), ...back];

    // Grow before padding: see expandToMinimum.
    const emitted = emit(drafts);
    if (emitted.length < spec.pageCount.min) {
      drafts = expandToMinimum(drafts, spec.pageCount.min, spec);
    }

    // Alignment without paper wherever there is a move that does it — B2027.
    let solved = solveGaps(drafts, spec, leftOut);
    const padded: string[] = [];
    // End padding: a photograph the book left out beats a blank leaf, one page
    // each, best first. Re-solved after every one, because a page changes the
    // hand of everything after it.
    for (let guard = 0; guard < 64; guard++) {
      if (normalisePageCount(solved.pages.length, spec.pageCount) <= solved.pages.length) break;
      const grown = addLeftOutPage(drafts, spec, leftOut);
      if (!grown) break;
      drafts = grown.drafts;
      padded.push(grown.src);
      solved = solveGaps(drafts, spec, leftOut);
    }

    for (const blank of solved.blanks) {
      warnings.push({
        code: "blank-page",
        page: blank.page,
        reason: blank.reason,
        detail:
          `Page ${blank.page} of volume ${meta.index} is blank: ` +
          (blank.reason === "map"
            ? "the map spread has to begin on a left-hand page."
            : blank.reason === "chapter"
              ? `chapter ${blank.chapter} begins on a right-hand page.`
              : "the binding's page count has to come out even."),
      });
    }
    // The photograph is printed after all, so its "left out" line is no longer
    // true — B2027. One warning per photograph, so this rewrites exactly one.
    for (const src of [...solved.broughtBack, ...padded]) {
      const was = warnings.find((w) => w.code.startsWith("left-out-") && w.photos?.includes(src));
      if (!was) continue;
      was.code = "brought-back-for-gap";
      was.detail = `${src} is printed after all: the page it is on would otherwise have been blank.`;
    }

    let pages = emit(solved.pages);
    const target = normalisePageCount(pages.length, spec.pageCount);
    const padding = target - pages.length;
    if (padding > 0) {
      pages = [...pages, ...Array.from({ length: padding }, () => ({ kind: "blank" }) as Draft)];
      if (padding > 3) {
        warnings.push({
          code: "blank-padding",
          // How many pages are blank, so the composer can say what the trip
          // actually fills as against what the binder will not go below —
          // B1908. Without it the only honest sentence was "it ends with
          // blank pages", which is true of a book with two and of one that is
          // a third empty paper.
          count: padding,
          detail:
            `Volume ${meta.index} ends with ${padding} blank pages: there was not enough ` +
            `content to reach the ${spec.pageCount.min}-page minimum even after spreading the ` +
            `photographs out. A trip this short would want saddle stitch (4-48 pages) rather ` +
            `than perfect binding, but Gelato prints only glued-left — there is no such option.`,
        });
      }
    }
    if (pages.length > spec.pageCount.max) {
      warnings.push({
        code: "page-count",
        detail: `Volume ${meta.index} is ${pages.length} pages, over the ${spec.pageCount.max}-page maximum.`,
      });
    }

    // B2260 — whether this volume actually prints a page that draws OSM's
    // parks or GeoNames'/HydroSHEDS' towns, peaks and rivers, not merely
    // whether the switch is on. The dedicated route page always draws
    // whatever `mapPlaces`/`mapTerrain` says; the title page only when its
    // own style is `"map"`; a chapter divider's map style draws neither
    // (`render.ts`'s `drawChapterPage` never passes them), so it needs no
    // entry here at all.
    const mapDrawingPages = pages.filter(
      (d): d is Extract<Draft, { kind: "route" }> | Extract<Draft, { kind: "title" }> =>
        d.kind === "route" || (d.kind === "title" && d.style === "map"),
    );
    const printedMapPlaces = mapDrawingPages.some((d) => d.mapPlaces);
    const printedMapTerrain = mapDrawingPages.some((d) => d.mapTerrain);

    const materialised = pages.map((draft, n) =>
      materialise(draft, n + 1, spec, source, meta, warnings, s, {
        figures: options.includeFigureMarks,
        vehicles: options.includeVehicles,
        followers: options.includeFollowers !== false,
        titlePhoto: options.titlePhoto,
        titlePhotos: options.titlePhotos,
        mapPlaces: printedMapPlaces,
        mapTerrain: printedMapTerrain,
      }),
    );

    const candidates = chapterBlocks.flat().flatMap((d) => (d.kind === "photos" ? d.photos : []));
    // B1956 — the same demotion as `hero` above, one slot louder: the front
    // cover was whichever photograph this volume happened to open with. The
    // owner's own `chosenCover` still outranks both, and a volume whose
    // photographs carry no blocks still gets `candidates.at(0)`.
    //
    // B2659 — `candidates` above is only "photos"-kind blocks, which are
    // *overflow* pages: most days print through the "day" draft's own
    // hero/pair/grid instead (`backDays`' own comment, a few lines below).
    // A volume with no overflow page at all — short trips especially — had
    // no candidates here, `firstPhoto` undefined, and a front cover with no
    // photograph on a book that was full of them. Only reached when the
    // ordinary candidates are empty, so every existing big-slot and
    // tie-break rule for a volume that *does* have an overflow page is
    // unchanged; the fallback pool is each day's own hero/second photo, the
    // same search `chosenCover` above already makes across every chapter.
    const firstPhoto =
      bestForABigSlot(candidates) ??
      candidates.at(0) ??
      (() => {
        const dayPhotos = chapterBlocks
          .flat()
          .flatMap((d) => (d.kind === "day" ? [d.photo, d.secondPhoto].filter((p): p is BookPhoto => Boolean(p)) : []));
        return bestForABigSlot(dayPhotos) ?? dayPhotos.at(0);
      })();

    // Every day's own printed photographs, in day order — B2216's mosaic back
    // cover picks one per day from exactly this list. `draft.day.photos` is
    // the day's full kept list (after pacing), not only the photographs that
    // landed on a `"photos"`-kind overflow page — most days print through the
    // `"day"` draft's own hero/pair/grid layout instead. Deduplicated by date
    // because a day that runs on keeps one more `"day"` draft for its
    // continuation page, carrying the same `day.photos` again.
    const backDaysByDate = new Map<string, readonly BookPhoto[]>();
    for (const d of chapterBlocks.flat()) {
      if (d.kind === "day" && !backDaysByDate.has(d.day.date)) backDaysByDate.set(d.day.date, d.day.photos);
    }
    const backDays = [...backDaysByDate.entries()].map(([date, photos]) => ({ date, photos }));

    const cover = coverFor(source, spec, materialised.length, meta, chosenCover ?? firstPhoto, s, options.spineText, {
      style: options.backStyle ?? DEFAULT_BACK_STYLE,
      named: options.backPhoto,
      candidates,
      days: backDays,
    });
    return {
      index: meta.index,
      of: meta.of,
      title:
        meta.of > 1
          ? `${source.trip.title} \u2014 ${fill(s.volume, { index: String(meta.index), of: String(meta.of) })}`
          : source.trip.title,
      pages: materialised,
      interiorPages: materialised.length,
      spineWidthMm: cover.spineWidthMm,
      cover,
    };
  });

  // One line per distinct photo rather than one per placement.
  const seen = new Set<string>();
  const deduped = warnings.filter((w) => {
    if (w.code !== "low-resolution") return true;
    const key = w.detail.split(" ")[0];
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });

  return {
    tripId: source.trip.id,
    title: source.trip.title,
    spec,
    volumes,
    warnings: deduped,
    photoCount,
    // What the trip *has*, not what this arrangement prints — B1991. The same
    // conditions `draftsForFront`/`draftsForBack`/`chaptersOf` are gated on,
    // with the switches left out of them.
    available: [
      source.route.length >= 2 ? "route" : "",
      chapters.length > 1 ? "chapter" : "",
      source.costs ? "costs" : "",
      // ponytail: one flag for both halves of the chart spread. A trip whose
      // only chart is spending, with the costs page switched off, has
      // `analytics` here and prints none — split it in two if that combination
      // ever matters to anybody.
      (source.costs?.byDay.length ?? 0) > 0 || (source.weather?.measured ?? 0) > 0
        ? "analytics"
        : "",
      source.followers && source.followers.length > 0 ? "followers" : "",
      source.days.some((d) => d.transport) ? "transport" : "",
    ].filter(Boolean),
    subjectFocalPoints: Object.fromEntries(
      source.days
        .flatMap((d) => d.photos)
        .filter((p): p is BookPhoto & { webSrc: string; focal: Focal } => Boolean(p.webSrc && p.subject && p.focal))
        .map((p) => [p.webSrc, p.focal]),
    ),
  };
}

/** Every photo a plan will actually draw, in page order. Used by the renderer
 * to load exactly the files it needs and by the preview to size its grid. */
export function photosIn(volume: BookVolume): PhotoPlacement[] {
  return volume.pages.flatMap((p) => {
    if (p.kind === "photos") return p.placements;
    // A day page carries one photograph too, and a short day's second one
    // beside it (B2033). Leaving either out here understates every count
    // and resolution check built on this.
    if (p.kind === "day") return [p.photo, p.secondPhoto].filter((x): x is PhotoPlacement => Boolean(x));
    return [];
  });
}

/** A page-by-page summary, for the CLI and for tests to assert against. */
export function outline(volume: BookVolume): string[] {
  return volume.pages.map((p) => {
    const label =
      p.kind === "photos"
        ? `photos (${p.layout}, ${p.placements.length})`
        : p.kind === "chapter"
          ? `chapter ${p.index}/${p.of} — ${p.country} [${p.style}]`
          : p.kind === "day"
            ? `day — ${p.date} ${p.title}${p.textForm ? ` [${p.textForm}]` : ""}`
            : p.kind === "title"
              ? `title [${p.style}]`
              : p.kind;
    return `${String(p.number).padStart(3)} ${p.side === "left" ? "L" : "R"}  ${label}`;
  });
}

/**
 * The helper's own layout as the book (free.ts): its pages in order, padded
 * with blank pages to Gelato's page rule, one volume, and the cover sheet
 * measured for that page count. A photo printed under the floor resolution
 * is a warning, as on a planned page.
 */
function freeBook(base: Photobook, source: BookSource, spec: BookSpec, layout: FreeLayout): Photobook {
  const stops: FreeStop[] = source.route.map((p) => ({ lat: p.lat, lng: p.lng, label: p.location }));
  const count = normalisePageCount(layout.pages.length, spec.pageCount);
  const pages: BookPage[] = [];
  for (let i = 0; i < count; i++) {
    const number = i + 1;
    const own = layout.pages[i];
    pages.push(
      own
        ? { number, side: sideOf(number), kind: "free", background: own.background, elements: own.elements, stops }
        : { number, side: sideOf(number), kind: "blank" },
    );
  }
  const geometry = computeCoverGeometry(spec, count);
  const first = base.volumes[0];
  const cover: CoverPlan = {
    ...first.cover,
    geometry,
    widthMm: geometry.sheetWidthMm,
    heightMm: geometry.sheetHeightMm,
    spineWidthMm: geometry.spineWidthMm,
    free: { ...layout.cover, stops },
  };

  const byFile = new Map<string, BookPhoto>();
  for (const day of source.days) for (const p of day.photos) byFile.set(p.file, p);
  for (const p of source.titleCandidates ?? []) byFile.set(p.file, p);
  const warnings: BookWarning[] = base.warnings.filter((w) => w.code !== "low-resolution");
  const sizes = layoutPhotoSizes(layout.pages, layout.cover);
  for (const [file, longestMm] of sizes) {
    const photo = byFile.get(file);
    if (!photo) continue;
    const dpi = Math.round(Math.max(photo.width, photo.height) / (longestMm / 25.4));
    if (dpi < HERO_FLOOR_DPI) {
      warnings.push({ code: "low-resolution", photos: photo.webSrc ? [photo.webSrc] : [], detail: `${photo.label ?? file} prints at ${dpi} dpi` } as BookWarning);
    }
  }
  return {
    ...base,
    volumes: [{ ...first, index: 1, of: 1, title: base.title, pages, interiorPages: count, spineWidthMm: geometry.spineWidthMm, cover }],
    warnings,
    photoCount: sizes.size,
  };
}
