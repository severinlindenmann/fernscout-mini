import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import { workDir } from "../cleanup/measure.ts";
import type { BookMeta } from "../folder/format.ts";
import type { Chapter } from "../folder/source.ts";
import type { AiClient } from "./claude.ts";
import { costOf, type Budget } from "./cost.ts";
import type { Described } from "./describe.ts";

/**
 * The AI story: one Sonnet call that names the chapters, writes a short intro
 * for each and a caption for each photo, from the chapters' dates and places
 * and the photo descriptions. It never sees a photo.
 *
 * The chapters themselves are decided in code (by date for a trip, by moment
 * for a wedding); the model only words them, so it cannot lose or invent one.
 * Kept in `.photobook/story.json` with a hash of what it was asked, so the
 * same book is never written twice.
 */

export const STORY_MODEL = "claude-sonnet-5-5";
const MAX_TOKENS = 16000;

export const storySchema = z.object({
  subtitle: z.string(),
  chapters: z.array(
    z.object({
      key: z.string(),
      title: z.string(),
      intro: z.string(),
      captions: z.array(z.object({ photo: z.string(), caption: z.string() })),
    }),
  ),
});

export type Story = {
  subtitle?: string;
  chapters: Record<string, { title: string; intro: string }>;
  captions: Record<string, string>;
};

const LANGUAGE_NAMES: Record<string, string> = { de: "German", en: "English", hu: "Hungarian" };

export function storyPrompt(book: BookMeta): string {
  const language = LANGUAGE_NAMES[book.language] ?? "English";
  const kind =
    book.kind === "wedding"
      ? "a wedding photobook. Its chapters are the moments of the day, in order"
      : "a photobook of a trip. Its chapters are the days, each at a place";
  return `You write the words of ${kind}. You are given the chapters with their dates, times and places, and a short description of every photo in them (what is visible, never who). Write in ${language}.

Use only what you are given. Never invent a place, a person, a name, an event, the weather, a feeling or a memory; a place name only when it is given for that chapter; a person's name only from the book's names. When the descriptions do not support a sentence, write less. An empty intro is a good answer for a chapter whose photos say little.

For every chapter, keep its key exactly and write:
- title: a few words for the chapter's heading. For a trip, usually the place, or the place and what the photos show. For a wedding, the moment (for example the ceremony, the dinner).
- intro: zero to three short sentences that set the scene from the photos. Plain and warm, no superlatives, no clichés, no exclamation marks. If the chapter already has the owner's own text, write an empty intro: their words come first.
- captions: for each photo, a handful of words to print under it, building on its description; an empty caption when nothing is worth saying. Use the photo ids as given.

subtitle: one short line for the title page, from the dates and places, or empty.`;
}

export type StoryInput = {
  book: BookMeta;
  /** The owner's note for the whole book (review-notes.md). */
  notes?: string;
  /** The owner's own note per photo, by file. */
  photoNotes?: ReadonlyMap<string, string>;
  chapters: Chapter[];
  described: ReadonlyMap<string, Described>;
};

/** The user turn: the book and its chapters as compact lines, photos as short ids. */
export function storyRequest(input: StoryInput): { text: string; ids: Map<string, string> } {
  const ids = new Map<string, string>();
  const lines: string[] = [];
  const { book } = input;
  lines.push(`Book: ${book.title}${book.names.length ? `, by/for ${book.names.join(" & ")}` : ""}.`);
  if (input.notes) lines.push(`The owner's note for the whole book (follow it where it is about the words):\n${input.notes}`);
  for (const c of input.chapters) {
    const place = [c.location, c.country].filter(Boolean).join(", ");
    lines.push("");
    lines.push(`Chapter ${c.key}${place ? ` at ${place}` : ""}:`);
    if (c.paragraphs.length) lines.push(`  (has the owner's own text)`);
    for (const file of c.photos) {
      const id = `p${ids.size + 1}`;
      ids.set(id, file);
      const d = input.described.get(file);
      const what = d ? [d.caption, d.tags.join(" "), d.people ? `${d.people} people` : ""].filter(Boolean).join("; ") : "no description";
      const note = input.photoNotes?.get(file);
      lines.push(`  ${id}: ${what}${note ? ` (owner's note: ${note})` : ""}`);
    }
  }
  return { text: lines.join("\n"), ids };
}

function storyPath(folder: string) {
  return path.join(workDir(folder), "story.json");
}

export function readStory(folder: string): Story | null {
  try {
    return (JSON.parse(fs.readFileSync(storyPath(folder), "utf8")) as { story: Story }).story;
  } catch {
    return null;
  }
}

/** What the story is asked: the prompt, the request, and the hash that says whether it changed. */
export function storyQuestion(input: StoryInput): { system: string; text: string; ids: Map<string, string>; asked: string; schema: Record<string, unknown> } {
  const system = storyPrompt(input.book);
  const { text, ids } = storyRequest(input);
  const asked = crypto.createHash("sha256").update(system).update(text).digest("hex");
  const schema = z.toJSONSchema(storySchema) as Record<string, unknown>;
  delete schema.$schema;
  return { system, text, ids, asked, schema };
}

/** The story stored for exactly this question, or null. */
export function storedStory(folder: string, asked: string): Story | null {
  try {
    const stored = JSON.parse(fs.readFileSync(storyPath(folder), "utf8")) as { asked: string; story: Story };
    return stored.asked === asked ? stored.story : null;
  } catch {
    return null;
  }
}

/**
 * Check an answer (from the API or written by the helper) and keep it: only
 * known chapter keys and photo ids pass. Throws when the answer does not fit
 * the schema.
 */
export function saveStory(folder: string, input: StoryInput, answer: unknown, question = storyQuestion(input)): Story {
  const parsed = storySchema.parse(answer);
  const keys = new Set(input.chapters.map((c) => c.key));
  const story: Story = { subtitle: parsed.subtitle.trim() || undefined, chapters: {}, captions: {} };
  for (const c of parsed.chapters) {
    if (!keys.has(c.key)) continue;
    story.chapters[c.key] = { title: c.title.trim(), intro: c.intro.trim() };
    for (const { photo, caption } of c.captions) {
      const file = question.ids.get(photo);
      if (file && caption.trim()) story.captions[file] = caption.trim();
    }
  }
  fs.mkdirSync(workDir(folder), { recursive: true });
  fs.writeFileSync(storyPath(folder), JSON.stringify({ asked: question.asked, story }, null, 1) + "\n");
  return story;
}

/** Write the story through the API, or return the stored one when nothing it was asked has changed. */
export async function writeStory(
  folder: string,
  input: StoryInput,
  client: AiClient,
  budget: Budget,
  options: { again?: boolean } = {},
): Promise<{ story: Story; reused: boolean; spentUsd: number }> {
  const question = storyQuestion(input);
  const stored = options.again ? null : storedStory(folder, question.asked);
  if (stored) return { story: stored, reused: true, spentUsd: 0 };
  const estimate = costOf(STORY_MODEL, Math.ceil((question.system.length + question.text.length) / 3) + 500, MAX_TOKENS);
  budget.reserve(estimate);
  let answer;
  try {
    answer = await client.complete({ model: STORY_MODEL, system: question.system, text: question.text, schema: question.schema, maxTokens: MAX_TOKENS, effort: "medium" });
  } catch (error) {
    const usage = (error as { usage?: { input_tokens: number; output_tokens: number } }).usage;
    if (usage) budget.book("story", STORY_MODEL, usage, estimate);
    else budget.release(estimate);
    throw error;
  }
  const spentUsd = budget.book("story", STORY_MODEL, answer.usage, estimate);
  return { story: saveStory(folder, input, answer.json, question), reused: false, spentUsd };
}

/** Chapters with the story's titles and intros (the owner's own words always win). */
export function withStory(chapters: Chapter[], story: Story | null): Chapter[] {
  if (!story) return chapters;
  return chapters.map((c) => {
    const s = story.chapters[c.key];
    if (!s) return c;
    // A chapter with the owner's own text (a fernscout-mini day) keeps its own title too.
    if (c.paragraphs.length) return c;
    return { ...c, title: s.title || c.title, paragraphs: s.intro ? [s.intro] : [] };
  });
}
