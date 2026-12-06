import fs from "node:fs";
import path from "node:path";
import { workDir } from "../cleanup/measure.ts";

/**
 * What the AI steps cost, and the limit per book.
 *
 * Every call is checked before it is sent: its estimate (input as counted
 * below, output at its full `max_tokens`) plus what this book has already
 * spent must stay under the limit, or the step stops and says so. After the
 * call the real usage is booked in `.photobook/ai-cost.json`, which survives
 * runs, so the limit is per book and not per run.
 */

/** US dollars per million tokens (Anthropic list prices, Dec 2026). */
export const PRICES: Record<string, { input: number; output: number }> = {
  "claude-haiku-5-5": { input: 0.1, output: 0.5 },
  "claude-sonnet-5-5": { input: 2, output: 10 },
};

/** Default limit per book in USD; `--limit` changes it (and is remembered for the book). */
export const DEFAULT_LIMIT_USD = 1;

export type Usage = { input_tokens: number; output_tokens: number };

export type Ledger = {
  limitUsd: number;
  spentUsd: number;
  calls: { at: string; step: string; model: string; input: number; output: number; usd: number }[];
};

export function costOf(model: string, inputTokens: number, outputTokens: number): number {
  const price = PRICES[model];
  if (!price) throw new Error(`no price for ${model}`);
  return (inputTokens * price.input + outputTokens * price.output) / 1_000_000;
}

/** Image tokens as Anthropic counts them: width x height / 750. */
export function imageTokens(width: number, height: number): number {
  return Math.ceil((width * height) / 750);
}

export class OverLimit extends Error {
  constructor(
    readonly spentUsd: number,
    readonly limitUsd: number,
    readonly nextUsd: number,
  ) {
    super(
      `AI cost limit reached: spent $${spentUsd.toFixed(4)} of $${limitUsd.toFixed(2)}, ` +
        `the next call could cost up to $${nextUsd.toFixed(4)}. Raise it with --limit.`,
    );
  }
}

function ledgerPath(folder: string): string {
  return path.join(workDir(folder), "ai-cost.json");
}

export function readLedger(folder: string, limitUsd?: number): Ledger {
  let ledger: Ledger = { limitUsd: DEFAULT_LIMIT_USD, spentUsd: 0, calls: [] };
  try {
    ledger = JSON.parse(fs.readFileSync(ledgerPath(folder), "utf8")) as Ledger;
  } catch {
    // First AI call for this book.
  }
  if (limitUsd !== undefined) ledger.limitUsd = limitUsd;
  return ledger;
}

export class Budget {
  readonly ledger: Ledger;
  /** Estimates of calls in flight, so parallel calls cannot pass the limit together. */
  private reserved = 0;
  constructor(
    private readonly folder: string,
    limitUsd?: number,
  ) {
    this.ledger = readLedger(folder, limitUsd);
  }

  /**
   * Reserve `estimateUsd` for one call, or throw `OverLimit` when it could pass
   * the limit. Every reservation ends in `book` (the call ran) or `release`.
   */
  reserve(estimateUsd: number): void {
    if (this.ledger.spentUsd + this.reserved + estimateUsd > this.ledger.limitUsd) {
      throw new OverLimit(this.ledger.spentUsd + this.reserved, this.ledger.limitUsd, estimateUsd);
    }
    this.reserved += estimateUsd;
  }

  release(estimateUsd: number): void {
    this.reserved = Math.max(0, this.reserved - estimateUsd);
  }

  book(step: string, model: string, usage: Usage, estimateUsd: number): number {
    this.release(estimateUsd);
    const usd = costOf(model, usage.input_tokens, usage.output_tokens);
    this.ledger.spentUsd += usd;
    this.ledger.calls.push({
      at: new Date().toISOString(),
      step,
      model,
      input: usage.input_tokens,
      output: usage.output_tokens,
      usd,
    });
    fs.mkdirSync(workDir(this.folder), { recursive: true });
    fs.writeFileSync(ledgerPath(this.folder), JSON.stringify(this.ledger, null, 1) + "\n");
    return usd;
  }
}
