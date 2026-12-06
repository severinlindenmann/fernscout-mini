import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../src/engine/gelato", () => ({ quoteBook: vi.fn() }));

import { quoteBookFor } from "../src/engine/quote";
import { quoteBook } from "../src/engine/gelato";
import { DEFAULT_OPTIONS } from "../src/engine/options";
import type { Photobook } from "../src/engine/plan";

/**
 * The price on the pay button, and the two things B1980 let it do.
 *
 * It may be *remembered* — the composer asked for it a moment ago and the
 * printer cannot have changed its mind in 400 ms. And when the printer stops
 * answering it may be shown as the last price we were given, marked stale,
 * rather than as nothing at all.
 *
 * (fernscout-mini: keyed on the destination country, Gelato's own price.)
 *
 * Neither is ever offered to the route that takes the money, and that is what
 * most of this file is about: `order/route.ts` passes no `memo`, so it quotes
 * fresh every time and a printer that will not answer refuses the order
 * instead of charging a remembered number. B595's stale-price check compares
 * the shown figure against that fresh one; a memo on both sides would have it
 * comparing a number with itself.
 */

/** Only the two fields `quoteBookFor` reads. */
const book = (pages: number) =>
  ({ volumes: [{ interiorPages: pages }] }) as unknown as Photobook;

const GOOD = {
  printMinor: 1440,
  shipMinor: 852,
  currency: "CHF",
  shipmentMethodUid: "swiss_post_economy",
  expiresAt: "2099-01-01T00:00:00Z",
};

beforeEach(() => {
  vi.mocked(quoteBook).mockReset();
});

describe("a price being shown", () => {
  it("asks the printer once for the same book and recipient", async () => {
    vi.mocked(quoteBook).mockResolvedValue(GOOD);
    const first = await quoteBookFor(book(50), DEFAULT_OPTIONS, "Switzerland", { memo: true });
    const second = await quoteBookFor(book(50), DEFAULT_OPTIONS, "Switzerland", { memo: true });
    expect(quoteBook).toHaveBeenCalledTimes(1);
    expect(second).toEqual(first);
  });

  it("asks again when the book changed, because the page count is the price", async () => {
    vi.mocked(quoteBook).mockResolvedValue(GOOD);
    // Each test uses page counts of its own: the memo is module state and
    // outlives a `mockReset`, which is the point of it.
    await quoteBookFor(book(56), DEFAULT_OPTIONS, "Switzerland", { memo: true });
    await quoteBookFor(book(62), DEFAULT_OPTIONS, "Switzerland", { memo: true });
    expect(quoteBook).toHaveBeenCalledTimes(2);
  });

  it("shows the last price, marked stale, when the printer stops answering", async () => {
    vi.mocked(quoteBook).mockResolvedValueOnce(GOOD);
    const good = await quoteBookFor(book(70), DEFAULT_OPTIONS, "Switzerland", { memo: true });
    expect(good).not.toHaveProperty("stale");

    vi.mocked(quoteBook).mockResolvedValue({ error: "unreachable" });
    // Far enough past FRESH_MS that the memo is no longer simply the answer.
    vi.spyOn(Date, "now").mockReturnValue(Date.now() + 10 * 60_000);
    const stale = await quoteBookFor(book(70), DEFAULT_OPTIONS, "Switzerland", { memo: true });
    vi.mocked(Date.now).mockRestore();

    expect(stale).toMatchObject({ stale: true });
    expect("error" in stale).toBe(false);
    expect((stale as { totalMinor: number }).totalMinor).toBe(
      (good as { totalMinor: number }).totalMinor,
    );
  });
});

describe("a price being charged", () => {
  it("quotes the printer fresh however recently the preview asked", async () => {
    vi.mocked(quoteBook).mockResolvedValue(GOOD);
    await quoteBookFor(book(84), DEFAULT_OPTIONS, "Switzerland", { memo: true });
    await quoteBookFor(book(84), DEFAULT_OPTIONS, "Switzerland");
    expect(quoteBook).toHaveBeenCalledTimes(2);
  });

  it("refuses rather than charging a remembered number", async () => {
    vi.mocked(quoteBook).mockResolvedValueOnce(GOOD);
    await quoteBookFor(book(96), DEFAULT_OPTIONS, "Switzerland", { memo: true });

    vi.mocked(quoteBook).mockResolvedValue({ error: "unreachable" });
    const charged = await quoteBookFor(book(96), DEFAULT_OPTIONS, "Switzerland");
    expect(charged).toEqual({ error: "provider_unavailable", kind: "unreachable" });
  });

  it("never writes to the memo, so a fresh quote cannot become a shown one", async () => {
    vi.mocked(quoteBook).mockResolvedValueOnce(GOOD);
    await quoteBookFor(book(108), DEFAULT_OPTIONS, "Switzerland");

    vi.mocked(quoteBook).mockResolvedValue({ error: "unreachable" });
    const shown = await quoteBookFor(book(108), DEFAULT_OPTIONS, "Switzerland", { memo: true });
    expect(shown).toEqual({ error: "provider_unavailable", kind: "unreachable" });
  });
});

describe("one country's price is not another's", () => {
  it("keys the memo on the destination as well as the book", async () => {
    vi.mocked(quoteBook).mockResolvedValue(GOOD);
    await quoteBookFor(book(120), DEFAULT_OPTIONS, "Switzerland", { memo: true });
    await quoteBookFor(book(120), DEFAULT_OPTIONS, "DE", { memo: true });
    expect(quoteBook).toHaveBeenCalledTimes(2);
  });
});
