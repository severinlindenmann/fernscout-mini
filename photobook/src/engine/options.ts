/**
 * What is in the book, as opposed to how it is laid out.
 *
 * `plan.ts` says at its top that there is no template system and no theme
 * layer, and that stands: none of these is a style. They are answers to
 * "should the book contain my writing / the route map / the country dividers
 * / the cost summary", which is a question the person paying is entitled to,
 * and which the CLI answered by assuming yes.
 *
 * Client-safe on purpose — the options form renders these defaults before any
 * request is made, so this module must import nothing server-only.
 */

import { isBookLocale } from "./strings";
import { COVER_TYPES, type CoverType } from "./spec";
import type { FreeLayout } from "./free";

/**
 * See `BookOptions.mapStyle`.
 *
 * `"auto"` is **legacy and not offered** — B1906. It is the plate-carrée map
 * with a graticule that every book printed before B1813 had, kept readable so
 * a book saved with it still renders, and dropped from the composer's list
 * because it is the map B1813 replaced: the owner's report on it was that it
 * read as an empty frame with overlapping names, and keeping it on offer
 * invites somebody to pick the thing that was fixed.
 */
export type MapStyle = "auto" | "closeup" | "numbered" | "chapters" | "countries" | "strip";

export const MAP_STYLES: readonly MapStyle[] = [
  "auto",
  "closeup",
  "numbered",
  "chapters",
  "countries",
  "strip",
];

/**
 * What a book gets when nobody has said — B1813.
 *
 * Read by `planBook` (`paid/photobook/lib/photobook/plan.ts`) and by the composer's own
 * "which map" row, so the page a person is shown and the page that is
 * printed cannot disagree about which one "the book decides" means.
 */
export const DEFAULT_MAP_STYLE: MapStyle = "closeup";

/**
 * The map styles a person is actually offered, in the order the composer
 * lists them — everything in {@link MAP_STYLES} except `"strip"` and
 * `"auto"`, both of which are explained above. A book that stored either is
 * still shown its own name; see `StyleRow` in the composer.
 */
export const OFFERED_MAP_STYLES: readonly MapStyle[] = MAP_STYLES.filter(
  (m) => m !== "strip" && m !== "auto",
);

/** Same idea as {@link DEFAULT_MAP_STYLE}: the title page every untouched
 * book has always had, named once so `planBook` and the composer agree. */
export const DEFAULT_TITLE_STYLE: TitleStyle = "journal";

/** Same again, for the chapter dividers. */
export const DEFAULT_CHAPTER_STYLE: ChapterStyle = "stats";

/** See `BookOptions.backStyle` — B2216, the owner review's "give some
 * options, so the user can select from 4 options" for the last page. */
export type BackStyle = "route" | "photo" | "mosaic" | "quiet";

export const BACK_STYLES: readonly BackStyle[] = ["route", "photo", "mosaic", "quiet"];

/** Same idea as {@link DEFAULT_TITLE_STYLE}: the back panel every book has
 * always had — the route line, the title, the dates and the party. A stored
 * arrangement with no opinion, old or new, reads back exactly as it prints
 * today. */
export const DEFAULT_BACK_STYLE: BackStyle = "route";

/** How many photographs the "mosaic" back style asks for — one per day where
 * the trip has one, otherwise filled from the days that already gave one. */
export const MOSAIC_PHOTO_COUNT = 9;

/**
 * How long a book of photographs is — see {@link BookOptions.photoBudget}.
 */
export type PhotoBudget = "highlights" | "balanced" | "comprehensive";

export const PHOTO_BUDGETS: readonly PhotoBudget[] = ["highlights", "balanced", "comprehensive"];

/**
 * How many photographs each budget aims at, across the whole book.
 *
 * Measured against the owner's own journal (B1978's photo report): 1,563
 * photographs over 30 trips, median trip 40, largest 177. 60 is a little
 * over the median trip, so most books are untouched by `"balanced"` and the
 * five trips that actually sprawl are the ones that get paced; 40 is short
 * enough to read as a selection. `"comprehensive"` has no number at all —
 * the quota pass is skipped rather than set to a large one, so a
 * comprehensive book cannot be trimmed by arithmetic drift.
 */
export const PHOTO_BUDGET_TARGETS: Readonly<Record<Exclude<PhotoBudget, "comprehensive">, number>> = {
  highlights: 40,
  balanced: 60,
};

export type BookOptions = {
  /** A key of `BOOK_SIZES`. */
  size: string;
  /**
   * Soft or hard. Asked before the size, because the two do not offer the
   * same sizes — there is no 280 mm softcover and no 140 mm hardcover — and
   * asking this way shows a full grid of three either way instead of greying
   * one out. Not `cover`, which is the cover *photograph* and has been that
   * since long before Gelato was connected.
   */
  coverType: CoverType;
  /**
   * What language the book's own words are printed in — headings, labels, the
   * colophon, the names of the ways of travelling. See
   * `paid/photobook/lib/photobook/strings.ts`.
   *
   * Saved entry translations in this language are used for the day's prose and
   * title. Missing translations fall back to what the author wrote; choosing a
   * language never invokes a translation service. The trip title and captions
   * are still printed as written.
   */
  locale: string;
  /** `MediaTile.src` values left out of the book. */
  excludePhotos: readonly string[];
  /**
   * How many photographs the book prints — B1978.
   *
   * Every published photograph of every day used to be printed, in upload
   * order, and one Saturday took seventeen of ungarn-2026's fifty pages.
   * This is the one question that paces a book: `"comprehensive"` prints
   * everything that survives the junk rules, `"balanced"` aims at about
   * {@link PHOTO_BUDGET_TARGETS.balanced} photographs and `"highlights"` at
   * about {@link PHOTO_BUDGET_TARGETS.highlights}, spread across the days in
   * proportion to what each day actually has.
   *
   * **Absent means comprehensive**, which is what every arrangement saved
   * before this existed printed — the owner's own decision: a book somebody
   * already arranged must not silently lose photographs when the planner
   * learns to pace. `initialBookOptions` starts a *new* book at
   * `"balanced"`, which is the same shape `includeCharts` already follows.
   *
   * Nothing is ever deleted: a photograph left out stays in the journal and
   * in the gallery, and the plan says which ones went and why
   * (`BookWarning`'s `left-out-*` codes), so the composer can put one back.
   */
  photoBudget?: PhotoBudget;
  /**
   * What a particular day should look like, where the owner has said.
   *
   * Keyed by the day's date, which is what a day *is* here: `getDays` groups
   * entries by date and the planner works from that grouping, so a slug would
   * name one update rather than the day a reader turns to.
   *
   * Absent, or a date not in here, means the planner decides — which is still
   * the normal case and still what most books will be. This is an override,
   * not a layout format: `paid/photobook/lib/photobook/plan.ts` opens by explaining why it
   * has no template system, and a day the owner has not touched must plan
   * exactly as it did before this existed.
   */
  days: Record<string, DayPlan>;
  /** The days' prose and the photo captions. Off gives a photo album with dates. */
  includeText: boolean;
  /** The two-page route spread. */
  includeMap: boolean;
  /**
   * How the route map is drawn. Absent means {@link DEFAULT_MAP_STYLE},
   * which is `"closeup"` — B1813's owner decision, and a change to what an
   * untouched arrangement prints: the route is projected with `d3-geo`, land
   * and water are drawn instead of a bare graticule, the transit legs in and
   * out are left out of the framing, the legs are gently curved, and every
   * place name is checked against every label already placed rather than only
   * against the previous stop in travel order.
   *
   * The others stay on offer. `"auto"` is the map every book printed before
   * B1813 had — kept, because somebody may want it back, but no longer what
   * a book gets by saying nothing. `"numbered"` is the close-up map with only
   * dots and numbers on it, the names moved to a margin list; `"chapters"`
   * names only the stops that open a country chapter and adds a small locator
   * inset; `"countries"` frames and fills the visited countries rather than
   * the route.
   *
   * **`"strip"` is not offered.** It is still in {@link MAP_STYLES} so a
   * stored arrangement naming it is honoured rather than refused, and its
   * drawing code is still in `render.ts`, but no composer row lists it: the
   * owner's idea was a rail down the *margin of every day page*, and what was
   * built is a whole route page that is not a map at all. Reaching that idea
   * means giving `BookPage`'s day variant the trip's route and its own index
   * — a different change, and its own ticket when somebody wants it.
   */
  mapStyle?: MapStyle;
  /**
   * Town and park names on the map — B2049. Off by default: the offline
   * bundle carries `towns` and `parks` (`lib/basemap.ts`) and the map never
   * painted either, so this is new ink on the page rather than a changed
   * default. Town labels are checked against the route's own stop labels
   * (`routeLabelPlacementsV2`) so a town name never overprints a stop name.
   */
  mapPlaces: boolean;
  /**
   * Named peaks on the map — B2049. Off by default, for the same reason
   * `mapPlaces` is: relief, rivers and lakes already print on every close-up
   * style, and this is the one basemap layer (`bundle.peaks`) that did not.
   */
  mapTerrain: boolean;
  /** The chapter divider that opens each country. */
  includeChapters: boolean;
  /** Who travelled, on the title page and in the colophon. */
  includeNames: boolean;
  /**
   * Who followed from home — the page of names when there are seven or more
   * of them, the two lines in the colophon when there are fewer (B2036).
   * Its own switch since B2037: who travelled is the owner's statement
   * about the trip and who followed is a list of contacts, and one switch
   * for both answered a question nobody had asked. Absent in a stored
   * arrangement means on, which is what every book printed before it.
   */
  includeFollowers: boolean;
  /**
   * The transport page — B2048. B1978 made it print whenever the trip
   * recorded how it moved, and `includeVehicles` only decides whether the
   * vehicles are drawn on it; the owner asked how to leave the page out and
   * there was no way. Absent in a stored arrangement means on.
   */
  includeTransport: boolean;
  /** The cost summary page. `initialBookOptions` turns this on for a first
   * visit to the order page exactly when the trip has a budget to show — B642. */
  includeCosts: boolean;
  /**
   * The chart pages — spend against the budget, and the trip's weather. B565.
   *
   * **Off in `DEFAULT_OPTIONS` below, and on in `initialBookOptions`
   * whenever there is something to chart — B642.** Somebody printing a book
   * of photographs may not want a page of charts in it, so this is the one
   * include-switch that adds pages rather than defending ones the book has
   * always had, and a trip with neither a budget nor `weatherData` still
   * starts off, exactly as it always has. But a trip that recorded *both* was
   * usually costed and measured on purpose, and the owner has gone to the
   * trouble already — so the order page's first visit turns this on for
   * them rather than leaving a page they earned unnoticed. Still a switch: a
   * saved arrangement, or a caller that skips the composer, is untouched by
   * this and gets the constant below.
   *
   * On, it prints what the trip actually recorded and nothing else: no costs
   * means no spend page, no `weatherData` means no weather page, and neither
   * means the switch quietly adds nothing.
   */
  includeCharts: boolean;
  /**
   * The party, drawn small at the foot of every chapter divider — B727.
   *
   * The walking figures are already on the title page and in the colophon
   * (`drawTravellers`), which is twice in a book of sixty pages. The owner
   * asked for them somewhere else too, and the chapter divider is the page
   * with the room: a country's name, its dates, and otherwise paper.
   *
   * Off by default, like every other switch that adds ink. It draws nothing
   * at all when the journal has described nobody (`source.figures` empty) or
   * when there are no chapter pages to draw them on — a switch that adds
   * nothing quietly is better than a page of decoration nobody asked for.
   */
  includeFigureMarks: boolean;
  /**
   * The way each leg was travelled, drawn on the transport page — B737.
   *
   * The travel scene's own vehicles (`lib/travel/vehicleShapes.ts`), which the
   * site has drawn on its front page since long before the book could. Off by
   * default like every other switch that adds ink, and it adds no page of its
   * own: the transport page already exists when a trip records how it moved,
   * and this puts a bus beside the word "bus" on it.
   */
  includeVehicles: boolean;
  /**
   * The photograph on the front cover, as a `MediaTile.src`.
   *
   * Absent means the planner picks, which is what every book did before this
   * existed — the first photograph of the first chapter, via `coverFor` in
   * `paid/photobook/lib/photobook/plan.ts`. Ignored the same way `hero` is when the named
   * photograph is no longer in the book: an arrangement outlives the entry it
   * was made against, and a cover that names a gap is worse than one nobody
   * chose.
   */
  cover?: string;
  /**
   * What is printed down the spine, when the owner has said — B1544.
   *
   * Absent means derive it, which is `spineTextFor()` in
   * `paid/photobook/lib/photobook/plan.ts`: the trip's title, and its start year appended
   * unless the title already carries it. That default is right for most
   * books and was wrong for the one that produced this field — a trip called
   * "Algarve 2026" printed as "Algarve 2026 · 2026" — but the deeper problem
   * was that the derived string was the only string available. The spine is
   * the one part of the object that lives on a shelf being read edge-on for
   * thirty years, and its owner is entitled to write it.
   *
   * `""` is not absence: it means the spine prints nothing at all — B2005.
   * `parseOptions` keeps it, and `spineTextFor` returns it unchanged.
   *
   * Capped at {@link MAX_SPINE_TEXT} characters, which is not a style rule:
   * the spine runs the height of the book, the smallest of which is 140 mm,
   * and type that outruns it is clipped at both ends by the trim. See the
   * constant.
   */
  spineText?: string;
  /**
   * Where a photograph is cropped from, when it is cropped at all — B513.
   *
   * Keyed by `MediaTile.src`, the same key `excludePhotos` and `DayPlan.photos`
   * use. `x` is a fraction across the photograph, `y` a fraction down it; a
   * photograph with no entry crops from its centre (0.5, 0.5), which is what
   * every photograph did before this existed.
   *
   * Lives here rather than on the photograph itself: the same picture prints
   * as a hero on one page and a quarter on another, and which point saves it
   * can differ between the two — see B513's decision record for why this is
   * not written into the entry's frontmatter.
   */
  focalPoints: Record<string, Focal>;
  /**
   * Sketch-quality title page variants for B1815's owner comparison — see
   * that ticket. Cited by id rather than by path on purpose: a task file
   * moves between lanes as it progresses, and the path this used to carry
   * broke `test/docs-links.test.ts` the moment B1815 reached `testing/`.
   *
   * Absent means `"journal"`, which is the one title page the book has always
   * had: type only, a rule, the dates. Every other value is a decision-branch
   * sketch, not a finished treatment — see `TITLE_STYLES` for the list.
   */
  titleStyle?: TitleStyle;
  /**
   * Whether a short introduction is printed on the title page itself, under
   * the dates and the names — B2028, the owner's decision of 2026-09-22.
   *
   * Absent means yes, which is what a book prints when nobody has said
   * otherwise. `false` keeps the introduction on a page of its own, as it was
   * before. Either way the text is only ever printed whole: a text too long
   * for the room the chosen title style leaves, or a style with no room at
   * all (`"fullbleed"`, `"grid"`), takes its own page whatever this says —
   * see `titleIntroLines` in `plan.ts`.
   */
  introOnTitle?: boolean;
  /**
   * Which photograph opens the title page, for the styles that put one there
   * (`"magazine"`, `"window"`, `"fullbleed"`) — a `MediaTile.src`, same
   * vocabulary as `cover` above. Absent means the planner picks: the trip's
   * own `cover` if the journal named one, else the first photograph whose
   * shape suits the slot — see `pickTitlePhoto` in `plan.ts`. Ignored the same
   * way `cover` is when the named photograph is no longer in the book.
   */
  titlePhoto?: string;
  /** Same idea as `titlePhoto`, for `"grid"`'s four panes. Named photographs
   * fill the panes in order; any panes left over are filled the same way
   * `titlePhoto` is. */
  titlePhotos?: readonly string[];
  /**
   * Sketch-quality chapter divider variants — same ticket, same caveat as
   * `titleStyle`. Absent means `"stats"`, today's country name, dates and
   * figures.
   */
  chapterStyle?: ChapterStyle;
  /**
   * The back cover's own layout — B2216, the owner review's "give some
   * options" for the last page.
   *
   * Absent means `"route"`, which is the one layout the back cover has always
   * had: the trip's own route line, its title, its dates and the party at the
   * foot — B1979. A book saved before this existed prints identically to
   * before. The others: `"photo"` fills the panel with one photograph and a
   * band of type at the foot; `"mosaic"` does the same with nine small
   * photographs, one per day where the trip has one; `"quiet"` is type only,
   * with no route and no party — there is no room for one on the other two,
   * and `"quiet"` was asked to have none.
   */
  backStyle?: BackStyle;
  /**
   * Which photograph the `"photo"` back style prints, when the owner has
   * said — the same vocabulary and the same "ignored, not an error" rule as
   * `titlePhoto`. Absent means the planner picks: the best-scoring
   * photograph the book actually prints that is not also the front cover's
   * own photograph, so the two panels of a closed book read differently.
   */
  backPhoto?: string;
  /** The helper's own pages and cover (free.ts), from a design's `layout`; replaces the planned pages. */
  free?: FreeLayout;
};

/** See `BookOptions.titleStyle`. */
export type TitleStyle =
  | "journal"
  | "magazine"
  | "window"
  | "tone"
  | "places"
  | "fullbleed"
  | "map"
  | "grid";

export const TITLE_STYLES: readonly TitleStyle[] = [
  "journal",
  "magazine",
  "window",
  "tone",
  "places",
  "fullbleed",
  "map",
  "grid",
];

/** See `BookOptions.chapterStyle`. */
export type ChapterStyle = "stats" | "typeonly" | "fullbleed" | "map";

export const CHAPTER_STYLES: readonly ChapterStyle[] = ["stats", "typeonly", "fullbleed", "map"];

/**
 * Sketch-quality day text-shape variants for B1815 — see `DayPlan.textForm`.
 *
 * Not `"auto"`: absence already means "the planner decides, as it always
 * has", the same convention `DayLayout` uses a literal `"auto"` member for
 * because a layout is always chosen from a menu that includes "let the
 * planner decide"; a text form is an override on top of whatever the planner
 * already does; there is nothing to name for "no override".
 *
 * `"fullbleed"` used to be a member here too: the shared photograph running
 * to 68% of the trim with the text kept to a quiet strip above it, never
 * over the image. The owner's verdict on it was "not good, text goes into
 * picture and is hard to read" — and looking at what it actually printed,
 * the photograph was not even reaching full bleed for an ordinary photo's
 * resolution, only a column-width crop with the day's own quiet strip still
 * sitting over the top of it, which is worse than the ordinary shared photo
 * it was meant to improve on. A genuine full-bleed photograph with legible
 * type on top of it needs a scrim or a paper strip whose contrast is
 * actually checked against the photograph under it — a per-photo measurement
 * this planner does not make anywhere else and should not start guessing at
 * here. Deleted rather than kept half-working; see B1815 for the fuller
 * account.
 */
/**
 * Where a day's words go — the owner's only choice about them since B2047:
 * beside the photographs ("runon-auto", the ordinary page), or on a page of
 * their own ("textpage", always honoured). "No text" is `DayPlan.text`.
 */
export type TextForm = "runon-auto" | "textpage";

export const TEXT_FORMS: readonly TextForm[] = ["runon-auto", "textpage"];

/**
 * How the planner actually sets a day's words — B2047. The two extra forms
 * are the planner's own decisions, read off the words: a few of them are set
 * large, a day that would run past one page takes the page in two columns.
 * They are drawn and previewed but never stored or offered; a stored
 * arrangement that once named one reads as the ordinary page.
 */
export type TextSetting = TextForm | "bigshort" | "twocolumn";

/** The shape an untouched day's words already take — the same thing absence
 * means, which is why `"runon-auto"` is the one the composer's picker opens
 * on (B1906's rule, B1912's row). Absence still means it in the *data*: a day
 * carries no key until somebody chooses. */
export const DEFAULT_TEXT_FORM: TextForm = "runon-auto";

/** A crop's anchor, both axes 0–1. See `BookOptions.focalPoints`. */
export type Focal = { x: number; y: number };

/**
 * One day's arrangement, as a person chose it.
 *
 * `layout` names the shape of the day rather than the shape of a page,
 * because that is the decision somebody is actually making — "this was the day
 * of the big picture" — and because it leaves the planner free to keep
 * deciding which page each part lands on, which hand it faces and where the
 * gutter is. Those are geometry, and geometry is not a thing to put in front
 * of somebody choosing photographs.
 */
export type DayPlan = {
  /**
   * The photographs to print for this day, as `MediaTile.src` values, in the
   * order they should appear.
   *
   * Absent means every photograph the day has, in the order the entries list
   * them — which is what the book did before this existed. An empty array
   * means the owner took them all out, and is not the same thing as absent.
   */
  photos?: string[];
  /**
   * Photographs that must be printed whatever the budget; the day stays
   * paced around them — B1982.
   *
   * `MediaTile.src` values, and a much smaller thing than `photos`: this
   * says "this one prints", not "this is the list". A day with `keep` is
   * still the planner's — it still gets a quota, the kept photographs are
   * taken out of that quota first and the rest of it is filled the usual
   * way. That is the difference from writing `photos`, which hands the
   * whole day over and stops the pacing dead: one tap of "keep this" on the
   * receipt used to add fourteen pages.
   *
   * A kept photograph is also never dropped as a near-duplicate or as junk
   * (`selectDayPhotos`, `paid/photobook/lib/photobook/source.ts`): those rules are guesses
   * about what is worth a page, and this is the owner's word.
   *
   * Ignored when the named photograph is not on the day, like `hero`.
   */
  keep?: string[];
  layout?: DayLayout;
  /**
   * Which photograph runs big, when the day has a page that runs big.
   *
   * A `MediaTile.src`, and only a hint: the planner decides *whether* this day
   * gets a hero at all — a chapter's first day and roughly every third after
   * it, or a day the owner set to `hero`. This says *which* photograph takes
   * it when one is going. Somebody looking at four pictures knows which is the
   * one; the planner only knows which is first.
   *
   * Ignored when the named photograph is not in the day's list, for the same
   * reason `photos` drops what no longer exists: an arrangement outlives the
   * entry it was made against.
   */
  hero?: string;
  /**
   * Whether this day's words may continue onto further pages when they do not
   * fit beside its photograph — B517, inverted by B1815.
   *
   * **Absent now means yes**, and that is the change: a day whose prose
   * overflows gets as many pages as the prose needs, the day's next
   * photograph riding along on the first continuation page. B517 shipped
   * this as an opt-in because "a day nobody has touched must plan exactly as
   * it did before this existed", and before it existed such a day was cut
   * short with a `text-truncated` warning. The owner's B1815 decision
   * overrules that: nothing a person wrote may be dropped, so the escape
   * hatch is the behaviour.
   *
   * `true` is therefore the same as absent, and is kept because stored
   * arrangements carry it.
   *
   * `false` is the only value that still changes anything: it asks for this
   * one day to stay on one page, accepting that its ending is not printed
   * and that the book warns about it. Nothing sets it today — it exists so
   * the decision remains the owner's rather than the planner's.
   *
   * Not doing, either way: shrinking the type to fit. B517 ruled that out
   * because every other page keeps one scale, and B1815 did not reopen it.
   */
  runOn?: boolean;
  /**
   * Leave this day out of the book entirely — B564. Its day page, its
   * photographs and its place in the chapter all go; a chapter left with no
   * remaining days prints no divider (`chaptersOf` never groups an empty
   * list). Absent or `false` is every day's behaviour before this existed.
   *
   * Deliberately not read by `routeView` or anything under "front matter": a
   * day the book leaves out is still a place the trip went, not a place it
   * did not, so the route map and the rest of the trip's own numbers are
   * unaffected.
   */
  excluded?: boolean;
  /**
   * Leave *this day's* prose out, while the rest of the book keeps its text
   * — B703.
   *
   * Absent means "as the book says", which is `BookOptions.includeText`.
   * `false` is the only other value that means anything: a day narrows the
   * book's decision and never widens it, so `text: true` on a book printed
   * without text prints nothing extra. That direction is deliberate — the
   * book-level switch is the one an owner sets once, and a day should not be
   * able to smuggle prose past it.
   *
   * It exists because a trip usually has two or three days whose words are
   * logistics — *drove four hours, arrived late* — among twenty that are
   * worth printing, and the only choice before this was all of them or none.
   */
  text?: boolean;
  /**
   * A named text-shape override for this day's own page(s) — B1815, sketch
   * quality for the owner's comparison, not a shipped choice.
   *
   * Absent is the ordinary day page, which since B1815 already runs on over
   * as many pages as the day's words need — see `runOn` above. So absence is
   * no longer the form that cuts; none of them is.
   *
   * - `"runon-auto"` — now exactly what absence does, kept as a name so a
   *   stored arrangement that chose it still plans, and so the composer can
   *   say out loud what the book is doing anyway.
   * - `"textpage"` — a day whose text does not fit one column loses its
   *   shared photograph; the photograph moves to the facing page instead.
   *   Declines back to the ordinary page when the words do not actually
   *   reach a reasonable share of the page this would otherwise spend.
   * - `"bigshort"` — set large and generous rather than as a small column,
   *   for a day of only a few words. Falls back to the ordinary page if the
   *   enlarged setting does not actually fit, and is a book-wide decision
   *   rather than a per-day one regardless of which day names it — see
   *   `planBook`'s `bigshortEligible`.
   * - `"twocolumn"` — the day's words take the whole page in two columns,
   *   with a remaining photograph moved beside them when the words leave it
   *   room, or to the facing page when they do not. Declines the same way
   *   `"textpage"` does when the words are too short to justify the page.
   */
  textForm?: TextForm;
};

export type DayLayout =
  /** The planner decides, as it always has. */
  | "auto"
  /** One photograph filling the paper, then the rest grouped. */
  | "hero"
  /** Every photograph on its own page, running to the outer edge. */
  | "single"
  /** Two to a page. */
  | "pair"
  /** Four to a page where the shapes allow it. */
  | "grid"
  /** The day's words and nothing else. */
  | "text";

export const DAY_LAYOUTS: readonly DayLayout[] = ["auto", "hero", "single", "pair", "grid", "text"];

export const DEFAULT_OPTIONS: BookOptions = {
  size: "square",
  coverType: "soft",
  locale: "en",
  excludePhotos: [],
  days: {},
  includeText: true,
  includeMap: true,
  includeChapters: true,
  includeNames: true,
  includeFollowers: true,
  includeTransport: true,
  includeCosts: true,
  // On since B1978, and an opt-out rather than an opt-in: the chart pages
  // print only what the trip actually recorded, so a trip with no budget and
  // no readings still gets no page out of this. It used to be off, which
  // meant a trip that was costed and measured on purpose printed neither
  // page unless somebody found the switch.
  includeCharts: true,
  includeFigureMarks: false,
  includeVehicles: false,
  mapPlaces: false,
  mapTerrain: false,
  focalPoints: {},
};

/**
 * The book a fresh visit to the order page starts from — B642.
 *
 * `DEFAULT_OPTIONS` above is the constant fallback for a caller that skips
 * the composer entirely (`planBook`'s own default parameter, and the tests
 * that build a book without one); this is what a person actually sees the
 * first time they open the order page for a trip. The composer passes it as
 * `usePersistedState`'s `initial` value, which only speaks when nothing has
 * been saved yet — a saved arrangement, `includeCosts` and `includeCharts`
 * included, is never touched by this.
 *
 * `includeCharts` turns on only when there is both a budget and weather to
 * chart; `includeCosts` turns on whenever there is a budget, whether or not
 * the trip was measured. A trip with neither starts both off, exactly as
 * `DEFAULT_OPTIONS` always has.
 */
export function initialBookOptions(
  locale: string,
  hasCosts: boolean,
  hasWeather: boolean,
  /** Whether anybody has been described, and whether any day says how it was
   * travelled — the two drawings, B756. */
  hasFigures = false,
  hasTransport = false,
  /**
   * Whether the trip crosses more than one country — B1908.
   *
   * `includeChapters` used to default on for every trip, which prints a
   * divider page for a single country repeating what the title page has just
   * said. It is `chaptersOf(days).length > 1`, decided from the trip's own
   * shape rather than asked as a yes/no about a page nobody has seen.
   */
  manyCountries = true,
): BookOptions {
  return {
    ...DEFAULT_OPTIONS,
    locale,
    // A new book is paced; a saved one is not — B1978. See
    // `BookOptions.photoBudget`: absent means comprehensive, and that is
    // exactly what every arrangement stored before this existed reads back
    // as, so nobody's book changes under them.
    photoBudget: "balanced",
    includeCosts: hasCosts,
    // Whatever there is to chart — B1978. It used to want both at once, so a
    // trip that was costed but never measured printed no spend curve.
    includeCharts: hasCosts || hasWeather,
    includeChapters: manyCountries,
    // Names follow the party — B1908. The same rule `includeFigureMarks`
    // already followed: on where the journal has described somebody, off
    // where it has not and the page would draw a heading over nothing.
    includeNames: hasFigures,
    // Followers do not depend on the party having been described — B2037.
    includeFollowers: true,
    includeTransport: true,
    // On where there is something to draw — B756.
    //
    // Both shipped off, on the reasoning that a switch which adds ink should
    // be asked for. That reasoning holds for a page of charts and fails for
    // these two: the owner who asked for them went through the questions,
    // was shown both tiles, and reported that the vehicles did not work. A
    // feature somebody has to find is a feature they do not have.
    //
    // The same rule `includeCharts` already follows, and the same safety: a
    // journal that has described nobody and a trip that never said how it
    // moved both start off, because there `hasFigures` and `hasTransport` are
    // false and the switches would draw nothing anyway. Still switches — a
    // saved arrangement is untouched by this, and the panel turns them off.
    includeFigureMarks: hasFigures,
    includeVehicles: hasTransport,
  };
}

/**
 * A ceiling on `excludePhotos`, past the trust boundary a request body
 * crosses to get here.
 *
 * 20,000 photographs is a trip nobody has taken through this codebase — the
 * example journal has five, a heavily ingested year-long trip has a few
 * thousand — so this is "generous", not "sized to the case at hand". A
 * `src` is a media path (`/user/media/trip/day/file.jpg`); 300 bytes is
 * several times the longest one this repo writes.
 */
/** A trip is days, not years of them; a book maxes out at 160 pages and a
 * volume split is the answer beyond that. Generous against any real journey. */
const MAX_DAYS = 2_000;
/** Nobody arranges a single day out of more photographs than this, and the
 * planner would not fit them on one day's pages if they tried. */
const MAX_PHOTOS_PER_DAY = 500;

const MAX_EXCLUDED_PHOTOS = 20_000;
const MAX_SRC_LENGTH = 300;
/** The grid title style has exactly four panes — see `BookOptions.titlePhotos`. */
export const MAX_TITLE_PHOTOS = 4;
/**
 * How long a spine title may be — B1544.
 *
 * Not a taste limit. `renderCover` sets the spine title rotated and centred
 * on the panel's full height and does not measure it against anything, so
 * text longer than the book is tall runs off both ends and is trimmed away.
 * The shortest book here is 140 mm tall, and the spine face is set at 7 pt or
 * less, where an average character is about 1.4 mm — call it a hundred
 * characters before the smallest book is in trouble. Sixty leaves room for
 * the wide-letter cases and is well past any title anybody writes.
 *
 * The number is enforced twice on purpose: `maxLength` on the composer's own
 * field, so it cannot be typed, and here, so it cannot be posted.
 */
export const MAX_SPINE_TEXT = 60;
/** One entry per photograph anybody has actually tapped, which is a small
 * fraction of a journal's photographs. Sized like `MAX_EXCLUDED_PHOTOS`
 * rather than smaller: both are the same shape of dictionary keyed by `src`,
 * and there is no reason a crop would be rarer than an exclusion. */
const MAX_FOCAL_POINTS = 20_000;

/**
 * Read options off a request body.
 *
 * Every field is checked against what the catalogue actually offers. An
 * unrecognised size is not "probably square", it is a request nobody wrote,
 * and the caller gets `null` rather than a book they did not ask for.
 *
 * `excludePhotos` gets the same treatment as everything else here — rejected
 * outright past the ceiling above, not truncated. Truncating would silently
 * un-exclude whatever got cut, printing photographs the owner asked to leave
 * out; refusing the whole request is the only answer that cannot do that.
 */
/**
 * The per-day overrides, checked one at a time.
 *
 * Rejects rather than repairs, like everything else here: a body that has been
 * tampered with, or written by a page from a different version, should be
 * refused whole rather than half-honoured. Silently dropping the days it could
 * not read would print a book missing the arrangement somebody spent an
 * evening on and say nothing about it.
 *
 * The **keys are dates and are validated as dates**, because a key from this
 * object is compared against `BookDay.date` and nothing else — it never
 * reaches a filesystem — but a loose `Record<string, …>` from a request body
 * is the shape that later grows into one. `YYYY-MM-DD` and no more.
 */
function parseDays(input: unknown): Record<string, DayPlan> | null {
  if (input === undefined) return {};
  if (typeof input !== "object" || input === null || Array.isArray(input)) return null;

  const entries = Object.entries(input as Record<string, unknown>);
  if (entries.length > MAX_DAYS) return null;

  const out: Record<string, DayPlan> = {};
  for (const [date, value] of entries) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;
    if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
    const day = value as Record<string, unknown>;

    const plan: DayPlan = {};
    if (day.layout !== undefined) {
      if (typeof day.layout !== "string" || !DAY_LAYOUTS.includes(day.layout as DayLayout)) {
        return null;
      }
      plan.layout = day.layout as DayLayout;
    }
    if (day.hero !== undefined) {
      if (typeof day.hero !== "string" || day.hero.length > MAX_SRC_LENGTH) return null;
      plan.hero = day.hero;
    }
    if (day.photos !== undefined) {
      if (!Array.isArray(day.photos) || day.photos.length > MAX_PHOTOS_PER_DAY) return null;
      if (!day.photos.every((s) => typeof s === "string" && s.length <= MAX_SRC_LENGTH)) return null;
      plan.photos = day.photos as string[];
    }
    if (day.keep !== undefined) {
      if (!Array.isArray(day.keep) || day.keep.length > MAX_PHOTOS_PER_DAY) return null;
      if (!day.keep.every((s) => typeof s === "string" && s.length <= MAX_SRC_LENGTH)) return null;
      plan.keep = day.keep as string[];
    }
    if (day.runOn !== undefined) {
      if (typeof day.runOn !== "boolean") return null;
      plan.runOn = day.runOn;
    }
    if (day.excluded !== undefined) {
      if (typeof day.excluded !== "boolean") return null;
      plan.excluded = day.excluded;
    }
    if (day.text !== undefined) {
      if (typeof day.text !== "boolean") return null;
      plan.text = day.text;
    }
    if (day.textForm !== undefined) {
      if (typeof day.textForm !== "string") return null;
      if (TEXT_FORMS.includes(day.textForm as TextForm)) {
        plan.textForm = day.textForm as TextForm;
      } else if (day.textForm !== "bigshort" && day.textForm !== "twocolumn") {
        // The two forms B2047 took back from the owner read as absence — the
        // ordinary page, which the planner now sets large or in columns by
        // itself. Anything else is not a text form at all.
        return null;
      }
    }
    // A day carrying none of these is the planner's again, and saying so by
    // leaving it out keeps the posted body honest about what was actually
    // chosen.
    if (
      plan.layout !== undefined ||
      plan.photos !== undefined ||
      plan.keep !== undefined ||
      plan.hero !== undefined ||
      plan.runOn !== undefined ||
      plan.excluded !== undefined ||
      plan.text !== undefined ||
      plan.textForm !== undefined
    ) {
      out[date] = plan;
    }
  }
  return out;
}

/**
 * The crop points, checked one at a time — rejected whole rather than
 * repaired, like `parseDays`: a body that named a bad point is a request
 * nobody wrote, not a request to leave that one photograph centred.
 */
function parseFocalPoints(input: unknown): Record<string, Focal> | null {
  if (input === undefined) return {};
  if (typeof input !== "object" || input === null || Array.isArray(input)) return null;

  const entries = Object.entries(input as Record<string, unknown>);
  if (entries.length > MAX_FOCAL_POINTS) return null;

  const isFraction = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n) && n >= 0 && n <= 1;

  const out: Record<string, Focal> = {};
  for (const [src, value] of entries) {
    if (src.length > MAX_SRC_LENGTH) return null;
    if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
    const { x, y } = value as Record<string, unknown>;
    if (!isFraction(x) || !isFraction(y)) return null;
    out[src] = { x, y };
  }
  return out;
}

export function parseOptions(input: unknown, sizes: readonly string[]): BookOptions | null {
  if (typeof input !== "object" || input === null) return null;
  const raw = input as Record<string, unknown>;
  const bool = (key: keyof BookOptions) =>
    typeof raw[key] === "boolean" ? (raw[key] as boolean) : null;

  const size = typeof raw.size === "string" && sizes.includes(raw.size) ? raw.size : null;
  // Absent means soft: every order stored before the cover could be chosen
  // was a softcover, so an old payload reads back as exactly what it was.
  const coverType: CoverType | null =
    raw.coverType === undefined
      ? "soft"
      : COVER_TYPES.includes(raw.coverType as CoverType)
        ? (raw.coverType as CoverType)
        : null;
  // Checked against what the book can actually print rather than against the
  // journal's own locale list: a journal may offer a language the book has no
  // words for, and printing English headings under a Hungarian title is a
  // better failure than refusing the order.
  const locale = typeof raw.locale === "string" && isBookLocale(raw.locale) ? raw.locale : null;
  const days = parseDays(raw.days);
  const focalPoints = parseFocalPoints(raw.focalPoints);
  // Both optional and both sketch-only for now (B1815): absent means the one
  // treatment the book has always had, exactly like `includeFigureMarks`
  // arriving after the route was already fixed — see there for why an
  // optional field is checked rather than defaulted-and-rejected.
  let titleStyle: TitleStyle | undefined;
  if (raw.titleStyle !== undefined) {
    if (typeof raw.titleStyle !== "string" || !TITLE_STYLES.includes(raw.titleStyle as TitleStyle)) return null;
    titleStyle = raw.titleStyle as TitleStyle;
  }
  let chapterStyle: ChapterStyle | undefined;
  if (raw.chapterStyle !== undefined) {
    if (typeof raw.chapterStyle !== "string" || !CHAPTER_STYLES.includes(raw.chapterStyle as ChapterStyle)) {
      return null;
    }
    chapterStyle = raw.chapterStyle as ChapterStyle;
  }
  // Optional and rejected rather than defaulted, the same rule as every
  // sketch-quality style above — B2216. Absent means "route", the layout
  // every book already has.
  let backStyle: BackStyle | undefined;
  if (raw.backStyle !== undefined) {
    if (typeof raw.backStyle !== "string" || !BACK_STYLES.includes(raw.backStyle as BackStyle)) return null;
    backStyle = raw.backStyle as BackStyle;
  }
  // Optional, and rejected rather than defaulted like every other field here:
  // a `cover` that fails the check is a request nobody wrote, not a request
  // for the planner's own pick — that is what leaving the key out is for.
  let cover: string | undefined;
  if (raw.cover !== undefined) {
    if (typeof raw.cover !== "string" || raw.cover.length > MAX_SRC_LENGTH) return null;
    cover = raw.cover;
  }
  // Same shape and same refuse-don't-repair rule as `cover` above.
  let titlePhoto: string | undefined;
  if (raw.titlePhoto !== undefined) {
    if (typeof raw.titlePhoto !== "string" || raw.titlePhoto.length > MAX_SRC_LENGTH) return null;
    titlePhoto = raw.titlePhoto;
  }
  // Same shape and same refuse-don't-repair rule again — B2216.
  let backPhoto: string | undefined;
  if (raw.backPhoto !== undefined) {
    if (typeof raw.backPhoto !== "string" || raw.backPhoto.length > MAX_SRC_LENGTH) return null;
    backPhoto = raw.backPhoto;
  }
  // Capped at the grid style's own four panes rather than at
  // `MAX_EXCLUDED_PHOTOS`: naming a fifth photograph here is not a bigger
  // request, it is a request nobody has a slot for.
  let titlePhotos: string[] | undefined;
  if (raw.titlePhotos !== undefined) {
    if (
      !Array.isArray(raw.titlePhotos) ||
      raw.titlePhotos.length > MAX_TITLE_PHOTOS ||
      !raw.titlePhotos.every((s) => typeof s === "string" && s.length <= MAX_SRC_LENGTH)
    ) {
      return null;
    }
    titlePhotos = raw.titlePhotos as string[];
  }
  // Refused rather than truncated, for the same reason `cover` is refused
  // rather than defaulted: a caller who sent sixty-one characters asked for
  // something, and quietly printing the first sixty of it onto a book is a
  // worse answer than saying no. Blank is kept out of the arrangement
  // entirely so it reads back as "derive it" — B1544.
  let spineText: string | undefined;
  if (raw.spineText !== undefined) {
    if (typeof raw.spineText !== "string" || raw.spineText.length > MAX_SPINE_TEXT) return null;
    // Blank survives as `""` rather than being dropped — B2005. An emptied
    // field is a decision ("print nothing down the spine"), and dropping it
    // read back as "derive the title", which is the one answer the person
    // had just taken away. Absent still means derive.
    spineText = raw.spineText.trim();
  }
  const excludePhotos =
    Array.isArray(raw.excludePhotos) &&
    raw.excludePhotos.length <= MAX_EXCLUDED_PHOTOS &&
    raw.excludePhotos.every((s) => typeof s === "string" && s.length <= MAX_SRC_LENGTH)
      ? (raw.excludePhotos as string[])
      : null;
  /**
   * A switch added after this route existed, and therefore optional — B727.
   *
   * Every other flag is required, and a body missing one is refused whole
   * rather than repaired: those have been in the schema since the beginning,
   * so a caller omitting one has misunderstood the request. `includeFigureMarks`
   * is different only in when it arrived — refusing every body written before
   * today would break every stored arrangement and every agent that ever
   * posted one, to insist on a decoration that is off by default anyway.
   * Absent means off, which is what it meant before it existed.
   */
  const figureMarks =
    raw.includeFigureMarks === undefined ? false : bool("includeFigureMarks");
  /** Optional for the same reason as the line above — B737 is newer still. */
  const vehicles = raw.includeVehicles === undefined ? false : bool("includeVehicles");
  /**
   * Optional the same way, and absent means *on* rather than off — B2028.
   * The introduction on the title page is what a book prints by default, so
   * an arrangement written before this switch existed means "yes", and only a
   * literal `false` takes it back to its own page. Kept in the arrangement
   * when it was sent, either way, so what a caller wrote reads back.
   */
  const introOnTitle = raw.introOnTitle === undefined ? undefined : bool("introOnTitle");
  /** Absent means on, like `introOnTitle` and for the same reason — B2037. */
  const followers = raw.includeFollowers === undefined ? true : bool("includeFollowers");
  /** Optional and absent means off — B2049, newer still than `includeVehicles`. */
  const mapPlaces = raw.mapPlaces === undefined ? false : bool("mapPlaces");
  /** Same as `mapPlaces`. */
  const mapTerrain = raw.mapTerrain === undefined ? false : bool("mapTerrain");
  const transport = raw.includeTransport === undefined ? true : bool("includeTransport");
  /** Optional for the same reason — this switch did not exist before B1813's
   * sketch variants. Absent means "auto", which is also what an unrecognised
   * value is rejected down to: a caller finding out an old app version wrote
   * something not in `MAP_STYLES` should be refused, not silently drawn as
   * the default map. */
  let mapStyle: MapStyle | undefined;
  if (raw.mapStyle !== undefined) {
    if (typeof raw.mapStyle !== "string" || !MAP_STYLES.includes(raw.mapStyle as MapStyle)) {
      return null;
    }
    mapStyle = raw.mapStyle as MapStyle;
  }

  /** Optional, and absent means comprehensive — B1978. Refused rather than
   * repaired when it is something else, the same rule `mapStyle` follows: a
   * caller naming a budget this version has never heard of asked for
   * something, and quietly printing everything instead is not it. */
  let photoBudget: PhotoBudget | undefined;
  if (raw.photoBudget !== undefined) {
    if (typeof raw.photoBudget !== "string" || !PHOTO_BUDGETS.includes(raw.photoBudget as PhotoBudget)) {
      return null;
    }
    photoBudget = raw.photoBudget as PhotoBudget;
  }

  const flags = {
    includeText: bool("includeText"),
    includeMap: bool("includeMap"),
    includeChapters: bool("includeChapters"),
    includeNames: bool("includeNames"),
    includeCosts: bool("includeCosts"),
    includeCharts: bool("includeCharts"),
  };
  if (
    !size ||
    !coverType ||
    !locale ||
    !excludePhotos ||
    !days ||
    !focalPoints ||
    figureMarks === null ||
    vehicles === null ||
    followers === null ||
    transport === null ||
    mapPlaces === null ||
    mapTerrain === null ||
    introOnTitle === null ||
    Object.values(flags).some((v) => v === null)
  ) {
    return null;
  }
  // Each of `flags`' values is checked non-null above, but that check does not
  // narrow the object's own type — hence the individual casts rather than one
  // spread, which is what TS actually complained about.
  return {
    size,
    coverType,
    locale,
    excludePhotos,
    days,
    focalPoints,
    includeText: flags.includeText as boolean,
    includeMap: flags.includeMap as boolean,
    includeChapters: flags.includeChapters as boolean,
    includeNames: flags.includeNames as boolean,
    includeFollowers: followers,
    includeTransport: transport,
    includeCosts: flags.includeCosts as boolean,
    includeCharts: flags.includeCharts as boolean,
    includeFigureMarks: figureMarks,
    includeVehicles: vehicles,
    mapPlaces,
    mapTerrain,
    ...(cover !== undefined ? { cover } : {}),
    ...(titlePhoto !== undefined ? { titlePhoto } : {}),
    ...(titlePhotos !== undefined ? { titlePhotos } : {}),
    ...(spineText !== undefined ? { spineText } : {}),
    ...(mapStyle !== undefined ? { mapStyle } : {}),
    ...(titleStyle !== undefined ? { titleStyle } : {}),
    ...(introOnTitle !== undefined ? { introOnTitle } : {}),
    ...(chapterStyle !== undefined ? { chapterStyle } : {}),
    ...(photoBudget !== undefined ? { photoBudget } : {}),
    ...(backStyle !== undefined ? { backStyle } : {}),
    ...(backPhoto !== undefined ? { backPhoto } : {}),
  };
}
