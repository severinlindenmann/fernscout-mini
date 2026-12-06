import fs from "node:fs";
import path from "node:path";
import { applyElevationCredit, planBook, type BookSource } from "./plan";
import { bookStrings } from "./strings";
import { BOOK_SIZES, defaultSpec, productUidFor, type BookSpec } from "./spec";
import { applyRealCoverGeometry } from "./coverGeometry";
import { outputIntentFor, pdfxReadiness, readIcc } from "./pdfx";
import { renderBook, renderCover, renderVolume } from "./render";
import { printReadyImages } from "./images";
import { fetchRouteRelief, reliefPdfPlanes } from "./relief";
import { readJpeg, type JpegImage } from "./pdf.ts";
import type { BookOptions } from "./options";
import type { BookVolume } from "./plan";

/**
 * Options in, files out — the same three calls `scripts/photobook.ts` makes.
 *
 * Deliberately the same, and not a second pipeline: if the CLI and the button
 * produced different books, the preview HTML somebody approved would be
 * evidence about neither. This module is the CLI's middle, lifted out so a
 * route can call it, with the page count and the price as its only additions.
 *
 * ponytail: renders synchronously, in the request that pays. A 160-page book
 * is tens of seconds and hundreds of megabytes of JPEG copying. It is one
 * person pressing one button a few times a year, and a job queue is a
 * subsystem to run and recover. When that stops being true, the upgrade is to
 * respond first and mail when the files are on disk — the mail already carries
 * links rather than the PDF, so nothing else changes.
 */

/**
 * What an order is about to write to disk, before a page of it is drawn —
 * B1981.
 *
 * `order/route.ts` used to ask `storageRefusal(user, 1)`: literally "is there
 * room for one byte", against a build that writes hundreds of megabytes. A
 * journal a kilobyte under its ceiling passed that check and finished half a
 * gigabyte over it.
 *
 * The number is measured, not guessed — two real journeys off a real content
 * directory, a nine-day one and a three-week one:
 *
 * | trip | interior pages | bytes written |
 * | --- | --- | --- |
 * | nine days, 85 photographs | 50 | 148.4 MB (interior 72.7 + cover 1.6 + whole 74.1) |
 * | three weeks, 177 photographs | 102 | 326.2 MB (162.3 + 0.9 + 163.0) |
 *
 * 2.97 and 3.20 MB per page respectively — the interior twice, since
 * `book.pdf` duplicates it, plus a cover. 3.5 MB per page and 2 MB per
 * volume's cover rounds both up: an estimate that refuses a book which would
 * have fitted is a worse failure than one that lets a journal finish a few
 * per cent over, so this deliberately errs high and the ceiling is a ceiling
 * rather than a cliff.
 */
const BYTES_PER_INTERIOR_PAGE = 3_500_000;
const BYTES_PER_COVER = 2_000_000;

export function estimatedBookBytes(pages: number, volumes: number): number {
  return pages * BYTES_PER_INTERIOR_PAGE + volumes * BYTES_PER_COVER;
}

export function specFor(options: BookOptions): BookSpec {
  const size = BOOK_SIZES[options.size] ?? BOOK_SIZES["square"];
  return defaultSpec(size, options.coverType);
}

/**
 * The printing condition this instance's books declare, if the operator has
 * named one.
 *
 * **Deliberately not a profile shipped in this repository.** Under PDF/X-4 the
 * output intent describes where the file is going to be *printed*, not what
 * colour the content happens to be — Gelato names GRACoL 2006, another
 * printer names FOGRA51. Bundling one and defaulting to it would make every
 * book claim conformance against a condition its printer may not use, and a
 * false claim is worse than none: the claim is what stops anyone checking.
 *
 * So the operator drops the file their printer names beside the instance and
 * sets `PRINT_ICC_PROFILE` to it. With nothing set, a book is an ordinary PDF
 * with embedded fonts — which is most of the way there — and says so in its
 * readiness report rather than pretending.
 *
 * Read on every build rather than cached: it is one small file, and an
 * operator who has just installed a profile should not have to restart.
 */
function printOutputIntent(): ReturnType<typeof outputIntentFor> | undefined {
  const at = process.env.PRINT_ICC_PROFILE?.trim();
  if (!at) return undefined;
  try {
    return outputIntentFor(readIcc(new Uint8Array(fs.readFileSync(at))));
  } catch (err) {
    // Never fatal. A book that prints without an intent is worth far more
    // than an order that fails because a profile path has a typo in it.
    console.warn(`photobook: ignoring PRINT_ICC_PROFILE (${at}):`, (err as Error).message);
    return undefined;
  }
}

/**
 * One volume's route pages, fetched and encoded for `render.ts`'s minimal
 * PDF writer — B2217. Every route page in the interior *and* the cover share
 * this one map (`renderVolume`/`renderCover`/`renderBook` all read the same
 * `RenderOptions.relief`), so a route page's relief is fetched once here and
 * reused everywhere it draws, the same way `printReadyImages` shares one
 * re-encoded photograph across every placement of it.
 *
 * `enabled === false` returns an empty map without looking at a single page
 * — no fetch, no `sharp` call, nothing — which is the "absent, not broken"
 * contract every optional capability owes when it is off.
 */
/**
 * `reliefAssetsFor`'s own result, plus the real ground every relief frame it
 * actually fetched covers — B2260. `bounds` is what `applyElevationCredit`
 * needs to know which regional credits the colophon earned; kept separate
 * from `assets` because a relief raster and a lat/lng box serve two
 * different callers (the PDF image, and the colophon's own text).
 */
type ReliefAssets = {
  assets: Map<number, JpegImage>;
  bounds: { minLat: number; maxLat: number; minLng: number; maxLng: number }[];
};

async function reliefAssetsFor(
  volume: BookVolume,
  spec: BookSpec,
  enabled: boolean,
): Promise<ReliefAssets> {
  const assets = new Map<number, JpegImage>();
  const bounds: ReliefAssets["bounds"] = [];
  if (!enabled) return { assets, bounds };
  for (const page of volume.pages) {
    // Only the dedicated route page — not the title map, not the chapter
    // inset, not the back cover — per B2217's own "Work (as decided)".
    if (page.kind !== "route" || !page.mapTerrain) continue;
    const relief = await fetchRouteRelief(spec, page.points, page.half, page.mapStyle, undefined, true);
    if (!relief) continue;
    bounds.push(relief.bounds);
    const { baseJpeg, alpha, width, height } = await reliefPdfPlanes(relief);
    const base = readJpeg(baseJpeg);
    base.smask = { pixelWidth: width, pixelHeight: height, data: alpha };
    assets.set(page.number, base);
  }
  return { assets, bounds };
}

/**
 * fernscout-mini: the Fernscout version read the trip itself (`buildBookSource`)
 * and wrote into the journal's order folder. Here the caller hands over the
 * `BookSource` (from the standard photo folder) and the folder to write to, and
 * says how a photo's `file` becomes a path on disk.
 */
export type BuildInput = {
  source: BookSource;
  options: BookOptions;
  outDir: string;
  resolveFile: (file: string) => string;
  /** Shaded relief on route pages (fetches map tiles); off unless asked. */
  relief?: boolean;
};

export async function buildPhotobook(
  input: BuildInput,
): Promise<{ files: string[]; pages: number; volumes: number; missing: string[] }> {
  const { source, options, outDir: dir, resolveFile } = input;
  const spec = specFor(options);
  const book = planBook(source, spec, options);
  await applyRealCoverGeometry(book, productUidFor(options.size, options.coverType));
  fs.mkdirSync(dir, { recursive: true });

  // Matches `scripts/photobook.ts`'s `document`, output intent included —
  // that used to be the one thing the CLI could do and the button could not,
  // so a book ordered from the page could never claim PDF/X-4 however good
  // the file was.
  const intent = printOutputIntent();
  // The version is claimed only when the audit says every requirement is met,
  // which is the one place that flag may come from — a file claiming PDF/X-4
  // that a preflight then fails is worse than a file claiming nothing.
  const readiness = pdfxReadiness({
    outputIntent: Boolean(intent),
    fontsEmbedded: true,
    cmykContent: false,
    transparency: false,
  });
  const document = {
    title: book.title,
    author: source.travellers.join(" & "),
    subject: `${source.trip.start} to ${source.trip.end}`,
    creator: "fernscout-mini photobook",
    ...(intent ? { outputIntent: intent } : {}),
    ...(readiness.version ? { pdfxVersion: readiness.version } : {}),
  };

  const fromDisk = (file: string) => new Uint8Array(fs.readFileSync(resolveFile(file)));
  // B1172. Each photograph re-encoded to the size it is actually printed at,
  // once, before either renderer asks for it — the cover and the interior
  // share the map, so a photograph on both is converted once and embedded
  // twice. `renderVolume` is synchronous and `sharp` is not, which is why this
  // is a pass rather than a hook inside `loadAll`.
  const printReady = await printReadyImages(book, spec, fromDisk);
  const loadImage = (file: string) => printReady.get(file) ?? fromDisk(file);
  const files: string[] = [];
  const missing = new Set<string>();
  // B2217. Checked once for the whole book, the same as every other
  // capability gate — a journal's own opt-in, resolved against `owner`.
  const reliefEnabled = input.relief === true;

  // B2260. The colophon's own words, so `applyElevationCredit` below can
  // rebuild its map-credit paragraph in the book's own language once the
  // relief pre-pass says what it actually drew.
  const strings = bookStrings(options.locale);

  for (const volume of book.volumes) {
    const stem = book.volumes.length > 1 ? `v${volume.index}` : "book";
    // B2217. An async pre-pass, exactly the shape `printReadyImages` above
    // is: `renderVolume`/`renderCover`/`renderBook` are synchronous and
    // `sharp` (relief's own PNG/JPEG decode and encode) is not. Off, or a
    // volume with no relief-eligible route page, costs one empty map and no
    // network call at all.
    const { assets: relief, bounds: reliefBounds } = await reliefAssetsFor(volume, spec, reliefEnabled);
    // B2260 — the colophon's elevation credit is only known once this pass
    // has actually run: it names a region only when a relief frame really
    // touched it, not merely because `mapTerrain` is on.
    applyElevationCredit(volume, strings, source.mapCreditUrl, reliefBounds);
    const interior = renderVolume(volume, spec, { loadImage, document, relief });
    const cover = renderCover(volume, spec, { loadImage, document, relief });
    // B1180. The whole book in one file, cover first — the shape Gelato's own
    // template has and its uploader demands. Written beside the two halves
    // rather than instead of them: the halves are what the API submits and
    // what somebody takes to a different printer, and this is what a person
    // uploads to Gelato by hand.
    const whole = renderBook(volume, spec, { loadImage, document, relief });
    for (const file of [...interior.missing, ...cover.missing]) missing.add(file);
    fs.writeFileSync(path.join(dir, `${stem}-interior.pdf`), interior.pdf);
    fs.writeFileSync(path.join(dir, `${stem}-cover.pdf`), cover.pdf);
    fs.writeFileSync(path.join(dir, `${stem}.pdf`), whole.pdf);
    files.push(`${stem}-interior.pdf`, `${stem}-cover.pdf`, `${stem}.pdf`);
  }

  return {
    files,
    pages: book.volumes.reduce((n, v) => n + v.interiorPages, 0),
    volumes: book.volumes.length,
    missing: [...missing],
  };
}
