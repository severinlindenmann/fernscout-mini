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
    vi.fn(async (url: string, init: { body: string }) => {
      const body = JSON.parse(init.body);
      sentBodies.push(body);
      if (url.endsWith("orders:quote")) return new Response(JSON.stringify(QUOTE), { status: 200 });
      return new Response(JSON.stringify({ id: `gelato-${body.orderType}-1` }), { status: 200 });
    }),
  );
});
afterEach(() => {
  vi.unstubAllGlobals();
  delete process.env.PHOTOBOOK_CONFIG;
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
    expect(record.draft).toMatchObject({ providerRef: "gelato-draft-1" });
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
    expect(realOrderBlocked(readOrder(folder.dir))).toMatch(/33.40 is over the limit 20.00/);
    await expect(submitReal(folder.dir, host, TO, 1, "yes")).rejects.toThrow(/over the limit/);
    fs.writeFileSync(config, JSON.stringify({ photobook: { live: true, priceLimitChf: 50 } }));
    expect(realOrderBlocked(readOrder(folder.dir))).toBeNull();
    await expect(submitReal(folder.dir, host, TO, 1, " ")).rejects.toThrow(/owner's OK/);
    expect(sentBodies.filter((b) => b.orderType === "order")).toHaveLength(0);
  });
});
