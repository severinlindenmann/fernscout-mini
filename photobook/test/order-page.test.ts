// The book page's order panel against a fake Gelato and file host: check, free test, and a real order that only the
// owner's typed confirmation on the page can place — once, for the book as it was checked.
import fs from "node:fs";
import type http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import { cleanFolder } from "../src/cleanup/clean";
import { createEditor, editorToken } from "../src/editor/server";
import { readFolder, type PhotoFolder } from "../src/folder/read";
import type { FileHost } from "../src/order/order";

const QUOTE = {
  quotes: [
    {
      products: [{ itemReferenceId: "book", price: 24.9, currency: "CHF" }],
      shipmentMethods: [{ shipmentMethodUid: "swiss_post_economy", price: 8.5, currency: "CHF", minDeliveryDays: 4, maxDeliveryDays: 7 }],
      expirationDateTime: "2099-01-01T00:00:00+00:00",
    },
  ],
};
const TO = { name: "Alex Example", line1: "Teststrasse 1", postcode: "3000", city: "Bern", country: "CH", email: "alex@example.test" };

const realFetch = globalThis.fetch;
let folder: PhotoFolder;
let config = "";
let server: http.Server;
let base = "";
let cookie = "";
const orders: Record<string, unknown>[] = [];
const host: FileHost = {
  async publish(files) {
    return { urls: Object.fromEntries(files.map((f) => [f.name, `https://files.example.test/${f.name}`])), expiresAt: "2099-01-02T00:00:00Z" };
  },
};

// The panel's JSON, read loosely in tests.
type Json = any;
const post = (p: string, body: unknown = {}): Promise<{ status: number; data: Json }> =>
  realFetch(`${base}${p}`, { method: "POST", headers: { "content-type": "application/json", cookie }, body: JSON.stringify(body) }).then(async (r) => ({ status: r.status, data: await r.json() }));
const get = (p: string): Promise<Json> => realFetch(`${base}${p}`, { headers: { cookie } }).then((r) => r.json());

beforeAll(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "photobook-order-page-"));
  fs.cpSync(path.join(process.cwd(), "example", "trip"), dir, { recursive: true, filter: (src) => !src.includes(".photobook") });
  folder = await readFolder(dir);
  await cleanFolder(folder);
  config = path.join(dir, "config.json");
  server = createEditor({ folder: async () => readFolder(dir), host, address: () => TO, sendRequest: async () => {} });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  cookie = `pb=${editorToken(dir)}`;
});
afterAll(() => server.close());

beforeEach(() => {
  process.env.GELATO_API_KEY = "test-key";
  process.env.PHOTOBOOK_CONFIG = config;
  fs.writeFileSync(config, JSON.stringify({ photobook: { live: true, priceLimitChf: 50 } }));
  orders.length = 0;
  // Gelato is fake; the editor itself is reached with the real fetch.
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init: { body: string }) => {
      const body = JSON.parse(init.body);
      if (url.endsWith("orders:quote")) return new Response(JSON.stringify(QUOTE), { status: 200 });
      orders.push(body);
      return new Response(JSON.stringify({ id: `gelato-${body.orderType}-${orders.length}` }), { status: 200 });
    }),
  );
});
afterEach(() => vi.unstubAllGlobals());

describe("the order panel", () => {
  test("check, free test, then a real order only with the typed price, and never twice", async () => {
    let state = await get("/api/order");
    expect(state.checked).toBeNull();
    expect(state.blocked).toMatch(/prepare the order first/);
    expect(state.address).toBe("Alex Example, 3000 Bern (CH)");

    state = (await post("/api/order/check")).data;
    expect(state.checked).toMatchObject({ ok: true, stale: false, price: { totalMinor: 3340, currency: "CHF" } });
    expect(state.blocked).toMatch(/no draft order yet/);
    expect((await post("/api/order/real", { confirm: "33.40" })).status).toBe(409);
    expect(orders).toHaveLength(0);

    state = (await post("/api/order/draft")).data;
    expect(state.draft.ref).toBe("gelato-draft-1");
    expect(orders[0]).toMatchObject({ orderType: "draft" });
    expect(state.blocked).toBeNull();

    // Without the typed price, or with another one, nothing is ordered.
    expect(await post("/api/order/real", {})).toMatchObject({ status: 400, data: { error: "type the price 33.40 to order" } });
    expect((await post("/api/order/real", { confirm: "33.4" })).status).toBe(400);
    expect(orders).toHaveLength(1);

    const real = await post("/api/order/real", { confirm: "33.40" });
    expect(real.status).toBe(200);
    expect(orders[1]).toMatchObject({ orderType: "order" });
    expect(real.data.real.ref).toBe("gelato-order-2");
    expect(real.data.blocked).toMatch(/already ordered/);

    // A second press orders nothing.
    expect((await post("/api/order/real", { confirm: "33.40" })).status).toBe(409);
    expect(orders).toHaveLength(2);
  });

  test("an edit after the check locks the test and the order until the book is checked again", async () => {
    await post("/api/order/check");
    await post("/api/order/draft");
    expect((await get("/api/order")).blocked).toBeNull();
    const before = orders.length;

    expect((await post("/api/edit", { op: "title", title: "A new title" })).status).toBe(200);
    const state = await get("/api/order");
    expect(state.checked.stale).toBe(true);
    expect(state.blocked).toMatch(/changed since it was checked/);
    expect((await post("/api/order/draft")).status).toBe(409);
    expect((await post("/api/order/real", { confirm: "33.40" })).status).toBe(409);
    expect(orders).toHaveLength(before);
  });

  test("real orders switched off or over the limit keep the button locked", async () => {
    await post("/api/order/check");
    await post("/api/order/draft");
    fs.writeFileSync(config, JSON.stringify({ photobook: {} }));
    expect((await get("/api/order")).blocked).toMatch(/real orders are off/);
    fs.writeFileSync(config, JSON.stringify({ photobook: { live: true, priceLimitChf: 20 } }));
    expect((await get("/api/order")).blocked).toMatch(/over the limit/);
    expect((await post("/api/order/real", { confirm: "33.40" })).status).toBe(409);
    expect(orders.filter((o) => o.orderType === "order")).toHaveLength(0);
  });

  test("without the book's key there is no order panel", async () => {
    const res = await realFetch(`${base}/api/order/real`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ confirm: "33.40" }) });
    expect(res.status).toBe(403);
  });
});
