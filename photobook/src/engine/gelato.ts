import { loadServerConfig } from "../app/config";
import { buildGelatoBundleRequest, buildGelatoRequest, type BookOrder, type BundleOrder } from "./providers";

/**
 * Talking to Gelato — the same discipline as `paid/postcard/lib/postcard/stannp.ts`, for the
 * same reasons.
 *
 * ## Draft is the default, and it is not the caller's to override
 *
 * `orderType` is `"order"` only when `features.photobook.live` is true.
 * `BookOrder.test` is not trusted for this — a caller-supplied flag is a flag
 * that can be set wrong once — so `submitBookPrint` recomputes it from server
 * config before building the request, exactly as `sendPostcard` recomputes
 * `test` from `features.postcards.live` rather than taking a caller's word.
 * A `"draft"` order is validated by Gelato and never printed.
 *
 * ## The key is environment only
 *
 * `GELATO_API_KEY`, never `site/config.json` — AGENTS.md. With none set,
 * every function here refuses without making a network call.
 *
 * ## Every failure is a returned value
 *
 * Nothing throws. A refusal (HTTP 400, Gelato's own `{code, message,
 * details}`) or an unreachable host both come back as `{ error }`, because a
 * throw here would abandon whatever claim/spend the caller already made.
 *
 * ## The create-order shape is unconfirmed
 *
 * Only the quote endpoint has been called against a live key (2026-09-07).
 * `submitBookPrint` posts exactly what `buildGelatoRequest` builds; if the
 * shape is wrong, Gelato's refusal is logged (never the key) and returned as
 * `"refused"`. See docs/providers/photobook.md.
 */

export type GelatoFailure = "no_key" | "refused" | "unreachable";

/**
 * How long this server waits for Gelato before giving up — B1980.
 *
 * Node's `fetch` has no default timeout, so a provider that accepts the
 * connection and then never answers held the composer's preview request open
 * for as long as the socket lived. The number that matters is not what Gelato
 * usually takes (a quote is well under a second) but what a person waiting on
 * a price will tolerate, and ten seconds is already past it.
 *
 * `AbortSignal.timeout` aborts the fetch, which rejects, which every caller
 * here already reads as `unreachable` — the same answer as a refused
 * connection, and the truthful one: this server does not know what became of
 * the request. Nothing downstream is claimed or spent on a quote, so an
 * abandoned one costs nothing.
 */
const TIMEOUT_MS = 10_000;

export type QuoteInput = {
  productUid: string;
  pageCount: number;
  country: string;
  currency: string;
};

export type QuoteResult = {
  printMinor: number;
  shipMinor: number;
  currency: string;
  shipmentMethodUid: string;
  expiresAt: string;
  /**
   * How long the chosen postage says it takes — B2006, and **only when Gelato
   * actually sends it**.
   *
   * Their quote describes each shipment method with `minDeliveryDays` and
   * `maxDeliveryDays` (the measured Swiss methods in
   * `docs/providers/photobook.md` are "4–7 days" and "3 days", which is where
   * those figures were read from). Both are optional here and both are
   * checked for being real numbers, because this repository has only ever
   * called the quote endpoint for its *prices*: if the fields are named
   * something else or are absent for a country, the answer is no delivery
   * window at all rather than a number this server made up.
   */
  minDeliveryDays?: number;
  maxDeliveryDays?: number;
};

const QUOTE_URL = "https://order.gelatoapis.com/v4/orders:quote";
const ORDERS_URL = "https://order.gelatoapis.com/v4/orders";

/** `features.photobook.live` — whether a press of Pay really reaches a
 *  printer. Exported so every page that tells the owner what pressing Pay
 *  will do reads the same flag `submitBookPrint` itself gates on, rather than
 *  each copying the cast and one of them forgetting (B2669). */
export function isLive(): boolean {
  const feature = loadServerConfig().features.photobook as Record<string, unknown>;
  return feature.live === true;
}

/** Decimal francs to integer cents — money must not stay a float. */
function toMinor(price: number): number {
  return Math.round(price * 100);
}

async function post<T>(
  url: string,
  key: string,
  body: unknown,
): Promise<T | { error: GelatoFailure; message?: string }> {
  let response: Response;
  try {
    response = await fetch(url, {
      method: "POST",
      headers: { "X-API-KEY": key, "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch {
    return { error: "unreachable" };
  }

  const raw = await response.text();
  if (!response.ok) {
    // Their own words, never the key. Logged for whoever reads server logs;
    // most callers still only ever look at `error` — B1165 is what reads
    // `message` too, to keep it beside the order rather than only in
    // `journalctl`.
    console.error("gelato refused:", raw.slice(0, 500));
    return { error: "refused", message: providerMessageFrom(raw) };
  }

  try {
    return JSON.parse(raw) as T;
  } catch {
    console.error("gelato: unparseable response:", raw.slice(0, 500));
    return { error: "refused" };
  }
}

/**
 * Gelato's own `{code, message, details}` shape, or nothing readable — B1165.
 * Never the key, and never anything this server did not receive back.
 */
function providerMessageFrom(raw: string): string | undefined {
  try {
    const parsed = JSON.parse(raw) as { message?: unknown };
    return typeof parsed.message === "string" ? parsed.message : undefined;
  } catch {
    return undefined;
  }
}

export async function quoteBook(input: QuoteInput): Promise<QuoteResult | { error: GelatoFailure }> {
  const key = process.env.GELATO_API_KEY;
  if (!key) return { error: "no_key" };

  const result = await post<{
    quotes?: {
      products?: { price: number; currency: string }[];
      shipmentMethods?: {
        shipmentMethodUid: string;
        price: number;
        currency: string;
        minDeliveryDays?: unknown;
        maxDeliveryDays?: unknown;
      }[];
      expirationDateTime?: string;
    }[];
  }>(QUOTE_URL, key, {
    orderReferenceId: `quote-${Date.now()}`,
    // B1125. `itemReferenceId` is Gelato's handle for one line of an order,
    // and `orders:quote` refuses a blank one — `products[0].itemReferenceId:
    // This value should not be blank`. Without it every quote came back as a
    // 400, which this module reports as `refused` and the order page renders
    // as "the printer could not be reached", so the print panel could never
    // appear and no book could be addressed. One book per quote, so a
    // constant is the whole of what it needs to be.
    products: [
      { itemReferenceId: "book", productUid: input.productUid, pageCount: input.pageCount, quantity: 1 },
    ],
    recipient: { country: input.country },
    currency: input.currency,
  });
  if ("error" in result) return result;

  const quote = result.quotes?.[0];
  const product = quote?.products?.[0];
  const methods = quote?.shipmentMethods ?? [];
  if (!product || methods.length === 0 || !quote?.expirationDateTime) {
    console.error("gelato: quote response missing expected fields");
    return { error: "refused" };
  }

  // Cheapest first, so the order that follows ships by the method the quote
  // actually named.
  const cheapest = methods.reduce((a, b) => (b.price < a.price ? b : a));

  // A day count is a whole positive number of days or it is nothing. B2006:
  // the page shows a delivery window only when both ends came from Gelato.
  const days = (value: unknown): number | undefined =>
    typeof value === "number" && Number.isInteger(value) && value > 0 && value < 400
      ? value
      : undefined;
  const minDays = days(cheapest.minDeliveryDays);
  const maxDays = days(cheapest.maxDeliveryDays);

  return {
    printMinor: toMinor(product.price),
    shipMinor: toMinor(cheapest.price),
    currency: product.currency,
    shipmentMethodUid: cheapest.shipmentMethodUid,
    expiresAt: quote.expirationDateTime,
    ...(minDays && maxDays && maxDays >= minDays ? { minDeliveryDays: minDays, maxDeliveryDays: maxDays } : {}),
  };
}

export async function submitBookPrint(
  order: BookOrder,
  /** fernscout-mini: `draft: true` forces a draft whatever the config says. It can only make an order safer. */
  opts: { draft?: boolean } = {},
): Promise<{ providerRef: string } | { error: GelatoFailure; message?: string }> {
  const key = process.env.GELATO_API_KEY;
  if (!key) return { error: "no_key" };

  let request;
  try {
    request = buildGelatoRequest({ ...order, test: opts.draft === true || !isLive() });
  } catch (error) {
    console.error("gelato: could not build request:", error);
    return { error: "refused" };
  }

  const result = await post<{ id?: string }>(request.url, key, request.body);
  if ("error" in result) return result;

  if (!result.id) {
    console.error("gelato: order response had no id");
    return { error: "refused" };
  }
  return { providerRef: result.id };
}

/** One price for several books sent together (PER-235): each book's print price and one postage for the parcel. */
export type BundleQuoteResult = {
  printMinor: number[];
  shipMinor: number;
  currency: string;
  shipmentMethodUid: string;
  minDeliveryDays?: number;
  maxDeliveryDays?: number;
};

export async function quoteBooks(
  items: { productUid: string; pageCount: number }[],
  country: string,
  currency = "CHF",
): Promise<BundleQuoteResult | { error: GelatoFailure }> {
  const key = process.env.GELATO_API_KEY;
  if (!key) return { error: "no_key" };
  const result = await post<{
    quotes?: {
      products?: { itemReferenceId?: string; price: number; currency: string }[];
      shipmentMethods?: { shipmentMethodUid: string; price: number; currency: string; minDeliveryDays?: unknown; maxDeliveryDays?: unknown }[];
    }[];
  }>(QUOTE_URL, key, {
    orderReferenceId: `quote-${Date.now()}`,
    products: items.map((item, i) => ({ itemReferenceId: `book-${i + 1}`, productUid: item.productUid, pageCount: item.pageCount, quantity: 1 })),
    recipient: { country },
    currency,
  });
  if ("error" in result) return result;
  // Gelato may split a big order into several shipments: one quote each. Every book must be priced exactly once.
  const quotes = result.quotes ?? [];
  const prices = new Map<string, number>();
  let shipMinor = 0;
  let method = "";
  let minDays = 0;
  let maxDays = 0;
  for (const quote of quotes) {
    for (const p of quote.products ?? []) if (p.itemReferenceId) prices.set(p.itemReferenceId, toMinor(p.price));
    const methods = quote.shipmentMethods ?? [];
    if (!methods.length) return { error: "refused" };
    const cheapest = methods.reduce((a, b) => (b.price < a.price ? b : a));
    shipMinor += toMinor(cheapest.price);
    method ||= cheapest.shipmentMethodUid;
    if (cheapest.shipmentMethodUid !== method) return { error: "refused" };
    const min = typeof cheapest.minDeliveryDays === "number" ? cheapest.minDeliveryDays : 0;
    const max = typeof cheapest.maxDeliveryDays === "number" ? cheapest.maxDeliveryDays : 0;
    minDays = Math.max(minDays, min);
    maxDays = Math.max(maxDays, max);
  }
  const printMinor = items.map((_, i) => prices.get(`book-${i + 1}`));
  if (!quotes.length || printMinor.some((p) => p === undefined)) {
    console.error("gelato: bundle quote did not price every book");
    return { error: "refused" };
  }
  return {
    printMinor: printMinor as number[],
    shipMinor,
    currency,
    shipmentMethodUid: method,
    ...(minDays && maxDays >= minDays ? { minDeliveryDays: minDays, maxDeliveryDays: maxDays } : {}),
  };
}

/** Several books in one Gelato order. Draft unless live, exactly like `submitBookPrint`. */
export async function submitBundlePrint(
  order: BundleOrder,
  opts: { draft?: boolean } = {},
): Promise<{ providerRef: string } | { error: GelatoFailure; message?: string }> {
  const key = process.env.GELATO_API_KEY;
  if (!key) return { error: "no_key" };
  let request;
  try {
    request = buildGelatoBundleRequest({ ...order, test: opts.draft === true || !isLive() });
  } catch (error) {
    console.error("gelato: could not build request:", error);
    return { error: "refused" };
  }
  const result = await post<{ id?: string }>(request.url, key, request.body);
  if ("error" in result) return result;
  if (!result.id) return { error: "refused" };
  return { providerRef: result.id };
}

/**
 * Find an order by the reference we gave it, when this server never got a
 * provider id back for it — B2613.
 *
 * `submitBookPrint`'s request can time out or drop *after* Gelato has
 * actually taken the order: `claimForPrint` already moved the row to
 * `print_submitted` before the request was sent (`print.ts`'s own comment),
 * so a dropped response leaves nothing but the reference we sent —
 * `orderReferenceId`, which is this server's own order id
 * (`providers.ts`'s `orderReferenceId: order.reference`). This is the only
 * way back from there: ask the printer for the order it filed under that
 * reference, rather than our own id it never confirmed receiving.
 *
 * `null` for "no key", "unreachable" and "nothing filed under this
 * reference" alike — the caller's job is the same for all three: leave the
 * order exactly where it is and ask again next sweep.
 */
export async function findOrderByReference(orderReferenceId: string): Promise<string | null> {
  const key = process.env.GELATO_API_KEY;
  if (!key) return null;

  let response: Response;
  try {
    response = await fetch(`${ORDERS_URL}?orderReferenceId=${encodeURIComponent(orderReferenceId)}`, {
      headers: { "X-API-KEY": key },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch {
    return null;
  }
  if (!response.ok) return null;

  try {
    const body = (await response.json()) as { orders?: { id?: string; orderReferenceId?: string }[] };
    // Gelato's own search, not trusted to be an exact match — the id this
    // server gets back is only ever acted on when it is filed under the
    // exact reference asked for.
    const match = body.orders?.find((o) => o.orderReferenceId === orderReferenceId && o.id);
    return match?.id ?? null;
  } catch {
    return null;
  }
}

/**
 * Real (not draft) orders Gelato has filed under our reference, for the check
 * before a real order: a page stopped after Gelato took an order, before it
 * wrote it down, must never let the same book be ordered twice (PER-119).
 * Unlike `findOrderByReference`, drafts and cancelled orders do not count, and
 * "could not ask" is an error, never "none".
 */
export async function realOrdersByReference(orderReferenceId: string): Promise<{ id: string; at: string }[] | { error: GelatoFailure }> {
  const key = process.env.GELATO_API_KEY;
  if (!key) return { error: "no_key" };
  const result = await post<{ orders?: { id?: string; orderReferenceId?: string; orderType?: string; fulfillmentStatus?: string; createdAt?: string }[] }>(
    `${ORDERS_URL}:search`,
    key,
    { orderReferenceIds: [orderReferenceId], orderTypes: ["order"], limit: 50 },
  );
  if ("error" in result) return { error: result.error };
  return (result.orders ?? [])
    .filter((o) => o.orderReferenceId === orderReferenceId && o.orderType === "order" && o.id && !/cancel/i.test(o.fulfillmentStatus ?? ""))
    .map((o) => ({ id: o.id!, at: o.createdAt ?? "" }));
}

/**
 * What Gelato itself bills for an order (a draft too): the total with VAT and
 * every surcharge, from its receipt. The quote leaves both out, so this is the
 * price the owner is shown and confirms (PER-119: quote CHF 24.28, bill 26.57).
 */
export async function orderTotal(providerRef: string): Promise<{ totalMinor: number; vatMinor: number; currency: string } | null> {
  const key = process.env.GELATO_API_KEY;
  if (!key) return null;
  try {
    const response = await fetch(`${ORDERS_URL}/${encodeURIComponent(providerRef)}`, {
      headers: { "X-API-KEY": key },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!response.ok) return null;
    const body = (await response.json()) as { receipts?: { totalInclVat?: number; totalVat?: number; currency?: string; isCalculated?: boolean }[] };
    const receipt = body.receipts?.find((r) => typeof r.totalInclVat === "number" && r.isCalculated !== false);
    if (!receipt) return null;
    return { totalMinor: toMinor(receipt.totalInclVat!), vatMinor: toMinor(receipt.totalVat ?? 0), currency: receipt.currency ?? "CHF" };
  } catch {
    return null;
  }
}

/** Gelato's own status word (e.g. `"printed"`, `"cancelled"`) or null. */
export async function fetchOrderStatus(providerRef: string): Promise<string | null> {
  const key = process.env.GELATO_API_KEY;
  if (!key) return null;

  let response: Response;
  try {
    response = await fetch(`${ORDERS_URL}/${encodeURIComponent(providerRef)}`, {
      headers: { "X-API-KEY": key },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch {
    return null;
  }
  if (!response.ok) return null;

  try {
    const body = (await response.json()) as { fulfillmentStatus?: string };
    return body.fulfillmentStatus ?? null;
  } catch {
    return null;
  }
}
