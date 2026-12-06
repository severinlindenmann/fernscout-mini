import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { assembleSource } from "../assemble.ts";
import { loadServerConfig } from "../app/config.ts";
import { workDir } from "../cleanup/measure.ts";
import { planFor } from "../editor/server.ts";
import { buildPhotobook, specFor } from "../engine/build.ts";
import { applyRealCoverGeometry } from "../engine/coverGeometry.ts";
import { isLive, orderTotal, realOrdersByReference, submitBookPrint } from "../engine/gelato.ts";
import type { ShippingAddress } from "../engine/providers.ts";
import { quoteBookFor, type BookQuote } from "../engine/quote.ts";
import { BOOK_SIZES, productUidFor } from "../engine/spec.ts";
import type { PhotoFolder } from "../folder/read.ts";
import { checkBook, type CheckResult } from "./check.ts";

/**
 * Ordering, in two steps that are never merged:
 *
 * 1. `prepareOrder`: build the PDFs as the book stands, run the check, take a
 *    fresh Gelato price (never a remembered one). Nothing leaves the Mac.
 * 2. `submitDraft`: the files go to a public link that expires (a `FileHost`),
 *    and Gelato gets a **draft** order: it fetches and checks the files and
 *    prints nothing. Free.
 *
 * A real order (`submitReal`) has three locks, all needed: a passed draft for
 * exactly these files, `photobook.live: true` in ~/.config/photobook/config.json,
 * and the owner's OK recorded for this price, which must be under
 * `photobook.priceLimitChf` from the same file. This ticket never places one.
 */

export type PreparedOrder = {
  reference: string;
  dir: string;
  files: { name: string; path: string; md5: string }[];
  pages: number;
  productUid: string;
  size: string;
  cover: string;
  quote: BookQuote | { error: string };
  check: CheckResult;
  preparedAt: string;
  /** The book as planned when it was checked; a later edit changes it, and then nothing may be sent until it is checked again. */
  bookHash?: string;
};

/** Gelato's own bill for the free test: with VAT and every surcharge — the price the owner confirms. */
export type Bill = { totalMinor: number; vatMinor: number; currency: string };

export type OrderRecord = PreparedOrder & {
  draft?: { providerRef: string; at: string; urls: Record<string, string>; expiresAt: string; bill?: Bill };
  real?: { providerRef: string; at: string; ok: string };
};

/** Puts files on a public HTTPS link that expires; Gelato downloads from it. */
export interface FileHost {
  publish(files: { name: string; path: string }[]): Promise<{ urls: Record<string, string>; expiresAt: string }>;
}

const md5 = (file: string) => crypto.createHash("md5").update(fs.readFileSync(file)).digest("hex");

function orderPath(folder: string) {
  return path.join(workDir(folder), "order.json");
}

export function readOrder(folder: string): OrderRecord | null {
  try {
    return JSON.parse(fs.readFileSync(orderPath(folder), "utf8")) as OrderRecord;
  } catch {
    return null;
  }
}

function writeOrder(folder: string, record: OrderRecord) {
  fs.writeFileSync(orderPath(folder), JSON.stringify(record, null, 1) + "\n");
}

/** The shipping address, from ~/.config/photobook/address.json (private, never in the folder or git). */
export function readAddress(file = path.join(os.homedir(), ".config", "photobook", "address.json")): ShippingAddress | null {
  try {
    const a = JSON.parse(fs.readFileSync(file, "utf8")) as ShippingAddress;
    return a.name && a.line1 && a.city && a.postcode && a.country && a.email ? a : null;
  } catch {
    return null;
  }
}

/** A fingerprint of the book as it would print now: its options and every planned page. */
export function bookHash(folder: PhotoFolder): string {
  const { book, options } = planFor(folder);
  return crypto.createHash("sha256").update(JSON.stringify({ options, title: book.title, volumes: book.volumes })).digest("hex");
}

export async function prepareOrder(folder: PhotoFolder, opts: { country?: string } = {}): Promise<PreparedOrder> {
  const hash = bookHash(folder);
  const { book, options } = planFor(folder);
  const productUid = productUidFor(options.size, options.coverType);
  if (!productUid) throw new Error(`${options.size} has no ${options.coverType} cover at Gelato`);
  await applyRealCoverGeometry(book, productUid);
  if (book.volumes.length > 1) throw new Error("this book needs several volumes; ordering handles one volume for now");
  const dir = path.join(workDir(folder.dir), "order");
  fs.rmSync(dir, { recursive: true, force: true });
  const built = await buildPhotobook({ source: assembleSource(folder), options, outDir: dir, resolveFile: (f) => path.join(folder.dir, f) });
  const check = checkBook({
    book,
    spec: specFor(options),
    dir,
    files: built.files,
    missing: built.missing,
    iccProfile: Boolean(process.env.PRINT_ICC_PROFILE),
  });
  const quote = await quoteBookFor(book, options, opts.country ?? "CH");
  const files = ["book-cover.pdf", "book-interior.pdf"].map((name) => ({ name, path: path.join(dir, name), md5: md5(path.join(dir, name)) }));
  const prepared: PreparedOrder = {
    reference: `pb-${crypto.randomBytes(6).toString("hex")}`,
    dir,
    files,
    pages: built.pages,
    productUid,
    size: BOOK_SIZES[options.size].name,
    cover: options.coverType,
    quote: "error" in quote ? { error: quote.kind === "no_key" ? "no Gelato key" : quote.kind ?? quote.error } : quote,
    check,
    preparedAt: new Date().toISOString(),
    bookHash: hash,
  };
  writeOrder(folder.dir, prepared);
  return prepared;
}

function orderFor(prepared: PreparedOrder, urls: Record<string, string>, to: ShippingAddress, copies: number) {
  const quote = prepared.quote as BookQuote;
  const size = Object.values(BOOK_SIZES).find((s) => s.name === prepared.size)!;
  return {
    reference: prepared.reference,
    title: prepared.reference,
    interiorUrl: urls["book-interior.pdf"],
    coverUrl: urls["book-cover.pdf"],
    interiorMd5: prepared.files.find((f) => f.name === "book-interior.pdf")!.md5,
    coverMd5: prepared.files.find((f) => f.name === "book-cover.pdf")!.md5,
    pageCount: prepared.pages,
    trimWidthMm: size.trimWidthMm,
    trimHeightMm: size.trimHeightMm,
    copies,
    to,
    test: true,
    productUid: prepared.productUid,
    shipmentMethodUid: quote.shipmentMethodUid,
    // The owner pays Gelato from their own account; there is no shop payment to point to.
    paymentRef: "owner-gelato-account",
  };
}

function unchanged(prepared: PreparedOrder): boolean {
  return prepared.files.every((f) => fs.existsSync(f.path) && md5(f.path) === f.md5);
}

/** True when the book was edited after `record` was checked (the built files are then an older book). */
export function changedSinceCheck(folder: PhotoFolder, record: PreparedOrder): boolean {
  return Boolean(record.bookHash) && record.bookHash !== bookHash(folder);
}

/** The free draft order: Gelato fetches and checks the files, prints nothing. */
export async function submitDraft(folder: string, host: FileHost, to: ShippingAddress): Promise<OrderRecord> {
  const record = readOrder(folder);
  if (!record) throw new Error("prepare the order first");
  if (!record.check.ok) throw new Error("the check did not pass; fix the book and prepare again");
  if ("error" in record.quote) throw new Error(`no Gelato price (${record.quote.error}); a draft needs the price's postage`);
  if (!unchanged(record)) throw new Error("the files changed since they were checked; prepare again");
  const { urls, expiresAt } = await host.publish(record.files);
  const result = await submitBookPrint(orderFor(record, urls, to, 1), { draft: true });
  if ("error" in result) throw new Error(`Gelato did not take the draft: ${result.error}${result.message ? ` (${result.message})` : ""}`);
  // Gelato's own bill for this draft is the full price (VAT, surcharges); the quote has neither.
  const bill = (await orderTotal(result.providerRef)) ?? undefined;
  const next: OrderRecord = { ...record, draft: { providerRef: result.providerRef, at: new Date().toISOString(), urls, expiresAt, ...(bill ? { bill } : {}) } };
  writeOrder(folder, next);
  return next;
}

export function priceLimitMinor(): number | null {
  const limit = loadServerConfig().features.photobook.priceLimitChf;
  return typeof limit === "number" && limit > 0 ? Math.round(limit * 100) : null;
}

/**
 * Why a real order may not go out, or null when every lock is open. The
 * caller still needs the owner's OK in words (`ok`), recorded with the order.
 */
export function realOrderBlocked(record: OrderRecord | null, folder?: PhotoFolder): string | null {
  if (!record) return "prepare the order first";
  // One real order per checked book: ordering again means checking (and testing) again.
  if (record.real) return `already ordered (Gelato ${record.real.providerRef}, ${record.real.at.slice(0, 10)}); check the book again to order another`;
  if (folder && changedSinceCheck(folder, record)) return "the book changed since it was checked; check it again";
  if (!record.draft) return "no draft order yet: Gelato has not checked these files";
  if (!unchanged(record)) return "the files changed since the draft; prepare and draft again";
  if (!isLive()) return 'real orders are off: "photobook": {"live": true} in ~/.config/photobook/config.json turns them on';
  const limit = priceLimitMinor();
  if (limit === null) return 'no price limit set: "photobook": {"priceLimitChf": <francs>} in ~/.config/photobook/config.json';
  if ("error" in record.quote) return "no price";
  if (!record.draft.bill) return "Gelato's full price (with VAT) for the test is not known; send the free test again";
  if (record.draft.bill.totalMinor > limit) return `the price ${(record.draft.bill.totalMinor / 100).toFixed(2)} is over the limit ${(limit / 100).toFixed(2)}`;
  return null;
}

export async function submitReal(folder: string, host: FileHost, to: ShippingAddress, copies: number, ok: string): Promise<OrderRecord> {
  const record = readOrder(folder);
  const blocked = realOrderBlocked(record);
  if (blocked) throw new Error(blocked);
  if (!ok.trim()) throw new Error("a real order needs the owner's OK, in words, with where it was given");
  // Gelato may already have this book: a page stopped after Gelato took the order but before it was written down.
  // Not knowing is a reason to stop, never to order.
  const existing = await realOrdersByReference(record!.reference);
  if ("error" in existing) throw new Error(`could not ask Gelato whether this book is already ordered (${existing.error}); try again`);
  if (existing.length) {
    writeOrder(folder, { ...record!, real: { providerRef: existing[0].id, at: existing[0].at || new Date().toISOString(), ok: "found at Gelato: ordered before, not written down here" } });
    throw new Error(`already ordered (Gelato ${existing[0].id}); nothing was ordered again`);
  }
  const { urls } = await host.publish(record!.files);
  const result = await submitBookPrint(orderFor(record!, urls, to, copies));
  if ("error" in result) throw new Error(`Gelato did not take the order: ${result.error}`);
  const next: OrderRecord = { ...record!, real: { providerRef: result.providerRef, at: new Date().toISOString(), ok } };
  writeOrder(folder, next);
  return next;
}
