/**
 * Every word the book prints that the trip did not write.
 *
 * Headings, labels, the colophon, the names of the ways of travelling. Not the
 * trip's title or a photograph's caption — those are the author's and are
 * printed as written. A day's title and prose may use a saved author-provided
 * translation selected before the planner reaches this module.
 *
 * ## Why these are not in `lib/i18n.ts`
 *
 * Two reasons, and the first is the load-bearing one. `lib/i18n.ts` is read
 * through `lib/locales.ts`, which is `server-only`; `paid/photobook/lib/photobook/plan.ts` is
 * deliberately pure — no filesystem, no PDF, no server — so that the whole
 * layout can be unit-tested without a byte of anything. Importing the site's
 * translator into the planner would end that, and the planner is better for it.
 *
 * The second is that these are a different vocabulary. The site's ~700 keys are
 * the chrome of a website; these forty are the furniture of a printed book, and
 * a book says "Was es gekostet hat" where a page might say "Kosten". Keeping
 * them apart means neither has to compromise for the other.
 *
 * `paid/test/photobook-strings.test.ts` holds the three languages to the same keys,
 * which is what `test/locales.test.ts` does for the site's own files.
 *
 * ## The one rule for translating these
 *
 * A book is read after the fact, so the verbs are past tense: "Drove", not
 * "Driving". German and Hungarian follow the same rule rather than being
 * translated word for word from the English.
 */

/**
 * B2217 — Tilezen/Joerd's own required attribution for the AWS Terrarium
 * elevation tiles the relief layer reads
 * (github.com/tilezen/joerd/blob/master/docs/attribution.md), verbatim. Not
 * translated: these are agency names and licence terms, the same reason
 * `colophonMapLabelOsm`'s "ODbL" keeps its own English name in every locale.
 *
 * B2260 — the printed colophon no longer quotes this block; it names only
 * the regions a drawn relief frame actually touched, in short form (see
 * `elevationCreditList` in `plan.ts`). This full, verbatim list is exported
 * for `paid/photobook/routes/map-credits/page.tsx`, the public page the colophon's short
 * paragraph points at, which prints every source in full regardless of what
 * any one book drew.
 */
export const TILEZEN_ATTRIBUTION_LINES: readonly string[] = [
  "ArcticDEM terrain data DEM(s) were created from DigitalGlobe, Inc., imagery and funded under National Science Foundation awards 1043681, 1559691, and 1542736.",
  "Australia terrain data © Commonwealth of Australia (Geoscience Australia) 2017.",
  "Austria terrain data © offene Daten Österreichs – Digitales Geländemodell (DGM) Österreich.",
  "Canada terrain data contains information licensed under the Open Government Licence – Canada.",
  "Europe terrain data produced using Copernicus data and information funded by the European Union - EU-DEM layers.",
  "Global ETOPO1 terrain data U.S. National Oceanic and Atmospheric Administration.",
  "Mexico terrain data source: INEGI, Continental relief, 2016.",
  "New Zealand terrain data Copyright 2011 Crown copyright (c) Land Information New Zealand and the New Zealand Government (All rights reserved).",
  "Norway terrain data © Kartverket.",
  "United Kingdom terrain data © Environment Agency copyright and/or database right 2015. All rights reserved.",
  "United States 3DEP (formerly NED) and global GMTED2010 and SRTM terrain data courtesy of the U.S. Geological Survey.",
];

export type BookLocale = "en" | "de" | "hu";

export type BookStrings = {
  /** Which table this is — `paid/photobook/lib/photobook/text.ts` uses it to pick date
   * order and punctuation, since that varies by language too. */
  locale: BookLocale;
  /** The twelve month names, in this language's own case: capitalised for
   * English and German, lower case for Hungarian. */
  months: readonly string[];

  /** The heading over the trip's own introduction. */
  intro: string;
  /** Chapter label when a day names no country. */
  elsewhere: string;
  chapter: string;
  volume: string;
  continued: string;
  /** A day's own heading, run on to a second page — B517. `{title}` is the
   * day's title, printed as written; only the suffix is this file's. */
  continuedTitle: string;
  /** The short word a continuation page's eyebrow shows instead of the date
   * it dropped — B1815. `continuedTitle` alone left that line blank, which
   * read as a mistake rather than a signal; this fills it with the same
   * word that ends the title, so a page flipped to quickly still says why
   * there is no date on it. */
  continuedLabel: string;

  followers: string;
  followersOne: string;
  followersMany: string;

  transport: string;
  transportNote: string;

  costs: string;
  costsTotal: string;
  costsBefore: string;
  costsOnRoad: string;
  costsPerDay: string;
  costsBudgeted: string;
  costsSpent: string;
  costsWhere: string;
  costsBudgetVsActual: string;
  costsByCountry: string;
  nights: string;

  /** The optional chart pages — B565. Off unless somebody asks for them. */
  chartsSpend: string;
  chartsCumulative: string;
  chartsDaily: string;
  chartsAverage: string;
  chartsBudgetLine: string;
  chartsWeather: string;
  chartsHighLow: string;
  chartsRain: string;
  chartsAvgHigh: string;
  chartsAvgLow: string;
  /** "{count} days had no reading." Never a guess at what they were. */
  chartsMissing: string;
  chartsSource: string;

  /**
   * A chapter divider's line of figures, and the trim size the colophon
   * names — B1979.
   *
   * Both used to be English literals inside `plan.ts` ("7 days · 61
   * photographs", "Square 200 × 200 mm"), printed as they are into a German
   * or Hungarian book. Hungarian takes no plural after a numeral, so the
   * "one" and "many" pair collapses to the same string there rather than
   * being forced to differ.
   */
  statDayOne: string;
  statDayMany: string;
  statPhotoOne: string;
  statPhotoMany: string;
  /** The trim sizes, by `BookSize.id`. `spec.size.name` is the English one
   * the composer and the printer use; this is what the book's own colophon
   * says. */
  sizes: Record<string, string>;

  colophon: string;
  colophonBy: string;
  colophonByNobody: string;
  colophonPublished: string;
  colophonMade: string;
  /**
   * B2260 — the colophon's one map-credit paragraph, built by
   * `paid/photobook/lib/photobook/plan.ts`'s `mapCreditLine` from whichever of the labels
   * below apply to a page this book actually prints, `{sources}` joined by
   * " · ". Replaces B2212/B2222/B2217's own always-fifteen-lines block,
   * which named every Tilezen elevation region whether or not the book's map
   * ever touched it and printed truncated with "…" on a narrow trim. `{url}`
   * is the public page with the full wording of every source, so a short
   * paragraph in small type is still a complete legal notice.
   */
  colophonMapCredit: string;
  /** OpenStreetMap's own licence name (ODbL) is not translated, the same
   * reason an agency's name in the public page's full text is not. */
  colophonMapLabelOsm: string;
  /** GeoNames' towns and peaks, with no HydroSHEDS rivers alongside them. */
  colophonMapLabelPlaces: string;
  /** GeoNames' towns and peaks together with HydroSHEDS' rivers and lakes —
   * `mapTerrain` draws both, so the sentence names both in one clause. */
  colophonMapLabelPlacesRivers: string;
  /** `{list}` is the region names an actually-drawn relief frame touched,
   * plus the two global sources every relief credit carries — see
   * `paid/photobook/lib/photobook/plan.ts`'s `elevationCreditList`. Agency/project names in
   * the list are not translated. */
  colophonMapLabelElevation: string;

  /** Per mode: the verb for a day's own line, then the counted noun. */
  modeVerb: Record<string, string>;
  modeOne: Record<string, string>;
  modeMany: Record<string, string>;
  /** For a mode this table has never heard of — a journal may invent one. */
  modeOtherOne: string;
  modeOtherMany: string;
};

const EN: BookStrings = {
  locale: "en",
  months: [
    "January", "February", "March", "April", "May", "June",
    "July", "August", "September", "October", "November", "December",
  ],

  intro: "The idea",
  elsewhere: "Elsewhere",
  chapter: "Chapter {index} of {of}",
  volume: "Volume {index} of {of}",
  continued: "(continued on the website)",
  continuedTitle: "{title} — continued",
  continuedLabel: "continued",

  followers: "Who came along",
  followersOne: "One person followed this journey from home.",
  followersMany: "{count} people followed this journey from home.",

  transport: "How we got about",
  transportNote: "{count} legs written down, from {from} to {to}.",

  costs: "What it cost",
  costsTotal: "total, everything included",
  costsBefore: "Before we left",
  costsOnRoad: "On the road",
  costsPerDay: "Per day on the road",
  costsBudgeted: "Budgeted",
  costsSpent: "Spent",
  costsWhere: "Where it went",
  costsBudgetVsActual: "Budget and what happened",
  costsByCountry: "By country",
  nights: "nights",

  chartsSpend: "Where the money went",
  chartsCumulative: "Spent, day by day",
  chartsDaily: "What each day cost",
  chartsAverage: "average",
  chartsBudgetLine: "the budget",
  chartsWeather: "The weather we had",
  chartsHighLow: "Daily high and low",
  chartsRain: "Rain",
  chartsAvgHigh: "average high",
  chartsAvgLow: "average low",
  chartsMissing: "{count} days have no reading, and are left blank.",
  chartsSource: "Measured by {source}.",

  statDayOne: "{count} day",
  statDayMany: "{count} days",
  statPhotoOne: "{count} photograph",
  statPhotoMany: "{count} photographs",
  sizes: {
    pocket: "Pocket square, 140 × 140 mm",
    square: "Square, 200 × 200 mm",
    portrait: "Portrait, 210 × 280 mm",
    "large-square": "Large square, 280 × 280 mm",
  },

  colophon: "Colophon",
  colophonBy: "Written and photographed by {names}.",
  colophonByNobody: "Written and photographed by the travellers.",
  colophonPublished: "Originally published at {url}",
  colophonMade: "Laid out by Fernscout and printed on demand. Made {date}.",
  colophonMapCredit: "Maps: {sources}. Full source list: {url}",
  colophonMapLabelOsm: "© OpenStreetMap contributors (ODbL)",
  colophonMapLabelPlaces: "GeoNames (CC BY 4.0)",
  colophonMapLabelPlacesRivers: "GeoNames, HydroSHEDS (CC BY 4.0)",
  colophonMapLabelElevation: "Elevation data: {list}",

  modeVerb: {
    flight: "Flew",
    train: "Took the train",
    metro: "Took the metro",
    tram: "Took the tram",
    bus: "Took the bus",
    car: "Drove",
    taxi: "Took a taxi",
    motorbike: "Rode",
    bicycle: "Cycled",
    boat: "Sailed",
    ferry: "Took the ferry",
    walk: "Walked",
  },
  modeOne: {
    flight: "day flying",
    train: "day by train",
    metro: "day by metro",
    tram: "day by tram",
    bus: "day by bus",
    car: "day driving",
    taxi: "day by taxi",
    motorbike: "day on the bike",
    bicycle: "day on the bicycle",
    boat: "day on the water",
    ferry: "day by ferry",
    walk: "day walking",
  },
  modeMany: {
    flight: "days flying",
    train: "days by train",
    metro: "days by metro",
    tram: "days by tram",
    bus: "days by bus",
    car: "days driving",
    taxi: "days by taxi",
    motorbike: "days on the bike",
    bicycle: "days on the bicycle",
    boat: "days on the water",
    ferry: "days by ferry",
    walk: "days walking",
  },
  modeOtherOne: "day by {mode}",
  modeOtherMany: "days by {mode}",
};

const DE: BookStrings = {
  locale: "de",
  months: [
    "Januar", "Februar", "März", "April", "Mai", "Juni",
    "Juli", "August", "September", "Oktober", "November", "Dezember",
  ],

  intro: "Die Idee",
  elsewhere: "Anderswo",
  chapter: "Kapitel {index} von {of}",
  volume: "Band {index} von {of}",
  continued: "(weiter auf der Website)",
  continuedTitle: "{title} — Fortsetzung",
  continuedLabel: "Fortsetzung",

  followers: "Wer mitgereist ist",
  followersOne: "Eine Person hat diese Reise von zu Hause aus verfolgt.",
  followersMany: "{count} Menschen haben diese Reise von zu Hause aus verfolgt.",

  transport: "Wie wir unterwegs waren",
  transportNote: "{count} Etappen notiert, von {from} bis {to}.",

  costs: "Was es gekostet hat",
  costsTotal: "insgesamt, alles zusammen",
  costsBefore: "Vor der Abreise",
  costsOnRoad: "Unterwegs",
  costsPerDay: "Pro Tag unterwegs",
  costsBudgeted: "Budgetiert",
  costsSpent: "Ausgegeben",
  costsWhere: "Wofür es draufging",
  costsBudgetVsActual: "Budget und was daraus wurde",
  costsByCountry: "Nach Land",
  nights: "Nächte",

  chartsSpend: "Wofür das Geld draufging",
  chartsCumulative: "Ausgegeben, Tag für Tag",
  chartsDaily: "Was jeder Tag gekostet hat",
  chartsAverage: "Durchschnitt",
  chartsBudgetLine: "das Budget",
  chartsWeather: "Das Wetter, das wir hatten",
  chartsHighLow: "Höchst- und Tiefstwerte",
  chartsRain: "Niederschlag",
  chartsAvgHigh: "im Mittel höchstens",
  chartsAvgLow: "im Mittel mindestens",
  chartsMissing: "Für {count} Tage gibt es keine Messung; sie bleiben leer.",
  chartsSource: "Gemessen von {source}.",

  statDayOne: "{count} Tag",
  statDayMany: "{count} Tage",
  statPhotoOne: "{count} Fotografie",
  statPhotoMany: "{count} Fotografien",
  sizes: {
    pocket: "Quadratisch klein, 140 × 140 mm",
    square: "Quadratisch, 200 × 200 mm",
    portrait: "Hochformat, 210 × 280 mm",
    "large-square": "Quadratisch gross, 280 × 280 mm",
  },

  colophon: "Impressum",
  colophonBy: "Geschrieben und fotografiert von {names}.",
  colophonByNobody: "Geschrieben und fotografiert von den Reisenden.",
  colophonPublished: "Ursprünglich veröffentlicht auf {url}",
  colophonMade: "Von Fernscout gesetzt und auf Bestellung gedruckt. Erstellt am {date}.",
  colophonMapCredit: "Karten: {sources}. Alle Quellenangaben: {url}",
  colophonMapLabelOsm: "© OpenStreetMap-Mitwirkende (ODbL)",
  colophonMapLabelPlaces: "GeoNames (CC BY 4.0)",
  colophonMapLabelPlacesRivers: "GeoNames, HydroSHEDS (CC BY 4.0)",
  colophonMapLabelElevation: "Höhendaten: {list}",

  modeVerb: {
    flight: "Geflogen",
    train: "Mit dem Zug",
    metro: "Mit der Metro",
    tram: "Mit dem Tram",
    bus: "Mit dem Bus",
    car: "Gefahren",
    taxi: "Mit dem Taxi",
    motorbike: "Mit dem Motorrad",
    bicycle: "Mit dem Velo",
    boat: "Mit dem Boot",
    ferry: "Mit der Fähre",
    walk: "Zu Fuss",
  },
  modeOne: {
    flight: "Tag im Flugzeug",
    train: "Tag im Zug",
    metro: "Tag in der Metro",
    tram: "Tag im Tram",
    bus: "Tag im Bus",
    car: "Tag am Steuer",
    taxi: "Tag im Taxi",
    motorbike: "Tag auf dem Motorrad",
    bicycle: "Tag auf dem Velo",
    boat: "Tag auf dem Wasser",
    ferry: "Tag auf der Fähre",
    walk: "Tag zu Fuss",
  },
  modeMany: {
    flight: "Tage im Flugzeug",
    train: "Tage im Zug",
    metro: "Tage in der Metro",
    tram: "Tage im Tram",
    bus: "Tage im Bus",
    car: "Tage am Steuer",
    taxi: "Tage im Taxi",
    motorbike: "Tage auf dem Motorrad",
    bicycle: "Tage auf dem Velo",
    boat: "Tage auf dem Wasser",
    ferry: "Tage auf der Fähre",
    walk: "Tage zu Fuss",
  },
  modeOtherOne: "Tag mit {mode}",
  modeOtherMany: "Tage mit {mode}",
};

const HU: BookStrings = {
  locale: "hu",
  // Hungarian month names are lower case, unlike German's.
  months: [
    "január", "február", "március", "április", "május", "június",
    "július", "augusztus", "szeptember", "október", "november", "december",
  ],

  intro: "Az ötlet",
  elsewhere: "Máshol",
  chapter: "{index}. fejezet, összesen {of}",
  volume: "{index}. kötet, összesen {of}",
  continued: "(folytatás a weboldalon)",
  continuedTitle: "{title} — folytatás",
  continuedLabel: "folytatás",

  followers: "Kik tartottak velünk",
  followersOne: "Egy ember követte ezt az utat otthonról.",
  followersMany: "{count} ember követte ezt az utat otthonról.",

  transport: "Hogyan közlekedtünk",
  transportNote: "{count} szakasz feljegyezve, {from} és {to} között.",

  costs: "Mennyibe került",
  costsTotal: "összesen, mindennel együtt",
  costsBefore: "Indulás előtt",
  costsOnRoad: "Úton",
  costsPerDay: "Naponta úton",
  costsBudgeted: "Tervezett",
  costsSpent: "Elköltött",
  costsWhere: "Mire ment el",
  costsBudgetVsActual: "A terv és ami lett belőle",
  costsByCountry: "Országonként",
  nights: "éjszaka",

  chartsSpend: "Mire ment el a pénz",
  chartsCumulative: "Elköltve, napról napra",
  chartsDaily: "Mennyibe került egy-egy nap",
  chartsAverage: "átlag",
  chartsBudgetLine: "a keret",
  chartsWeather: "Milyen időnk volt",
  chartsHighLow: "Napi maximum és minimum",
  chartsRain: "Csapadék",
  chartsAvgHigh: "átlagos maximum",
  chartsAvgLow: "átlagos minimum",
  chartsMissing: "{count} napról nincs mérés, ezek üresen maradnak.",
  chartsSource: "Mérte: {source}.",

  statDayOne: "{count} nap",
  statDayMany: "{count} nap",
  statPhotoOne: "{count} fénykép",
  statPhotoMany: "{count} fénykép",
  sizes: {
    pocket: "Kis négyzet, 140 × 140 mm",
    square: "Négyzet, 200 × 200 mm",
    portrait: "Álló, 210 × 280 mm",
    "large-square": "Nagy négyzet, 280 × 280 mm",
  },

  colophon: "Kolofon",
  colophonBy: "Írta és fényképezte: {names}.",
  colophonByNobody: "Írták és fényképezték az utazók.",
  colophonPublished: "Eredetileg itt jelent meg: {url}",
  // No closing point: a Hungarian date ends in one of its own ("2026.
  // augusztus 14."), and the two of them printed "14..". B1979.
  colophonMade: "A Fernscout tördelte, igény szerint nyomtatva. Készült: {date}",
  colophonMapCredit: "Térkép: {sources}. Teljes forrásjegyzék: {url}",
  colophonMapLabelOsm: "© OpenStreetMap közreműködői (ODbL)",
  colophonMapLabelPlaces: "GeoNames (CC BY 4.0)",
  colophonMapLabelPlacesRivers: "GeoNames, HydroSHEDS (CC BY 4.0)",
  colophonMapLabelElevation: "Magassági adatok: {list}",

  modeVerb: {
    flight: "Repülővel",
    train: "Vonattal",
    metro: "Metróval",
    tram: "Villamossal",
    bus: "Busszal",
    car: "Autóval",
    taxi: "Taxival",
    motorbike: "Motorral",
    bicycle: "Kerékpárral",
    boat: "Hajóval",
    ferry: "Komppal",
    walk: "Gyalog",
  },
  modeOne: {
    flight: "nap repülővel",
    train: "nap vonaton",
    metro: "nap metrón",
    tram: "nap villamoson",
    bus: "nap buszon",
    car: "nap autóban",
    taxi: "nap taxival",
    motorbike: "nap motoron",
    bicycle: "nap kerékpáron",
    boat: "nap a vízen",
    ferry: "nap a kompon",
    walk: "nap gyalog",
  },
  modeMany: {
    flight: "nap repülővel",
    train: "nap vonaton",
    metro: "nap metrón",
    tram: "nap villamoson",
    bus: "nap buszon",
    car: "nap autóban",
    taxi: "nap taxival",
    motorbike: "nap motoron",
    bicycle: "nap kerékpáron",
    boat: "nap a vízen",
    ferry: "nap a kompon",
    walk: "nap gyalog",
  },
  modeOtherOne: "nap {mode} eszközzel",
  modeOtherMany: "nap {mode} eszközzel",
};

const TABLES: Record<BookLocale, BookStrings> = { en: EN, de: DE, hu: HU };

export function isBookLocale(value: string): value is BookLocale {
  return value === "en" || value === "de" || value === "hu";
}

/** The book's words in one language, falling back to English for anything a
 * journal asks for that this table does not have. */
export function bookStrings(locale: string): BookStrings {
  return isBookLocale(locale) ? TABLES[locale] : EN;
}

/** `"{count} people"` + `{ count: "18" }` → `"18 people"`. The same `{name}`
 * convention the site's own translator uses, so a translator moving between
 * the two files is not learning a second syntax. */
export function fill(template: string, vars: Record<string, string> = {}): string {
  return template.replace(/\{(\w+)\}/g, (whole, key) => vars[key] ?? whole);
}

/**
 * A country's name in the book's own language, from its ISO 3166-1 alpha-2
 * code — B1907.
 *
 * Not a table in this file, and deliberately. The forty strings above are the
 * furniture of a book and nobody else has them; two hundred and fifty country
 * names in three languages is a copy of a list the platform already ships and
 * keeps current, and a stale copy of that list prints a country under a name
 * it has not had for years. `Intl.DisplayNames` is pure — no filesystem, no
 * server — so the planner stays what its header says it is, and Node's ICU
 * answers all three of this journal's languages (checked: HU → Hungary /
 * Ungarn / Magyarország).
 *
 * `undefined` for anything it cannot name, and the caller falls back to the
 * country as the owner wrote it. `fallback: "none"` is what makes an unknown
 * code come back empty rather than as the code itself, which would print
 * "HU" as a chapter title.
 */
export function countryName(code: string | undefined, locale: BookLocale): string | undefined {
  if (!code || !/^[A-Za-z]{2}$/.test(code)) return undefined;
  try {
    return new Intl.DisplayNames([locale], { type: "region", fallback: "none" }).of(code.toUpperCase());
  } catch {
    return undefined;
  }
}
