import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { isLive, orderTotal, quoteBooks, realOrdersByReference, submitBundlePrint } from "../engine/gelato.ts";
import type { ShippingAddress } from "../engine/providers.ts";
import type { PhotoFolder } from "../folder/read.ts";
import type { CheckLine } from "./check.ts";
import { changedSinceCheck, prepareOrder, priceLimitMinor, readOrder, type Bill, type FileHost, type OrderRecord } from "./order.ts";

/**
 * Several books in one Gelato order (PER-235): one parcel, one postage, one
 * free test and one press of Order. The same three steps and the same locks as
 * one book (`order.ts`), held for the whole bundle:
 *
 * 1. `prepareBundle`: every book is built and checked by its own
 *    `prepareOrder`, then Gelato prices all of them together. Nothing leaves the Mac.
 * 2. `submitBundleDraft`: every book's files go to the file host and Gelato
 *    gets one **draft** order with one line per book. Free; prints nothing.
 * 3. `submitBundleReal`: only from the owner's own press, with every lock
 *    open: a passed draft for exactly these files, no book changed or ordered
 *    since, `photobook.live`, and Gelato's bill under `photobook.priceLimitChf`.
 *    Each book's own record is then marked ordered, so it cannot go out alone too.
 *
 * The bundle lives in its own folder: `bundle.json` lists the books, and
 * `.photobook/bundle-order.json` is the record.
 */

export type BundleBookRecord = {
  dir: string;
  title: string;
  reference: string;
  files: { name: string; path: string; md5: string }[];
  pages: number;
  productUid: string;
  bookHash?: string;
  ok: boolean;
  lines: CheckLine[];
  printMinor?: number;
};

export type BundleRecord = {
  reference: string;
  books: BundleBookRecord[];
  quote: { printMinor: number; shipMinor: number; totalMinor: number; currency: string; shipmentMethodUid: string; country: string; days?: [number, number] } | { error: string };
  preparedAt: string;
  draft?: { providerRef: string; at: string; expiresAt: string; bill?: Bill };
  real?: { providerRef: string; at: string; ok: string };
};

const md5 = (file: string) => crypto.createHash("md5").update(fs.readFileSync(file)).digest("hex");

export function bundleRecordPath(bundleDir: string) {
  return path.join(bundleDir, ".photobook", "bundle-order.json");
}

export function readBundle(bundleDir: string): BundleRecord | null {
  try {
    return JSON.parse(fs.readFileSync(bundleRecordPath(bundleDir), "utf8")) as BundleRecord;
  } catch {
    return null;
  }
}

function writeBundle(bundleDir: string, record: BundleRecord) {
  fs.mkdirSync(path.dirname(bundleRecordPath(bundleDir)), { recursive: true });
  fs.writeFileSync(bundleRecordPath(bundleDir), JSON.stringify(record, null, 1) + "\n");
}

export async function prepareBundle(bundleDir: string, folders: PhotoFolder[], opts: { country?: string } = {}): Promise<BundleRecord> {
  if (!folders.length) throw new Error("the bundle has no books");
  if (new Set(folders.map((f) => f.dir)).size !== folders.length) throw new Error("the same book is in the bundle twice");
  const country = opts.country ?? "CH";
  // Checking a book again forgets its last order; a book that is already ordered stays out.
  const ordered = folders.filter((f) => readOrder(f.dir)?.real).map((f) => f.book.title);
  if (ordered.length) throw new Error(`already ordered: ${ordered.join(", ")}; take it out of the bundle`);
  const books: BundleBookRecord[] = [];
  for (const folder of folders) {
    const prepared = await prepareOrder(folder, { country });
    books.push({
      dir: folder.dir,
      title: folder.book.title,
      reference: prepared.reference,
      files: prepared.files,
      pages: prepared.pages,
      productUid: prepared.productUid,
      bookHash: prepared.bookHash,
      ok: prepared.check.ok,
      lines: prepared.check.lines,
    });
  }
  const quote = await quoteBooks(books.map((b) => ({ productUid: b.productUid, pageCount: b.pages })), country);
  const record: BundleRecord = {
    reference: `pbb-${crypto.randomBytes(6).toString("hex")}`,
    books: books.map((b, i) => ("error" in quote ? b : { ...b, printMinor: quote.printMinor[i] })),
    quote:
      "error" in quote
        ? { error: quote.error === "no_key" ? "no Gelato key" : quote.error }
        : {
            printMinor: quote.printMinor.reduce((a, b) => a + b, 0),
            shipMinor: quote.shipMinor,
            totalMinor: quote.printMinor.reduce((a, b) => a + b, 0) + quote.shipMinor,
            currency: quote.currency,
            shipmentMethodUid: quote.shipmentMethodUid,
            country,
            ...(quote.minDeliveryDays && quote.maxDeliveryDays ? { days: [quote.minDeliveryDays, quote.maxDeliveryDays] as [number, number] } : {}),
          },
    preparedAt: new Date().toISOString(),
  };
  writeBundle(bundleDir, record);
  return record;
}

function unchanged(record: BundleRecord): boolean {
  return record.books.every((b) => b.files.every((f) => fs.existsSync(f.path) && md5(f.path) === f.md5));
}

/** The first book that was edited after the bundle was checked, if any. */
function changedBook(record: BundleRecord, folders: PhotoFolder[]): string | null {
  for (const b of record.books) {
    const folder = folders.find((f) => f.dir === b.dir);
    if (!folder) return b.title;
    if (changedSinceCheck(folder, { bookHash: b.bookHash } as OrderRecord)) return b.title;
  }
  return null;
}

/** A book of the bundle that is already ordered (alone, or in another bundle). */
function orderedBook(record: BundleRecord): string | null {
  for (const b of record.books) {
    const own = readOrder(b.dir);
    if (own?.real && !own.real.ok.includes(record.reference)) return `${b.title} (Gelato ${own.real.providerRef})`;
  }
  return null;
}

/** Why the bundle's free test may not go out, or null. */
export function bundleDraftBlocked(record: BundleRecord | null, folders?: PhotoFolder[]): string | null {
  if (!record) return "prepare the order first";
  if (record.real) return `already ordered (Gelato ${record.real.providerRef}, ${record.real.at.slice(0, 10)})`;
  const bad = record.books.filter((b) => !b.ok).map((b) => b.title);
  if (bad.length) return `the check did not pass for: ${bad.join(", ")}`;
  if ("error" in record.quote) return `no Gelato price (${record.quote.error})`;
  if (folders) {
    const changed = changedBook(record, folders);
    if (changed) return `the book changed since it was checked: ${changed}; check again`;
  }
  if (!unchanged(record)) return "the files changed since they were checked; check again";
  return null;
}

/** Why a real order of the bundle may not go out, or null when every lock is open. */
export function bundleRealBlocked(record: BundleRecord | null, folders?: PhotoFolder[]): string | null {
  const draft = bundleDraftBlocked(record, folders);
  if (draft) return draft;
  const ordered = orderedBook(record!);
  if (ordered) return `already ordered: ${ordered}; take it out of the bundle`;
  if (!record!.draft) return "no draft order yet: Gelato has not checked these files";
  if (!isLive()) return 'real orders are off: "photobook": {"live": true} in ~/.config/photobook/config.json turns them on';
  const limit = priceLimitMinor();
  if (limit === null) return 'no price limit set: "photobook": {"priceLimitChf": <francs>} in ~/.config/photobook/config.json';
  if (!record!.draft.bill) return "Gelato's full price (with VAT) for the test is not known; send the free test again";
  if (record!.draft.bill.totalMinor > limit) return `the price ${(record!.draft.bill.totalMinor / 100).toFixed(2)} is over the limit ${(limit / 100).toFixed(2)}`;
  return null;
}

async function publishAll(record: BundleRecord, host: FileHost) {
  const urls: Record<string, string>[] = [];
  let expiresAt = "";
  // One link folder per book: every book has its own book-cover.pdf and book-interior.pdf.
  for (const b of record.books) {
    const published = await host.publish(b.files);
    urls.push(published.urls);
    if (!expiresAt || published.expiresAt < expiresAt) expiresAt = published.expiresAt;
  }
  return { urls, expiresAt };
}

function bundleOrderFor(record: BundleRecord, urls: Record<string, string>[], to: ShippingAddress) {
  const quote = record.quote as Exclude<BundleRecord["quote"], { error: string }>;
  return {
    reference: record.reference,
    books: record.books.map((b, i) => ({
      reference: b.reference,
      interiorUrl: urls[i]["book-interior.pdf"],
      coverUrl: urls[i]["book-cover.pdf"],
      pageCount: b.pages,
      productUid: b.productUid,
      copies: 1,
    })),
    to,
    test: true,
    shipmentMethodUid: quote.shipmentMethodUid,
    paymentRef: "owner-gelato-account",
  };
}

/** The free draft order for the whole bundle. */
export async function submitBundleDraft(bundleDir: string, folders: PhotoFolder[], host: FileHost, to: ShippingAddress): Promise<BundleRecord> {
  const record = readBundle(bundleDir);
  const blocked = bundleDraftBlocked(record, folders);
  if (blocked) throw new Error(blocked);
  const { urls, expiresAt } = await publishAll(record!, host);
  const result = await submitBundlePrint(bundleOrderFor(record!, urls, to), { draft: true });
  if ("error" in result) throw new Error(`Gelato did not take the draft: ${result.error}${result.message ? ` (${result.message})` : ""}`);
  const bill = (await orderTotal(result.providerRef)) ?? undefined;
  const next: BundleRecord = { ...record!, draft: { providerRef: result.providerRef, at: new Date().toISOString(), expiresAt, ...(bill ? { bill } : {}) } };
  writeBundle(bundleDir, next);
  return next;
}

/** The real order. Only the owner's own press on the bundle page calls this. */
export async function submitBundleReal(bundleDir: string, folders: PhotoFolder[], host: FileHost, to: ShippingAddress, ok: string): Promise<BundleRecord> {
  const record = readBundle(bundleDir);
  const blocked = bundleRealBlocked(record, folders);
  if (blocked) throw new Error(blocked);
  if (!ok.trim()) throw new Error("a real order needs the owner's OK, in words, with where it was given");
  const markBooks = (providerRef: string, at: string) => {
    for (const b of record!.books) {
      const own = readOrder(b.dir);
      if (!own || own.reference !== b.reference) continue;
      fs.writeFileSync(
        path.join(b.dir, ".photobook", "order.json"),
        JSON.stringify({ ...own, real: { providerRef, at, ok: `in the bundle ${record!.reference} (${ok})` } }, null, 1) + "\n",
      );
    }
  };
  // A page stopped after Gelato took the order, before it was written down: never order twice.
  const existing = await realOrdersByReference(record!.reference);
  if ("error" in existing) throw new Error(`could not ask Gelato whether this bundle is already ordered (${existing.error}); try again`);
  if (existing.length) {
    const at = existing[0].at || new Date().toISOString();
    writeBundle(bundleDir, { ...record!, real: { providerRef: existing[0].id, at, ok: "found at Gelato: ordered before, not written down here" } });
    markBooks(existing[0].id, at);
    throw new Error(`already ordered (Gelato ${existing[0].id}); nothing was ordered again`);
  }
  const { urls } = await publishAll(record!, host);
  const result = await submitBundlePrint(bundleOrderFor(record!, urls, to));
  if ("error" in result) throw new Error(`Gelato did not take the order: ${result.error}`);
  const at = new Date().toISOString();
  const next: BundleRecord = { ...record!, real: { providerRef: result.providerRef, at, ok } };
  writeBundle(bundleDir, next);
  markBooks(result.providerRef, at);
  return next;
}
