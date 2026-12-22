import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { isLive } from "../engine/gelato.ts";
import type { ShippingAddress } from "../engine/providers.ts";
import { readFolder, type PhotoFolder } from "../folder/read.ts";
import { readTrip } from "../folder/trip.ts";
import { bundleDraftBlocked, bundleRealBlocked, prepareBundle, readBundle, submitBundleDraft, submitBundleReal } from "../order/bundle.ts";
import { priceLimitMinor, readAddress, type FileHost } from "../order/order.ts";
import { TravelHost } from "../order/travel.ts";
import { confirmationFor, editorToken } from "./server.ts";

/**
 * The bundle page (PER-235): several finished books in one Gelato order. One
 * small server on BATTLEBOX, reached by a private link with the bundle's
 * token, exactly like the book editor. It only orders: the books are edited
 * on their own pages. Only the owner's own press of Order places a real
 * order; helpers never call /api/bundle/real.
 *
 * `bundle.json` in the bundle folder lists the books, paths from that folder:
 *   { "title": "Our trips", "books": [ { "content": "../korfu/content", "trip": "korfu-2024" }, { "folder": "../ungarn" } ] }
 */

export type BundleFile = { title: string; books: ({ content: string; trip: string } | { folder: string })[] };

export function readBundleFile(bundleDir: string): BundleFile {
  const file = path.join(bundleDir, "bundle.json");
  const parsed = JSON.parse(fs.readFileSync(file, "utf8")) as BundleFile;
  if (!Array.isArray(parsed.books) || !parsed.books.length) throw new Error(`${file} lists no books`);
  return parsed;
}

export async function loadBundleFolders(bundleDir: string): Promise<PhotoFolder[]> {
  const list = readBundleFile(bundleDir);
  const folders: PhotoFolder[] = [];
  for (const b of list.books) {
    folders.push("trip" in b ? await readTrip(path.resolve(bundleDir, b.content), b.trip) : await readFolder(path.resolve(bundleDir, b.folder)));
  }
  return folders;
}

export type BundleServerOptions = {
  dir: string;
  folders?: () => Promise<PhotoFolder[]>;
  host?: FileHost;
  address?: () => ShippingAddress | null;
};

const PAGE = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "editor", "bundle.html");
const STYLE = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "editor", "style.css");

export function bundleState(dir: string, folders: PhotoFolder[], address: () => ShippingAddress | null = readAddress) {
  const record = readBundle(dir);
  const to = address();
  let title = "Books";
  try {
    title = readBundleFile(dir).title || title;
  } catch {
    // The page says what is wrong when it checks.
  }
  return {
    title,
    books: record
      ? record.books.map((b) => ({ title: b.title, pages: b.pages, ok: b.ok, lines: b.lines.filter((l) => !l.ok).map((l) => `${l.what}: ${l.detail}`).slice(0, 4), printMinor: b.printMinor ?? null }))
      : folders.map((f) => ({ title: f.book.title, pages: null, ok: null, lines: [], printMinor: null })),
    checked: record ? { reference: record.reference, at: record.preparedAt, price: "error" in record.quote ? null : record.quote, error: "error" in record.quote ? record.quote.error : null } : null,
    draft: record?.draft ? { ref: record.draft.providerRef, at: record.draft.at, expiresAt: record.draft.expiresAt, bill: record.draft.bill ?? null } : null,
    real: record?.real ? { ref: record.real.providerRef, at: record.real.at } : null,
    draftBlocked: bundleDraftBlocked(record, folders),
    blocked: bundleRealBlocked(record, folders),
    live: isLive(),
    limitMinor: priceLimitMinor(),
    address: to ? `${to.name}, ${to.postcode} ${to.city} (${to.country})` : null,
  };
}

function send(res: http.ServerResponse, status: number, body: string | Buffer, type = "application/json") {
  res.writeHead(status, { "content-type": type, "cache-control": "no-store", "x-content-type-options": "nosniff", "referrer-policy": "no-referrer" });
  res.end(body);
}

async function body(req: http.IncomingMessage): Promise<unknown> {
  let raw = "";
  for await (const chunk of req) {
    raw += chunk;
    if (raw.length > 10_000) throw new Error("too large");
  }
  return raw ? JSON.parse(raw) : {};
}

/** One order at a time per bundle, so two quick presses cannot order twice. */
const ordering = new Set<string>();

export function createBundleServer(opts: BundleServerOptions): http.Server {
  const folders = opts.folders ?? (() => loadBundleFolders(opts.dir));
  const address = opts.address ?? readAddress;
  return http.createServer(async (req, res) => {
    try {
      const token = editorToken(opts.dir);
      const url = new URL(req.url ?? "/", "http://bundle");
      const cookie = /(?:^|;\s*)pbb=([^;]+)/.exec(req.headers.cookie ?? "")?.[1];
      const given = url.searchParams.get("t");
      const ok = (a: string | null | undefined) => Boolean(a) && a!.length === token.length && crypto.timingSafeEqual(Buffer.from(a!), Buffer.from(token));
      if (!ok(cookie) && !ok(given)) return send(res, 403, "This link needs the bundle's key.", "text/plain; charset=utf-8");
      if (ok(given) && !ok(cookie)) res.setHeader("set-cookie", `pbb=${token}; HttpOnly; SameSite=Strict; Path=/`);

      if (req.method === "GET" && url.pathname === "/") return send(res, 200, fs.readFileSync(PAGE), "text/html; charset=utf-8");
      if (req.method === "GET" && url.pathname === "/style.css") return send(res, 200, fs.readFileSync(STYLE), "text/css");
      const list = await folders();
      if (req.method === "GET" && url.pathname === "/api/bundle") return send(res, 200, JSON.stringify(bundleState(opts.dir, list, address)));
      if (req.method === "POST" && url.pathname === "/api/bundle/check") {
        try {
          await prepareBundle(opts.dir, list, { country: "CH" });
        } catch (error) {
          return send(res, 409, JSON.stringify({ error: (error as Error).message }));
        }
        return send(res, 200, JSON.stringify(bundleState(opts.dir, list, address)));
      }
      if (req.method === "POST" && url.pathname === "/api/bundle/draft") {
        const to = address();
        if (!to) return send(res, 409, JSON.stringify({ error: "no delivery address on this Mac yet (~/.config/photobook/address.json)" }));
        try {
          await submitBundleDraft(opts.dir, list, opts.host ?? new TravelHost(), to);
        } catch (error) {
          return send(res, 409, JSON.stringify({ error: (error as Error).message }));
        }
        return send(res, 200, JSON.stringify(bundleState(opts.dir, list, address)));
      }
      if (req.method === "POST" && url.pathname === "/api/bundle/real") {
        // The one call that costs money. Every lock is checked again here, never trusted from the page.
        if (ordering.has(opts.dir)) return send(res, 409, JSON.stringify({ error: "an order for these books is already on its way" }));
        const { confirm } = (await body(req)) as { confirm?: string };
        const record = readBundle(opts.dir);
        const blocked = bundleRealBlocked(record, list);
        if (blocked) return send(res, 409, JSON.stringify({ error: blocked }));
        const bill = record!.draft!.bill!;
        const expected = confirmationFor(bill.totalMinor);
        if ((confirm ?? "").trim() !== expected) return send(res, 400, JSON.stringify({ error: `type the price ${expected} to order` }));
        const to = address();
        if (!to) return send(res, 409, JSON.stringify({ error: "no delivery address on this Mac yet" }));
        const okText = `Ordered by the owner with the Order button on the private bundle page, ${new Date().toISOString()}, ${record!.books.length} books, ${bill.currency} ${expected}, typed "${expected}" (${(req.headers["user-agent"] ?? "unknown browser").slice(0, 120)})`;
        ordering.add(opts.dir);
        try {
          await submitBundleReal(opts.dir, list, opts.host ?? new TravelHost(), to, okText);
        } catch (error) {
          return send(res, 409, JSON.stringify({ error: (error as Error).message }));
        } finally {
          ordering.delete(opts.dir);
        }
        return send(res, 200, JSON.stringify(bundleState(opts.dir, list, address)));
      }
      return send(res, 404, "{}");
    } catch (error) {
      return send(res, 500, JSON.stringify({ error: (error as Error).message }));
    }
  });
}
