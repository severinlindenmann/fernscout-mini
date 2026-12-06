import crypto from "node:crypto";
import { execFile } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";
import { assembleSource, bookChapters, kindOptions } from "../assemble.ts";
import { readFacts, workDir, PREVIEW_EDGE } from "../cleanup/measure.ts";
import { buildPhotobook, specFor } from "../engine/build.ts";
import type { BookOptions } from "../engine/options.ts";
import { planBook, type Photobook } from "../engine/plan.ts";
import { renderPreview } from "../engine/preview.ts";
import { quoteBookFor } from "../engine/quote.ts";
import { BOOK_SIZES, productUidFor, type CoverType } from "../engine/spec.ts";
import { designedOptions } from "../design.ts";
import { isLive } from "../engine/gelato.ts";
import { changedSinceCheck, prepareOrder, priceLimitMinor, readAddress, readOrder, realOrderBlocked, submitDraft, submitReal, type FileHost } from "../order/order.ts";
import type { ShippingAddress } from "../engine/providers.ts";
import { TravelHost } from "../order/travel.ts";
import type { PhotoFolder } from "../folder/read.ts";
import { applyOp, readEdits, writeEdits, type EditOp } from "./edits.ts";

/**
 * The book editor: one small server per book, on BATTLEBOX, reached by a
 * private link. Every request needs the book's token (in the link once, then a
 * cookie); the folder never leaves the Mac. The page (photobook/editor/) talks
 * to this JSON API; the pages themselves are the engine's own preview, so what
 * the editor shows is what the PDF prints.
 */

const PAGE_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "editor");
const STATIC: Record<string, string> = {
  "/": "index.html",
  "/app.js": "app.js",
  "/style.css": "style.css",
};
const TYPES: Record<string, string> = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css" };

export type EditorOptions = {
  folder: () => Promise<PhotoFolder>;
  /** Ticket to wake with "ask for a change" (`orch run send`). */
  ticket?: string;
  /** For tests: no `orch` call, the message is only stored. */
  sendRequest?: (text: string) => Promise<void>;
  /** Where the PDFs go for Gelato (travel.severin.io); tests pass a fake. */
  host?: FileHost;
  /** The delivery address; ~/.config/photobook/address.json unless given (tests). */
  address?: () => ShippingAddress | null;
};

/**
 * The order panel's view: the last check, the free test order, the real one,
 * and why the Order button is locked. Only the owner's own press on this page
 * places a real order; helpers never call /api/order/real.
 */
export function orderState(folder: PhotoFolder, address: () => ShippingAddress | null = readAddress) {
  const record = readOrder(folder.dir);
  const to = address();
  const limit = priceLimitMinor();
  return {
    checked: record
      ? {
          reference: record.reference,
          at: record.preparedAt,
          pages: record.pages,
          size: record.size,
          cover: record.cover,
          ok: record.check.ok,
          lines: record.check.lines,
          price: "error" in record.quote ? null : { totalMinor: record.quote.totalMinor, printMinor: record.quote.printMinor, shipMinor: record.quote.shipMinor, currency: record.quote.currency },
          stale: changedSinceCheck(folder, record),
        }
      : null,
    draft: record?.draft ? { ref: record.draft.providerRef, at: record.draft.at, expiresAt: record.draft.expiresAt, bill: record.draft.bill ?? null } : null,
    real: record?.real ? { ref: record.real.providerRef, at: record.real.at } : null,
    blocked: realOrderBlocked(record, folder),
    live: isLive(),
    limitMinor: limit,
    address: to ? `${to.name}, ${to.postcode} ${to.city} (${to.country})` : null,
  };
}

/** Books with a real order in flight (see /api/order/real). */
const ordering = new Set<string>();

/** The confirmation the owner types: the price as the page shows it, like "24.28". */
export function confirmationFor(totalMinor: number): string {
  return (totalMinor / 100).toFixed(2);
}

/** The book's token, made once and kept in `.photobook/editor.json`. */
export function editorToken(dir: string): string {
  const file = path.join(workDir(dir), "editor.json");
  try {
    return (JSON.parse(fs.readFileSync(file, "utf8")) as { token: string }).token;
  } catch {
    const token = crypto.randomBytes(18).toString("base64url");
    fs.mkdirSync(workDir(dir), { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ token }) + "\n", { mode: 0o600 });
    return token;
  }
}

/** The Gelato key from `~/.config/photobook/gelato.key` when the environment has none. */
export function loadGelatoKey(): void {
  if (process.env.GELATO_API_KEY) return;
  try {
    const key = fs.readFileSync(path.join(os.homedir(), ".config", "photobook", "gelato.key"), "utf8").trim();
    if (key) process.env.GELATO_API_KEY = key;
  } catch {
    // No key: prices say so.
  }
}

/** The kind's defaults, the chosen design, then the owner's size and cover (see design.ts). */
export function optionsFor(folder: PhotoFolder): BookOptions {
  return designedOptions(folder);
}

export function planFor(folder: PhotoFolder): { book: Photobook; options: BookOptions } {
  const options = optionsFor(folder);
  const book = planBook(assembleSource(folder), specFor(options), options);
  return { book, options };
}

type Price =
  | { state: "ok"; totalMinor: number; printMinor: number; shipMinor: number; currency: string; country: string; stale?: true; days?: [number, number] }
  | { state: "no_key" | "unavailable" | "unknown_country" | "unknown_product"; country: string };

async function priceFor(folder: PhotoFolder, book: Photobook, options: BookOptions): Promise<Price> {
  const country = readEdits(folder.dir).country || "CH";
  const quote = await quoteBookFor(book, options, country, { memo: true });
  if ("error" in quote) {
    if (quote.error === "provider_unavailable") return { state: quote.kind === "no_key" ? "no_key" : "unavailable", country };
    return { state: quote.error, country };
  }
  return {
    state: "ok",
    totalMinor: quote.totalMinor,
    printMinor: quote.printMinor,
    shipMinor: quote.shipMinor,
    currency: quote.currency,
    country,
    ...(quote.stale ? { stale: true as const } : {}),
    ...(quote.minDeliveryDays && quote.maxDeliveryDays ? { days: [quote.minDeliveryDays, quote.maxDeliveryDays] as [number, number] } : {}),
  };
}

/** Everything the page shows, in one answer. */
export async function editorState(folder: PhotoFolder) {
  const { book, options } = planFor(folder);
  const edits = readEdits(folder.dir);
  const chapters = bookChapters(folder);
  const inBook = new Set(chapters.flatMap((c) => c.photos));
  const byFile = new Map(folder.photos.map((p) => [p.file, p]));
  const source = assembleSource(folder);
  const captionOf = new Map(source.days.flatMap((d) => d.photos.map((p) => [p.file, p.caption ?? ""] as const)));
  let reasons: Record<string, string> = {};
  try {
    const cleanup = JSON.parse(fs.readFileSync(path.join(workDir(folder.dir), "cleanup.json"), "utf8")) as { leftOut: { file: string; code: string }[] };
    reasons = Object.fromEntries(cleanup.leftOut.map((l) => [l.file, l.code.replace("left-out-", "")]));
  } catch {
    // No clean-up yet.
  }
  const leftOut = folder.photos
    .filter((p) => !inBook.has(p.file))
    .map((p) => ({ file: p.file, why: edits.removed.includes(p.file) ? "removed" : reasons[p.file] ?? "left out" }));
  return {
    book: { title: source.trip.title, subtitle: source.trip.tagline ?? "", kind: folder.book.kind, language: folder.book.language },
    options: { size: options.size, cover: options.coverType },
    sizes: Object.values(BOOK_SIZES).map((s) => ({ id: s.id, name: s.name, covers: Object.keys(s.covers) })),
    pages: book.volumes.reduce((n, v) => n + v.interiorPages, 0),
    volumes: book.volumes.length,
    photos: book.photoCount,
    chapters: chapters.map((c) => ({
      key: c.key,
      title: c.title,
      intro: c.paragraphs.join("\n\n"),
      place: [c.location, c.country].filter(Boolean).join(", "),
      photos: c.photos.map((f) => ({ file: f, caption: captionOf.get(f) ?? "", portrait: (byFile.get(f)?.height ?? 0) > (byFile.get(f)?.width ?? 0) })),
    })),
    leftOut,
    warnings: book.warnings.filter((w) => !w.code.startsWith("left-out")).map((w) => w.detail),
    price: await priceFor(folder, book, options),
  };
}

const previewCache = new Map<string, Buffer>();

async function photoPreview(folder: PhotoFolder, file: string): Promise<Buffer> {
  const facts = readFacts(folder.dir)[file];
  if (facts && fs.existsSync(path.join(folder.dir, facts.preview))) return fs.readFileSync(path.join(folder.dir, facts.preview));
  const key = `${folder.dir}\0${file}`;
  let cached = previewCache.get(key);
  if (!cached) {
    cached = await sharp(path.join(folder.dir, file)).rotate().resize(PREVIEW_EDGE, PREVIEW_EDGE, { fit: "inside" }).jpeg({ quality: 80 }).toBuffer();
    previewCache.set(key, cached);
  }
  return cached;
}

function send(res: http.ServerResponse, status: number, body: string | Buffer, type = "application/json") {
  res.writeHead(status, { "content-type": type, "cache-control": "no-store", "x-content-type-options": "nosniff", "referrer-policy": "no-referrer" });
  res.end(body);
}

async function body(req: http.IncomingMessage): Promise<unknown> {
  let raw = "";
  for await (const chunk of req) {
    raw += chunk;
    if (raw.length > 100_000) throw new Error("too large");
  }
  return raw ? JSON.parse(raw) : {};
}

export function createEditor(opts: EditorOptions): http.Server {
  return http.createServer(async (req, res) => {
    try {
      const folder = await opts.folder();
      const token = editorToken(folder.dir);
      const url = new URL(req.url ?? "/", "http://editor");
      const cookie = /(?:^|;\s*)pb=([^;]+)/.exec(req.headers.cookie ?? "")?.[1];
      const given = url.searchParams.get("t");
      const ok = (a: string | null | undefined) =>
        Boolean(a) && a!.length === token.length && crypto.timingSafeEqual(Buffer.from(a!), Buffer.from(token));
      if (!ok(cookie) && !ok(given)) return send(res, 403, "This link needs the book's key.", "text/plain; charset=utf-8");
      if (ok(given) && !ok(cookie)) res.setHeader("set-cookie", `pb=${token}; HttpOnly; SameSite=Strict; Path=/`);

      if (req.method === "GET" && STATIC[url.pathname]) {
        const file = STATIC[url.pathname];
        return send(res, 200, fs.readFileSync(path.join(PAGE_DIR, file)), TYPES[path.extname(file)]);
      }
      if (req.method === "GET" && url.pathname === "/api/state") return send(res, 200, JSON.stringify(await editorState(folder)));
      if (req.method === "GET" && url.pathname === "/preview") {
        const { book } = planFor(folder);
        const html = renderPreview(book, workDir(folder.dir), (f) => path.join(folder.dir, f), (p) => `/photo?f=${encodeURIComponent(p.file)}`, { bare: true });
        return send(res, 200, html, "text/html; charset=utf-8");
      }
      if (req.method === "GET" && url.pathname === "/photo") {
        const file = url.searchParams.get("f") ?? "";
        if (!folder.photos.some((p) => p.file === file)) return send(res, 404, "{}");
        return send(res, 200, await photoPreview(folder, file), "image/jpeg");
      }
      if (req.method === "POST" && url.pathname === "/api/edit") {
        const op = (await body(req)) as EditOp;
        const known = new Set(folder.photos.map((p) => p.file));
        if (op.op === "size" && !BOOK_SIZES[op.size]) throw new Error(`no size ${op.size}`);
        try {
          writeEdits(folder.dir, applyOp(readEdits(folder.dir), op, bookChapters(folder), known));
        } catch (error) {
          return send(res, 400, JSON.stringify({ error: (error as Error).message }));
        }
        return send(res, 200, JSON.stringify(await editorState(folder)));
      }
      if (req.method === "POST" && url.pathname === "/api/ask") {
        const { text } = (await body(req)) as { text?: string };
        const wish = (text ?? "").trim().slice(0, 2000);
        if (!wish) return send(res, 400, JSON.stringify({ error: "write what should change" }));
        const file = path.join(workDir(folder.dir), "requests.json");
        let list: { at: string; text: string }[] = [];
        try {
          list = JSON.parse(fs.readFileSync(file, "utf8"));
        } catch {
          // First wish.
        }
        list.push({ at: new Date().toISOString(), text: wish });
        fs.writeFileSync(file, JSON.stringify(list, null, 1) + "\n");
        const message = `Photobook "${folder.book.title}" (${folder.dir}): the owner asks for a change in the editor: ${wish}`;
        if (opts.sendRequest) await opts.sendRequest(message);
        else if (opts.ticket) {
          await new Promise<void>((resolve) => execFile("orch", ["run", "send", opts.ticket!, "--kind", "message", message], () => resolve()));
        }
        return send(res, 200, JSON.stringify({ sent: Boolean(opts.ticket || opts.sendRequest), stored: list.length }));
      }
      if (req.method === "GET" && url.pathname === "/api/order") return send(res, 200, JSON.stringify(orderState(folder, opts.address)));
      if (req.method === "POST" && url.pathname === "/api/order/check") {
        await prepareOrder(folder, { country: readEdits(folder.dir).country || "CH" });
        return send(res, 200, JSON.stringify(orderState(folder, opts.address)));
      }
      if (req.method === "POST" && url.pathname === "/api/order/draft") {
        const record = readOrder(folder.dir);
        if (record && changedSinceCheck(folder, record)) return send(res, 409, JSON.stringify({ error: "the book changed since it was checked; check it again" }));
        const to = (opts.address ?? readAddress)();
        if (!to) return send(res, 409, JSON.stringify({ error: "no delivery address on this Mac yet (~/.config/photobook/address.json)" }));
        try {
          await submitDraft(folder.dir, opts.host ?? new TravelHost(), to);
        } catch (error) {
          return send(res, 409, JSON.stringify({ error: (error as Error).message }));
        }
        return send(res, 200, JSON.stringify(orderState(folder, opts.address)));
      }
      if (req.method === "POST" && url.pathname === "/api/order/real") {
        // The one call that costs money. Every lock is checked again here, not trusted from the page,
        // and one order at a time per book, so two quick presses cannot order twice.
        if (ordering.has(folder.dir)) return send(res, 409, JSON.stringify({ error: "an order for this book is already on its way" }));
        const { confirm } = (await body(req)) as { confirm?: string };
        const record = readOrder(folder.dir);
        const blocked = realOrderBlocked(record, folder);
        if (blocked) return send(res, 409, JSON.stringify({ error: blocked }));
        // The owner confirms Gelato's own bill for the test (VAT and surcharges included), never the quote.
        const bill = record!.draft!.bill!;
        const quote = { totalMinor: bill.totalMinor, currency: bill.currency };
        const expected = confirmationFor(quote.totalMinor);
        if ((confirm ?? "").trim() !== expected) return send(res, 400, JSON.stringify({ error: `type the price ${expected} to order` }));
        const to = (opts.address ?? readAddress)();
        if (!to) return send(res, 409, JSON.stringify({ error: "no delivery address on this Mac yet" }));
        const ok = `Ordered by the owner with the Order button on the private book page, ${new Date().toISOString()}, ${quote.currency} ${expected}, typed "${expected}" (${(req.headers["user-agent"] ?? "unknown browser").slice(0, 120)})`;
        ordering.add(folder.dir);
        try {
          await submitReal(folder.dir, opts.host ?? new TravelHost(), to, 1, ok);
        } catch (error) {
          return send(res, 409, JSON.stringify({ error: (error as Error).message }));
        } finally {
          ordering.delete(folder.dir);
        }
        return send(res, 200, JSON.stringify(orderState(folder, opts.address)));
      }
      if (req.method === "POST" && url.pathname === "/api/proof") {
        const { book, options } = planFor(folder);
        const outDir = path.join(workDir(folder.dir), "book");
        const result = await buildPhotobook({ source: assembleSource(folder), options, outDir, resolveFile: (f) => path.join(folder.dir, f) });
        return send(res, 200, JSON.stringify({ pages: result.pages, file: "/file/book.pdf", photos: book.photoCount }));
      }
      if (req.method === "GET" && url.pathname === "/file/book.pdf") {
        const pdf = path.join(workDir(folder.dir), "book", "book.pdf");
        if (!fs.existsSync(pdf)) return send(res, 404, "{}");
        return send(res, 200, fs.readFileSync(pdf), "application/pdf");
      }
      return send(res, 404, "{}");
    } catch (error) {
      return send(res, 500, JSON.stringify({ error: (error as Error).message }));
    }
  });
}

