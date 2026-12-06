import { bigSlotScore, type BookPhoto } from "./plan.ts";
import { hammingDistance, isDuplicate } from "../app/ingest/hash.ts";

/*
 * From Fernscout's photobook/source.ts (the trip reader), only the part that
 * decides which photographs are printed. The trip reader itself is not carried
 * over: fernscout-mini reads the standard photo folder instead.
 */

// ---------------------------------------------------------------------------
// Which photographs are printed — B1978
// ---------------------------------------------------------------------------

/**
 * How many bits two photographs of one day may differ by and still be one
 * photograph, for the book.
 *
 * **Not `DUPLICATE_THRESHOLD`, and deliberately a different number.** At the
 * upload door a false positive destroys a photograph nobody knows was there,
 * so three bits is right there and stays. Here the loser is not deleted — it
 * stays on the day, in the gallery and in the journal, and only misses a
 * page — so the cost of being wrong is one frame of two near-identical ones.
 *
 * Twelve is measured rather than chosen: over the owner's 1,563 photographs,
 * within-day pairwise distance has a 1st percentile of 28 and random
 * cross-day pairs a 1st percentile of 46, so 12 sits in a gap about sixteen
 * bits wide and far under the noise floor. It finds 28 droppable frames in
 * the whole journal; at 3 it would find 7.
 */
export const BOOK_DUPLICATE_THRESHOLD = 12;

/** A photograph so dark and so flat that it is not a night shot, it is a
 * pocket. Both at once, because brightness alone takes the 128 deliberate
 * night photographs in this journal and entropy alone has no cut point at
 * all (B1956 measured that, and B1978 measured it again). */
const DARK_BRIGHTNESS = 0.08;
const FLAT_ENTROPY = 5;

/** Below this the photograph cannot fill even a grid cell honestly: 210 mm at
 * 300 dpi wants 2,480 px, and two photographs in the entire journal are under
 * 1,500. This is a floor against a screenshot or a thumbnail, not a quality
 * bar. */
const MIN_PRINTABLE_WIDTH = 1200;

/** What the selector knows about one candidate, beyond what the planner gets. */
export type Candidate = {
  photo: BookPhoto;
  /** The served derivative's dHash, when one has been measured. */
  phash?: string;
  brightness?: number;
  entropy?: number;
};

export type PhotoOmission = {
  code:
    | "left-out-duplicate"
    | "left-out-screenshot"
    | "left-out-document"
    | "left-out-dark"
    | "left-out-small";
  src: string;
  /** Developer prose. The person reads the localised line keyed by `code`. */
  detail: string;
};

/**
 * The photographs of one day that are worth a page, and the ones that are
 * not — B1978.
 *
 * Junk first, then near-duplicates among whatever survived, because a
 * screenshot that happens to resemble another screenshot should be reported
 * as a screenshot. Order is never changed: what comes back is the day's own
 * media order with holes in it, because the order a person wrote their day in
 * is the narrative and this function is not entitled to an opinion about it.
 *
 * The de-duplication is O(n²) within a day. At the journal's largest day —
 * forty photographs — that is 780 comparisons of two 32-character strings.
 * ponytail: no index, no clustering structure; add one if a day ever carries
 * thousands.
 */
export function selectDayPhotos(
  candidates: Candidate[],
  keep: ReadonlySet<string> = new Set(),
): {
  photos: BookPhoto[];
  omitted: PhotoOmission[];
} {
  const omitted: PhotoOmission[] = [];
  /** B1982 — a photograph the owner pinned is never dropped by these rules. */
  const pinned = (c: Candidate) => keep.has(c.photo.webSrc ?? c.photo.file);
  const drop = (c: Candidate, code: PhotoOmission["code"], detail: string) => {
    omitted.push({ code, src: c.photo.webSrc ?? c.photo.file, detail });
  };

  const kept: Candidate[] = [];
  let documents = 0;
  for (const c of candidates) {
    if (pinned(c)) {
      kept.push(c);
      continue;
    }
    const tags = c.photo.tags ?? [];
    if (tags.includes("screenshot")) {
      drop(c, "left-out-screenshot", "a screen, not a photograph");
      continue;
    }
    if (tags.includes("document")) {
      documents += 1;
      // The first is a memento — a ticket stub, a menu. The fifth is a
      // filing cabinet.
      if (documents > 1) {
        drop(c, "left-out-document", `the ${documents}th piece of paper photographed on this day`);
        continue;
      }
    }
    if (
      c.brightness !== undefined &&
      c.entropy !== undefined &&
      c.brightness < DARK_BRIGHTNESS &&
      c.entropy < FLAT_ENTROPY
    ) {
      drop(
        c,
        "left-out-dark",
        `brightness ${c.brightness.toFixed(3)} and entropy ${c.entropy.toFixed(2)} — dark and flat`,
      );
      continue;
    }
    if (c.photo.width < MIN_PRINTABLE_WIDTH) {
      drop(c, "left-out-small", `${c.photo.width}px wide, under the ${MIN_PRINTABLE_WIDTH}px floor`);
      continue;
    }
    kept.push(c);
  }

  /**
   * The winner of a cluster of near-identical frames: the one somebody
   * captioned, then the one whose subject suits a page best
   * (`bigSlotScore`, already written and already tuned), then the earliest —
   * which is the planner's own tie-break everywhere else.
   */
  const beats = (a: Candidate, b: Candidate): boolean => {
    const captioned = (c: Candidate) => (c.photo.caption ? 1 : 0);
    if (captioned(a) !== captioned(b)) return captioned(a) > captioned(b);
    const score = (c: Candidate) => bigSlotScore(c.photo) ?? -Infinity;
    return score(a) > score(b);
  };

  const survivors: Candidate[] = [];
  const winners: Candidate[] = [];
  for (const c of kept) {
    if (pinned(c)) {
      winners.push(c);
      survivors.push(c);
      continue;
    }
    const twin = c.phash
      ? winners.find((w) => w.phash && isDuplicate(w.phash, c.phash!, BOOK_DUPLICATE_THRESHOLD))
      : undefined;
    if (!twin) {
      winners.push(c);
      survivors.push(c);
      continue;
    }
    const distance = hammingDistance(twin.phash!, c.phash!);
    // A pinned twin holds its place however good the newcomer is: it is in
    // `winners` because the owner put it there — B1982.
    if (!pinned(twin) && beats(c, twin)) {
      // The newcomer is the better frame: it takes the cluster's place and
      // the one already in the book steps out. `survivors` keeps media
      // order, so the swap is by index rather than by push.
      survivors[survivors.indexOf(twin)] = c;
      winners[winners.indexOf(twin)] = c;
      drop(twin, "left-out-duplicate", `${distance} bits from ${c.photo.webSrc ?? c.photo.file}`);
    } else {
      drop(c, "left-out-duplicate", `${distance} bits from ${twin.photo.webSrc ?? twin.photo.file}`);
    }
  }

  return { photos: survivors.map((c) => c.photo), omitted };
}

