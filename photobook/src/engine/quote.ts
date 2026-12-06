import type { Photobook } from "./plan";
import { isoCountry } from "./country";
import { quoteBook, type GelatoFailure } from "./gelato";
import { productUidFor } from "./spec";
import type { BookOptions } from "./options";

/**
 * What one book, posted to one country, costs.
 *
 * fernscout-mini: the owner orders with their own Gelato account, so the price
 * is Gelato's own (print plus postage), with no resale price, Plus discount or
 * voucher as in Fernscout (B1157, B1425, B2595 there). The memo rules below are
 * Fernscout's, unchanged: a price being shown may be remembered, a price being
 * charged never is.
 *
 * The page count comes from the *plan*, not from a built book, which is what
 * makes an honest price possible before anything is built.
 */
export type BookQuote = {
  /** Print plus postage, in Gelato's minor units (rappen for CHF). */
  totalMinor: number;
  printMinor: number;
  shipMinor: number;
  currency: string;
  /** The postage the quote was taken for, echoed so the order submits it. */
  shipmentMethodUid: string;
  /** ISO 3166-1 alpha-2. */
  country: string;
  /** How many days the chosen postage says it takes, when Gelato's quote
   *  carried both ends of that window — B2006. Absent is the ordinary answer
   *  for a quote that did not name one, and the page then says nothing about
   *  arrival rather than guessing. */
  minDeliveryDays?: number;
  maxDeliveryDays?: number;
};

export type QuoteFailure =
  /** The country is not one the printer can be asked about. */
  | "unknown_country"
  /** This size and cover is not one this server prints. */
  | "unknown_product"
  /** Gelato could not be reached, or refused to quote. */
  | "provider_unavailable";

const QUOTE_CURRENCY = "CHF";

/**
 * The preview's memo of what Gelato last said — B1980.
 *
 * Two problems, one small map.
 *
 * The composer re-previews on every debounced option change, and each preview
 * was a live HTTPS POST to the printer for a price that cannot have moved in
 * 400 ms. Within `FRESH_MS` the stored answer is simply returned.
 *
 * And a printer that stops answering now fails in ten seconds
 * (`gelato.ts`'s `TIMEOUT_MS`) instead of never — but ten seconds of nothing
 * where a price used to be still reads as the composer breaking. So a failed
 * re-quote falls back to the last good answer for the same tuple, marked
 * `stale`, and the caller says the price is being checked rather than
 * showing nothing.
 *
 * **Neither behaviour is ever offered to the route that takes the money.**
 * `order/route.ts` calls this with no `memo`, so it quotes Gelato fresh and a
 * printer that will not answer refuses the order rather than charging a
 * remembered number. B595's stale-price check compares the preview's figure
 * against that fresh one; a memo shared with the order route would have made
 * that comparison compare a number with itself.
 */
type Remembered = { at: number; quote: BookQuote };
const remembered = new Map<string, Remembered>();
/** How long a stored quote is simply the answer. */
const FRESH_MS = 5 * 60_000;
/** How long it is still worth showing as "the last price we were given". */
const KEEP_MS = 24 * 60 * 60_000;

function memoKey(country: string, options: BookOptions, pageCount: number): string {
  return [country, options.size, options.coverType, pageCount].join("|");
}

/** Bounded by time rather than by count: one person composing one book
 *  occupies a handful of entries, and every one of them expires. */
function forget(now: number): void {
  for (const [key, entry] of remembered) {
    if (now - entry.at > KEEP_MS) remembered.delete(key);
  }
}

export async function quoteBookFor(
  book: Photobook,
  options: BookOptions,
  /** Where the book goes: a country name or an ISO code. */
  destination: string,
  /**
   * `memo: true` — this is a price being *shown*, not one being charged. See
   * the note above `remembered`: the ordering step must never pass it.
   */
  opts: { memo?: boolean } = {},
): Promise<(BookQuote & { stale?: true }) | { error: QuoteFailure; kind?: GelatoFailure }> {
  const country = isoCountry(destination);
  if (!country) return { error: "unknown_country" };

  const productUid = productUidFor(options.size, options.coverType);
  if (!productUid) return { error: "unknown_product" };

  const pageCount = book.volumes.reduce((n, v) => n + v.interiorPages, 0);
  const key = memoKey(country, options, pageCount);
  const now = Date.now();
  if (opts.memo) {
    forget(now);
    const held = remembered.get(key);
    if (held && now - held.at < FRESH_MS) return held.quote;
  }

  const quote = await quoteBook({ productUid, pageCount, country, currency: QUOTE_CURRENCY });
  // `kind` carries which GelatoFailure this was — B1148 — so a caller can
  // tell "the printer refused this server's account" from "the printer could
  // not be reached" without the wire error itself growing a second code.
  if ("error" in quote) {
    // The last price this tuple was given, if there is one and the caller is
    // showing rather than charging. Marked `stale`, never silently: the
    // number on the screen is then a fact about a minute ago, and the page
    // has to be able to say so.
    const held = opts.memo ? remembered.get(key) : undefined;
    if (held) return { ...held.quote, stale: true };
    return { error: "provider_unavailable", kind: quote.error };
  }

  const answer: BookQuote = {
    totalMinor: quote.printMinor + quote.shipMinor,
    printMinor: quote.printMinor,
    shipMinor: quote.shipMinor,
    currency: quote.currency,
    shipmentMethodUid: quote.shipmentMethodUid,
    country,
    ...(quote.minDeliveryDays && quote.maxDeliveryDays
      ? { minDeliveryDays: quote.minDeliveryDays, maxDeliveryDays: quote.maxDeliveryDays }
      : {}),
  };
  if (opts.memo) remembered.set(key, { at: now, quote: answer });
  return answer;
}
