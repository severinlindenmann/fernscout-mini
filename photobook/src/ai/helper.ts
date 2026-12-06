import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import { workDir, type PhotoFacts } from "../cleanup/measure.ts";
import { describedSchema, describePrompt, readDescribed, DESCRIBED_VERSION } from "./describe.ts";
import { saveStory, storedStory, storyQuestion, type Story, type StoryInput } from "./story.ts";

/**
 * The AI steps on the owner's Claude subscription instead of an API key
 * (owner, 6 Dec 2026): the helper running the skill is the model. The tool
 * writes the task (prompt, schema, the previews to look at) to
 * `.photobook/helper/`, the helper looks at each preview and writes its
 * answers as JSON, and the tool checks them against the same schema as the
 * API path and keeps them in the same files. Nothing here calls an API.
 */

function helperDir(folder: string) {
  return path.join(workDir(folder), "helper");
}

const schemaOf = (s: z.ZodType) => {
  const json = z.toJSONSchema(s) as Record<string, unknown>;
  delete json.$schema;
  return json;
};

/**
 * Write the description tasks: one file per batch of `batch` photos, each with
 * the prompt, the answer schema and the previews (absolute paths) still to do.
 * Returns the batch files; empty when every photo is already described.
 */
export function exportDescribeTasks(input: {
  folder: string;
  files: string[];
  facts: Record<string, PhotoFacts>;
  language: string;
  kind: "trip" | "wedding";
  batch?: number;
}): { batches: string[]; todo: number; done: number } {
  const store = readDescribed(input.folder);
  const todo = input.files.filter((f) => input.facts[f] && store.byHash[input.facts[f].phash]?.language !== input.language);
  const dir = helperDir(input.folder);
  fs.mkdirSync(dir, { recursive: true });
  // Old task files go; answers not yet imported stay.
  for (const f of fs.readdirSync(dir)) if (/^describe-\d+\.json$/.test(f)) fs.rmSync(path.join(dir, f));
  const size = input.batch ?? 20;
  const batches: string[] = [];
  for (let i = 0; i < todo.length; i += size) {
    const file = path.join(dir, `describe-${String(batches.length + 1).padStart(3, "0")}.json`);
    const photos = todo.slice(i, i + size).map((f) => ({ file: f, preview: path.join(input.folder, input.facts[f].preview) }));
    fs.writeFileSync(
      file,
      JSON.stringify(
        {
          task: "Look at each preview image and describe it as the prompt says. Answer with a JSON list: one object per photo, its `file` copied, plus the fields of `schema`.",
          answerFile: file.replace(/\.json$/, ".answer.json"),
          prompt: describePrompt(input.language, input.kind),
          schema: schemaOf(describedSchema),
          photos,
        },
        null,
        1,
      ) + "\n",
    );
    batches.push(file);
  }
  return { batches, todo: todo.length, done: input.files.length - todo.length };
}

/** Check the helper's answers and keep the good ones; each bad one is named with its reason. */
export function importDescriptions(input: {
  folder: string;
  answers: unknown;
  facts: Record<string, PhotoFacts>;
  language: string;
}): { stored: number; problems: { file: string; problem: string }[] } {
  if (!Array.isArray(input.answers)) throw new Error("the answer must be a JSON list of descriptions");
  const store = readDescribed(input.folder);
  const problems: { file: string; problem: string }[] = [];
  let stored = 0;
  for (const raw of input.answers) {
    const file = (raw as { file?: unknown })?.file;
    if (typeof file !== "string" || !input.facts[file]) {
      problems.push({ file: String(file), problem: "not a measured photo of this folder" });
      continue;
    }
    const parsed = describedSchema.safeParse(raw);
    if (!parsed.success) {
      problems.push({ file, problem: parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ") });
      continue;
    }
    store.byHash[input.facts[file].phash] = { ...parsed.data, language: input.language };
    stored++;
  }
  fs.mkdirSync(workDir(input.folder), { recursive: true });
  fs.writeFileSync(path.join(workDir(input.folder), "described.json"), JSON.stringify({ ...store, version: DESCRIBED_VERSION }, null, 1) + "\n");
  return { stored, problems };
}

/** Write the story task, or say the stored story still fits. */
export function exportStoryTask(folder: string, input: StoryInput): { file: string | null; reused: Story | null } {
  const question = storyQuestion(input);
  const stored = storedStory(folder, question.asked);
  if (stored) return { file: null, reused: stored };
  fs.mkdirSync(helperDir(folder), { recursive: true });
  const file = path.join(helperDir(folder), "story.json");
  fs.writeFileSync(
    file,
    JSON.stringify(
      {
        task: "Write the book's words as the prompt says, from the request. Answer with one JSON object that follows `schema`.",
        answerFile: file.replace(/\.json$/, ".answer.json"),
        prompt: question.system,
        request: question.text,
        schema: question.schema,
      },
      null,
      1,
    ) + "\n",
  );
  return { file, reused: null };
}

export function importStory(folder: string, input: StoryInput, answer: unknown): Story {
  return saveStory(folder, input, answer);
}
