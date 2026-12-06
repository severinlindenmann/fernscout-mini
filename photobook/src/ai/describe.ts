import fs from "node:fs";
import path from "node:path";
import sharp from "sharp";
import { z } from "zod";
import type { BookPhoto } from "../engine/plan.ts";
import { workDir, type PhotoFacts } from "../cleanup/measure.ts";
import type { AiClient } from "./claude.ts";
import { Declined } from "./claude.ts";
import { costOf, imageTokens, type Budget } from "./cost.ts";

/**
 * AI photo descriptions: one Haiku call per candidate, on its small preview
 * (never the original), kept in `.photobook/described.json` under the photo's
 * image hash so a photo is never described twice, even after a rename.
 *
 * Schema, tag vocabulary and prompt are Fernscout's (lib/photos/described.ts,
 * lib/helper/model.ts), which 1,500 real photos shaped: describe only what is
 * visible, never name a place, a business or a person, never copy out a
 * document. Here in one language, the book's, and without the alt texts a
 * website needed.
 */

export const DESCRIBE_MODEL = "claude-haiku-5-5";
export const DESCRIBED_VERSION = 1;
const MAX_TOKENS = 2000;
/** Prompt and schema, in tokens, counted generously. */
const PROMPT_TOKENS = 1800;

export const TAGS = [
  "portrait", "group", "crowd", "landscape", "seascape", "cityscape", "architecture", "interior", "food", "drink",
  "vehicle", "animal", "plant", "sport", "celebration", "night", "detail", "document", "packaging", "screenshot",
  "artwork",
] as const;

const TAG_GLOSS: Partial<Record<(typeof TAGS)[number], string>> = {
  document: "paper somebody is meant to read: a ticket, a menu, a form, a certificate, a sign. Never packaging, never a screen",
  packaging: "a box, a blister pack, a wrapper, a label on a product — printed, but nobody reads it for its own sake",
  screenshot: "an image of a screen. Never a photograph of something printed",
};

export const describedSchema = z.object({
  caption: z.string(),
  tags: z.array(z.string()),
  subject: z.union([z.object({ x: z.number(), y: z.number(), width: z.number(), height: z.number() }), z.literal(null)]),
  people: z.number(),
  printworthiness: z.number(),
  cover: z.number(),
});

export type Described = z.infer<typeof describedSchema>;

const LANGUAGE_NAMES: Record<string, string> = { de: "German", en: "English", hu: "Hungarian" };

export function describePrompt(language: string, kind: "trip" | "wedding"): string {
  const book = kind === "wedding" ? "a wedding photobook" : "a photobook of somebody's own trip";
  const vocabulary = TAGS.map((t) => (TAG_GLOSS[t] ? `${t} (${TAG_GLOSS[t]})` : t)).join(", ");
  return `You are looking at one photograph that may go into ${book}. What you write is a suggestion the owner keeps, edits or discards.

The one rule, and it outranks everything else you might think makes a description better:

DESCRIBE ONLY WHAT IS VISIBLE IN THE FRAME. Do not name a place, a country, a landmark or a business — even one you recognise, even if signage names it. A region, a nationality and a climate are places too. Name what the thing is, never whose it is. Never identify a person: no name, no relationship, no guess at who somebody is (not "the bride's mother", not "a couple"); you may say what is visibly happening. Never guess a mood, an occasion, a reason, or what the moment meant.

NEVER READ A DOCUMENT OUT LOUD. Name the kind of thing it is (a ticket, a menu, a card) and stop. Never copy out a code, a number, an address, a name or a date, however clear it is.

caption — what a person would print under the picture, in ${LANGUAGE_NAMES[language] ?? "English"}: a handful of words naming the subject, the way somebody labels their own photograph. An empty string when there is nothing safe to say.

tags — zero or more from this exact list and nothing else: ${vocabulary}. Several may apply at once. Never invent one.

subject — where the thing the picture is about sits, as a box of fractions of the frame (x, y top-left; width, height). For people, every face that matters, head to shoulders. null for a landscape, a texture or a scene with no one thing. A box slightly too large is better than one too small: a layout program must not cut the subject off.

people — how many people are visible, a whole number. Count, never identify.

printworthiness — 1 to 5: 5 for a clear, well-lit picture with a subject, 1 for a blurred, dark or accidental frame or a picture of a document or a screen.

cover — 1 to 5: how well this one picture would work alone on the front of the book. 5 only for a striking, simple, well-lit picture with room for a title.`;
}

/** Turn what the model said into what the planner reads, clamped into range. */
export function signalsOf(d: Described): Partial<BookPhoto> {
  const unit = (n: number) => Math.min(1, Math.max(0, Number.isFinite(n) ? n : 0));
  const allowed = new Set<string>(TAGS);
  let tags = d.tags.filter((t) => allowed.has(t));
  if (tags.includes("packaging") || tags.includes("screenshot")) tags = tags.filter((t) => t !== "document");
  let subject: BookPhoto["subject"];
  if (d.subject) {
    const x = unit(d.subject.x);
    const y = unit(d.subject.y);
    const width = Math.min(1 - x, unit(d.subject.width));
    const height = Math.min(1 - y, unit(d.subject.height));
    if (width > 0 && height > 0) subject = { x, y, width, height };
  }
  return {
    tags,
    people: Math.max(0, Math.floor(Number.isFinite(d.people) ? d.people : 0)),
    printworthiness: Math.min(5, Math.max(1, Math.round(Number.isFinite(d.printworthiness) ? d.printworthiness : 3))),
    ...(subject ? { subject, focal: { x: subject.x + subject.width / 2, y: subject.y + subject.height / 2 } } : {}),
  };
}

type Store = { version: number; byHash: Record<string, Described & { language: string }> };

function storePath(folder: string) {
  return path.join(workDir(folder), "described.json");
}

export function readDescribed(folder: string): Store {
  try {
    const raw = JSON.parse(fs.readFileSync(storePath(folder), "utf8")) as Store;
    if (raw.version === DESCRIBED_VERSION) return raw;
  } catch {
    // Nothing described yet.
  }
  return { version: DESCRIBED_VERSION, byHash: {} };
}

/** The description of each photo that has one, by file. */
export function descriptionsFor(folder: string, facts: Record<string, PhotoFacts>, language: string): Map<string, Described> {
  const store = readDescribed(folder);
  const out = new Map<string, Described>();
  for (const [file, f] of Object.entries(facts)) {
    const d = store.byHash[f.phash];
    if (d && d.language === language) out.set(file, d);
  }
  return out;
}

export type DescribeResult = { described: number; reused: number; declined: string[]; failed: { file: string; problem: string }[]; spentUsd: number };

/**
 * Describe every file not yet described. Stops cleanly at the cost limit:
 * what was described is kept, and `OverLimit` is thrown for the caller to say.
 */
export async function describeAll(input: {
  folder: string;
  files: string[];
  facts: Record<string, PhotoFacts>;
  language: string;
  kind: "trip" | "wedding";
  client: AiClient;
  budget: Budget;
  onProgress?: (done: number, total: number) => void;
}): Promise<DescribeResult> {
  const { folder, facts, language, client, budget } = input;
  const store = readDescribed(folder);
  const schema = z.toJSONSchema(describedSchema) as Record<string, unknown>;
  delete schema.$schema;
  const system = describePrompt(language, input.kind);
  const result: DescribeResult = { described: 0, reused: 0, declined: [], failed: [], spentUsd: 0 };
  const save = () => fs.writeFileSync(storePath(folder), JSON.stringify(store, null, 1) + "\n");

  const todo = input.files.filter((file) => {
    const d = store.byHash[facts[file]?.phash ?? ""];
    if (d && d.language === language) {
      result.reused++;
      return false;
    }
    return Boolean(facts[file]);
  });
  let done = 0;
  let stop: Error | undefined;
  const worker = async () => {
    for (let file = todo.shift(); file !== undefined && !stop; file = todo.shift()) {
      const f = facts[file];
      const preview = fs.readFileSync(path.join(folder, f.preview));
      const { width = 1024, height = 768 } = await sharp(preview).metadata();
      const estimate = costOf(DESCRIBE_MODEL, PROMPT_TOKENS + imageTokens(width, height), MAX_TOKENS);
      try {
        budget.reserve(estimate);
      } catch (error) {
        stop = error as Error;
        break;
      }
      try {
        const answer = await client.complete({
          model: DESCRIBE_MODEL,
          system,
          text: "One photograph. Describe it.",
          image: preview,
          schema,
          maxTokens: MAX_TOKENS,
          effort: "low",
        });
        result.spentUsd += budget.book("describe", DESCRIBE_MODEL, answer.usage, estimate);
        store.byHash[f.phash] = { ...describedSchema.parse(answer.json), language };
        result.described++;
        save();
      } catch (error) {
        const usage = (error as { usage?: { input_tokens: number; output_tokens: number } }).usage;
        if (usage) result.spentUsd += budget.book("describe", DESCRIBE_MODEL, usage, estimate);
        else budget.release(estimate);
        if (error instanceof Declined) result.declined.push(file);
        else result.failed.push({ file, problem: (error as Error).message });
      }
      input.onProgress?.(++done, input.files.length);
    }
  };
  await Promise.all(Array.from({ length: 4 }, worker));
  if (stop) throw Object.assign(stop, { result });
  return result;
}
