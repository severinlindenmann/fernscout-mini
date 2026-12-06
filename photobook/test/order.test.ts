import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import { cleanFolder } from "../src/cleanup/clean";
import { pdfFacts } from "../src/order/check";
import { prepareOrder, readOrder, realOrderBlocked, submitDraft, submitReal, type FileHost } from "../src/order/order";
import { readFolder, type PhotoFolder } from "../src/folder/read";

/**
 * Ordering against a fake Gelato (fetch stubbed) and a fake file host: the
 * check, a fresh price, a draft that is a draft whatever the config says, and
 * the locks on a real order. Nothing here reaches Gelato.
 */

const QUOTE = {
  quotes: [
    {
      products: [{ itemReferenceId: "book", price: 24.9, currency: "CHF" }],
      shipmentMethods: [{ shipmentMethodUid: "swiss_post_economy", price: 8.5, currency: "CHF", minDeliveryDays: 4, maxDeliveryDays: 7 }],
      expirationDateTime: "2099-01-01T00:00:00+00:00",
    },
  ],
};
const BILL = { receipts: [{ totalInclVat: 36.11, totalVat: 2.71, currency: "CHF", isCalculated: true }] };
const TO = { name: "Alex Example", line1: "Teststrasse 1", postcode: "3000", city: "Bern", country: "CH", email: "alex@example.test" };

let folder: PhotoFolder;
let config = "";
const sentBodies: Record<string, unknown>[] = [];
const host: FileHost & { published: string[] } = {
  published: [],
  async publish(files) {
    this.published.push(...files.map((f) => f.name));
    return { urls: Object.fromEntries(files.map((f) => [f.name, `https://files.example.test/x7/${f.name}`])), expiresAt: "2099-01-02T00:00:00Z" };
  },
};

beforeAll(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "photobook-order-"));
  fs.cpSync(path.join(process.cwd(), "example", "trip"), dir, { recursive: true, filter: (src) => !src.includes(".photobook") });
  folder = await readFolder(dir);
  await cleanFolder(folder);
  config = path.join(dir, "config.json");
});

beforeEach(() => {
  process.env.GELATO_API_KEY = "test-key";
  process.env.PHOTOBOOK_CONFIG = config;
  fs.writeFileSync(config, JSON.stringify({ photobook: {} }));
  sentBodies.length = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: { body: string }) => {
      // Gelato's bill for an order: VAT and a surcharge on top of the quote (33.40 -> 36.11).
      if (!init?.body) return new Response(JSON.stringify(BILL), { status: 200 });
      const body = JSON.parse(init.body);
      if (url.endsWith("orders:search")) return new Response(JSON.stringify({ orders: [] }), { status: 200 });
      sentBodies.push(body);
      if (url.endsWith("orders:quote")) return new Response(JSON.stringify(QUOTE), { status: 200 });
      return new Response(JSON.stringify({ id: `gelato-${body.orderType}-1` }), { status: 200 });
    }),
  );
});
afterEach(() => {
  vi.unstubAllGlobals();
  // Back to "no config" (vitest.config.ts), never the Mac's own file.
  process.env.PHOTOBOOK_CONFIG = path.join(os.tmpdir(), "photobook-tests-no-config.json");
});

describe("ordering", () => {
  test("prepare builds the files, passes the check and takes a fresh price", async () => {
    const prepared = await prepareOrder(folder);
    expect(prepared.check.ok).toBe(true);
    expect(prepared.check.lines.map((l) => l.what)).toEqual(["page count", "interior file", "cover and spine", "photos", "resolution", "colours"]);
    expect(prepared.quote).toMatchObject({ totalMinor: 3340, currency: "CHF", shipmentMethodUid: "swiss_post_economy" });
    expect(pdfFacts(fs.readFileSync(path.join(prepared.dir, "book-interior.pdf"))).pages).toBe(prepared.pages + 2);
    expect(sentBodies[0]).toMatchObject({ recipient: { country: "CH" } });
  });

  test("the draft is a draft even when real orders are switched on", async () => {
    fs.writeFileSync(config, JSON.stringify({ photobook: { live: true, priceLimitChf: 100 } }));
    await prepareOrder(folder);
    const record = await submitDraft(folder.dir, host, TO);
    const order = sentBodies.find((b) => "orderType" in b)!;
    expect(order).toMatchObject({ orderType: "draft", items: [{ pageCount: record.pages, quantity: 1 }] });
    expect((order.items as { files: { type: string; url: string }[] }[])[0].files).toEqual([
      { type: "cover", url: "https://files.example.test/x7/book-cover.pdf" },
      { type: "default", url: "https://files.example.test/x7/book-interior.pdf" },
    ]);
    expect(record.draft).toMatchObject({ providerRef: "gelato-draft-1", bill: { totalMinor: 3611, vatMinor: 271, currency: "CHF" } });
    expect(readOrder(folder.dir)?.draft?.providerRef).toBe("gelato-draft-1");
  });

  test("no draft from changed files, and none after a failed check", async () => {
    const prepared = await prepareOrder(folder);
    fs.appendFileSync(path.join(prepared.dir, "book-cover.pdf"), "\n% changed");
    await expect(submitDraft(folder.dir, host, TO)).rejects.toThrow(/files changed/);
    await prepareOrder(folder);
    const record = readOrder(folder.dir)!;
    fs.writeFileSync(path.join(folder.dir, ".photobook", "order.json"), JSON.stringify({ ...record, check: { ok: false, lines: [] } }));
    await expect(submitDraft(folder.dir, host, TO)).rejects.toThrow(/check did not pass/);
  });

  test("a real order stays locked until draft, live switch, price limit and the owner's OK all agree", async () => {
    await prepareOrder(folder);
    expect(realOrderBlocked(readOrder(folder.dir))).toMatch(/no draft order yet/);
    await submitDraft(folder.dir, host, TO);
    expect(realOrderBlocked(readOrder(folder.dir))).toMatch(/real orders are off/);
    fs.writeFileSync(config, JSON.stringify({ photobook: { live: true } }));
    expect(realOrderBlocked(readOrder(folder.dir))).toMatch(/no price limit/);
    fs.writeFileSync(config, JSON.stringify({ photobook: { live: true, priceLimitChf: 20 } }));
    expect(realOrderBlocked(readOrder(folder.dir))).toMatch(/36.11 is over the limit 20.00/);
    await expect(submitReal(folder.dir, host, TO, 1, "yes")).rejects.toThrow(/over the limit/);
    fs.writeFileSync(config, JSON.stringify({ photobook: { live: true, priceLimitChf: 50 } }));
    expect(realOrderBlocked(readOrder(folder.dir))).toBeNull();
    await expect(submitReal(folder.dir, host, TO, 1, " ")).rejects.toThrow(/owner's OK/);
    expect(sentBodies.filter((b) => b.orderType === "order")).toHaveLength(0);
  });
});

describe("the file host on travel.severin.io", () => {
  test("uploads each PDF with the sync token and its checksum, and gives back the public links", async () => {
    vi.unstubAllGlobals();
    const { TravelHost } = await import("../src/order/travel");
    const http = await import("node:http");
    const crypto = await import("node:crypto");
    const got: { url: string; auth: string; sha: string; bytes: Buffer }[] = [];
    const server = http.createServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const c of req) chunks.push(c as Buffer);
      got.push({ url: req.url!, auth: req.headers.authorization!, sha: String(req.headers["x-sha256"]), bytes: Buffer.concat(chunks) });
      res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ expires: 4102444800 }));
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const base = `http://127.0.0.1:${(server.address() as { port: number }).port}/a/travel`;
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "photobook-host-"));
    fs.writeFileSync(path.join(dir, "book-cover.pdf"), "%PDF-1.7 cover");
    try {
      const host = new TravelHost(base, async () => "secret-sync-token");
      const r = await host.publish([{ name: "book-cover.pdf", path: path.join(dir, "book-cover.pdf") }]);
      expect(got).toHaveLength(1);
      expect(got[0].url).toMatch(/^\/a\/travel\/api\/print\/[A-Za-z0-9_-]{32}\/book-cover\.pdf$/);
      expect(got[0].auth).toBe("Bearer secret-sync-token");
      expect(got[0].bytes.toString()).toBe("%PDF-1.7 cover");
      expect(got[0].sha).toBe(crypto.createHash("sha256").update("%PDF-1.7 cover").digest("hex"));
      expect(r.urls["book-cover.pdf"]).toBe(`${base}/print/${got[0].url.split("/")[5]}/book-cover.pdf`);
      expect(r.expiresAt).toBe("2100-01-01T00:00:00.000Z");
    } finally {
      server.close();
    }
  });
});
