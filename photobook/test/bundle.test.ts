// Several books in one Gelato order (PER-235), against a fake Gelato and file host: one check and price for all,
// one free test with one line per book, and one real order that only the owner's typed price can place, once.
import fs from "node:fs";
import type http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import { bookChapters } from "../src/assemble";
import { cleanFolder } from "../src/cleanup/clean";
import { createBundleServer } from "../src/editor/bundle";
import { applyOp, readEdits, writeEdits } from "../src/editor/edits";
import { editorToken } from "../src/editor/server";
import { buildGelatoBundleRequest } from "../src/engine/providers";
import { readFolder } from "../src/folder/read";
import { readOrder, realOrderBlocked, type FileHost } from "../src/order/order";

const TO = { name: "Alex Example", line1: "Teststrasse 1", postcode: "3000", city: "Bern", country: "CH", email: "alex@example.test" };
const BILL = { receipts: [{ totalInclVat: 63.2, totalVat: 4.74, currency: "CHF", isCalculated: true }] };

const realFetch = globalThis.fetch;
let root = "";
let bundleDir = "";
let books: string[] = [];
let config = "";
let server: http.Server;
let base = "";
let cookie = "";
let published = 0;
const orders: Record<string, any>[] = [];
const quotes: Record<string, any>[] = [];
let filed: { id: string; orderReferenceId: string; orderType: string; fulfillmentStatus: string }[] = [];
const host: FileHost = {
  async publish(files) {
    published += 1;
    return { urls: Object.fromEntries(files.map((f) => [f.name, `https://files.example.test/${published}/${f.name}`])), expiresAt: "2099-01-02T00:00:00Z" };
  },
};

type Json = any;
const post = (p: string, body: unknown = {}): Promise<{ status: number; data: Json }> =>
  realFetch(`${base}${p}`, { method: "POST", headers: { "content-type": "application/json", cookie }, body: JSON.stringify(body) }).then(async (r) => ({ status: r.status, data: await r.json() }));
const get = (p: string): Promise<Json> => realFetch(`${base}${p}`, { headers: { cookie } }).then((r) => r.json());

beforeAll(async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "photobook-bundle-"));
  books = ["one", "two"].map((name) => path.join(root, name));
  for (const dir of books) {
    fs.cpSync(path.join(process.cwd(), "example", "trip"), dir, { recursive: true, filter: (src) => !src.includes(".photobook") });
    await cleanFolder(await readFolder(dir));
  }
  bundleDir = path.join(root, "bundle");
  fs.mkdirSync(bundleDir);
  fs.writeFileSync(path.join(bundleDir, "bundle.json"), JSON.stringify({ title: "Two trips", books: [{ folder: "../one" }, { folder: "../two" }] }));
  config = path.join(root, "config.json");
  server = createBundleServer({ dir: bundleDir, host, address: () => TO });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  cookie = `pbb=${editorToken(bundleDir)}`;
});
afterAll(() => server.close());

beforeEach(() => {
  process.env.GELATO_API_KEY = "test-key";
  process.env.PHOTOBOOK_CONFIG = config;
  fs.writeFileSync(config, JSON.stringify({ photobook: { live: true, priceLimitChf: 100 } }));
  orders.length = 0;
  quotes.length = 0;
  filed = [];
  published = 0;
  for (const dir of [...books, bundleDir]) fs.rmSync(path.join(dir, ".photobook", dir === bundleDir ? "bundle-order.json" : "order.json"), { force: true });
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: { body: string }) => {
      if (!init?.body) return new Response(JSON.stringify(BILL), { status: 200 });
      const body = JSON.parse(init.body);
      if (url.endsWith("orders:quote")) {
        quotes.push(body);
        return new Response(
          JSON.stringify({
            quotes: [
              {
                products: body.products.map((p: { itemReferenceId: string }, i: number) => ({ itemReferenceId: p.itemReferenceId, price: 24.9 + i, currency: "CHF" })),
                shipmentMethods: [{ shipmentMethodUid: "swiss_post_economy", price: 10.5, currency: "CHF", minDeliveryDays: 7, maxDeliveryDays: 15 }],
                expirationDateTime: "2099-01-01T00:00:00+00:00",
              },
            ],
          }),
          { status: 200 },
        );
      }
      if (url.endsWith("orders:search")) return new Response(JSON.stringify({ orders: filed.filter((o) => body.orderReferenceIds.includes(o.orderReferenceId)) }), { status: 200 });
      orders.push(body);
      const id = `gelato-${body.orderType}-${orders.length}`;
      filed.push({ id, orderReferenceId: String(body.orderReferenceId), orderType: String(body.orderType), fulfillmentStatus: "created" });
      return new Response(JSON.stringify({ id }), { status: 200 });
    }),
  );
});
afterEach(() => vi.unstubAllGlobals());

describe("one order for several books", () => {
  test("the request has one line per book, one address and one postage", () => {
    const req = buildGelatoBundleRequest({
      reference: "pbb-1",
      books: ["a", "b"].map((r) => ({ reference: r, interiorUrl: `https://x/${r}/i.pdf`, coverUrl: `https://x/${r}/c.pdf`, pageCount: 28, productUid: "uid", copies: 1 })),
      to: TO,
      test: true,
      shipmentMethodUid: "swiss_post_economy",
      paymentRef: "owner-gelato-account",
    });
    const body = req.body as Json;
    expect(body.orderType).toBe("draft");
    expect(body.items.map((i: Json) => i.itemReferenceId)).toEqual(["a-book", "b-book"]);
    expect(body.items[1].files).toEqual([{ type: "cover", url: "https://x/b/c.pdf" }, { type: "default", url: "https://x/b/i.pdf" }]);
    expect(body.shippingAddress).toMatchObject({ firstName: "Alex", lastName: "Example", country: "CH" });
    expect(() => buildGelatoBundleRequest({ ...(req as Json), books: [], reference: "x", to: TO, test: true, shipmentMethodUid: "s", paymentRef: "p" })).toThrow();
  });

  test("check, one free test, then one real order only with the typed price, and never twice", async () => {
    let state = await get("/api/bundle");
    expect(state.title).toBe("Two trips");
    expect(state.books).toHaveLength(2);
    expect(state.blocked).toMatch(/prepare the order first/);

    const checked = await post("/api/bundle/check");
    expect(checked.data.error).toBeUndefined();
    state = checked.data;
    expect(quotes.at(-1)!.products).toHaveLength(2);
    expect(state.books.every((b: Json) => b.ok)).toBe(true);
    expect(state.checked.price).toMatchObject({ printMinor: 2490 + 2590, shipMinor: 1050, totalMinor: 2490 + 2590 + 1050, days: [7, 15] });
    expect(state.blocked).toMatch(/no draft order yet/);
    expect((await post("/api/bundle/real", { confirm: "63.20" })).status).toBe(409);
    expect(orders).toHaveLength(0);

    state = (await post("/api/bundle/draft")).data;
    expect(orders).toHaveLength(1);
    expect(orders[0]).toMatchObject({ orderType: "draft" });
    expect(orders[0].items).toHaveLength(2);
    expect(orders[0].items[0].files[0].url).not.toBe(orders[0].items[1].files[0].url);
    expect(state.draft.bill).toEqual({ totalMinor: 6320, vatMinor: 474, currency: "CHF" });
    expect(state.blocked).toBeNull();

    expect(await post("/api/bundle/real", {})).toMatchObject({ status: 400, data: { error: "type the price 63.20 to order" } });
    expect((await post("/api/bundle/real", { confirm: "60.30" })).status).toBe(400);
    expect(orders).toHaveLength(1);

    const real = await post("/api/bundle/real", { confirm: "63.20" });
    expect(real.status).toBe(200);
    expect(orders).toHaveLength(2);
    expect(orders[1]).toMatchObject({ orderType: "order" });
    expect(orders[1].items).toHaveLength(2);
    expect(real.data.real.ref).toBe("gelato-order-2");

    // Each book now counts as ordered: it cannot go out alone, nor in the bundle again.
    for (const dir of books) {
      const own = readOrder(dir)!;
      expect(own.real!.providerRef).toBe("gelato-order-2");
      expect(realOrderBlocked(own)).toMatch(/already ordered/);
    }
    expect((await post("/api/bundle/real", { confirm: "63.20" })).status).toBe(409);
    expect((await post("/api/bundle/check")).data.error).toMatch(/already ordered/);
    expect(orders).toHaveLength(2);
  });

  test("an edit of one book after the check locks the test and the order", async () => {
    await post("/api/bundle/check");
    await post("/api/bundle/draft");
    expect((await get("/api/bundle")).blocked).toBeNull();
    const folder = await readFolder(books[1]);
    const known = new Set(folder.photos.map((p) => p.file));
    writeEdits(books[1], applyOp(readEdits(books[1]), { op: "title", title: "A new title" }, bookChapters(folder), known));
    const state = await get("/api/bundle");
    expect(state.blocked).toMatch(/changed since it was checked/);
    expect((await post("/api/bundle/draft")).status).toBe(409);
    expect((await post("/api/bundle/real", { confirm: "63.20" })).status).toBe(409);
    expect(orders.filter((o) => o.orderType === "order")).toHaveLength(0);
    writeEdits(books[1], { ...readEdits(books[1]), title: undefined } as Json);
  });

  test("over the price limit or switched off, the button stays locked", async () => {
    await post("/api/bundle/check");
    await post("/api/bundle/draft");
    fs.writeFileSync(config, JSON.stringify({ photobook: { live: true, priceLimitChf: 50 } }));
    expect((await get("/api/bundle")).blocked).toMatch(/over the limit/);
    fs.writeFileSync(config, JSON.stringify({ photobook: { priceLimitChf: 100 } }));
    expect((await get("/api/bundle")).blocked).toMatch(/real orders are off/);
    expect((await post("/api/bundle/real", { confirm: "63.20" })).status).toBe(409);
    expect(orders.filter((o) => o.orderType === "order")).toHaveLength(0);
  });

  test("Gelato already has this bundle: nothing is ordered again", async () => {
    await post("/api/bundle/check");
    await post("/api/bundle/draft");
    filed.push({ id: "gelato-order-earlier", orderReferenceId: orders[0].orderReferenceId, orderType: "order", fulfillmentStatus: "created" });
    const res = await post("/api/bundle/real", { confirm: "63.20" });
    expect(res).toMatchObject({ status: 409, data: { error: "already ordered (Gelato gelato-order-earlier); nothing was ordered again" } });
    expect(orders).toHaveLength(1);
    expect(readOrder(books[0])!.real!.providerRef).toBe("gelato-order-earlier");
  });

  test("without the bundle's key there is no page", async () => {
    const res = await realFetch(`${base}/api/bundle/real`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ confirm: "63.20" }) });
    expect(res.status).toBe(403);
  });
});
