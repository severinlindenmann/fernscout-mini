import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, test } from "vitest";
import type { AiClient, AiRequest } from "../src/ai/claude";
import { Declined } from "../src/ai/claude";
import { Budget, OverLimit, costOf } from "../src/ai/cost";
import { describeAll, descriptionsFor, signalsOf, DESCRIBE_MODEL, type Described } from "../src/ai/describe";
import { storyRequest, writeStory, withStory, STORY_MODEL } from "../src/ai/story";
import { assembleSource, chaptersFor } from "../src/assemble";
import { cleanFolder } from "../src/cleanup/clean";
import { readFacts } from "../src/cleanup/measure";
import { readFolder } from "../src/folder/read";

/**
 * The AI steps against a fake client: what is sent, what is kept, the cost
 * limit, and how answers reach the book. No test talks to the API.
 */

const EXAMPLE = path.join(process.cwd(), "example", "trip");

async function cleanedCopy() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "photobook-ai-"));
  fs.cpSync(EXAMPLE, dir, { recursive: true, filter: (src) => !src.includes(".photobook") });
  const folder = await readFolder(dir);
  await cleanFolder(folder);
  return { dir, folder: await readFolder(dir) };
}

const DESCRIBED: Described = {
  caption: "a red boat on a lake",
  tags: ["seascape", "vehicle", "made-up-tag"],
  subject: { x: 0.2, y: 0.3, width: 0.4, height: 0.4 },
  people: 0,
  printworthiness: 4,
  cover: 4,
};

class FakeClient implements AiClient {
  requests: AiRequest[] = [];
  constructor(private readonly answer: (r: AiRequest) => unknown) {}
  async complete(request: AiRequest) {
    this.requests.push(request);
    const json = this.answer(request);
    if (json instanceof Error) throw json;
    return { json, usage: { input_tokens: 1500, output_tokens: 300 } };
  }
}

describe("photo descriptions", () => {
  test("sends each candidate's small preview once, to Haiku, and keeps the answer", async () => {
    const { dir, folder } = await cleanedCopy();
    const facts = readFacts(dir);
    const files = Object.keys(facts).filter((f) => f !== "photos/IMG_0016.jpg");
    const client = new FakeClient(() => DESCRIBED);
    const budget = new Budget(dir, 1);
    const first = await describeAll({ folder: dir, files, facts, language: "en", kind: "trip", client, budget });
    expect(first.described).toBe(files.length);
    expect(client.requests.every((r) => r.model === DESCRIBE_MODEL && r.image && r.image.length < 400_000)).toBe(true);
    expect(client.requests[0].system).toMatch(/DESCRIBE ONLY WHAT IS VISIBLE/);

    const again = await describeAll({ folder: dir, files, facts, language: "en", kind: "trip", client, budget: new Budget(dir) });
    expect(again).toMatchObject({ described: 0, reused: files.length });
    expect(client.requests).toHaveLength(files.length);
    expect(descriptionsFor(dir, facts, "en").size).toBe(files.length);
    expect(descriptionsFor(dir, facts, "de").size).toBe(0);
    expect(folder.photos.length).toBeGreaterThan(0);
  });

  test("stops at the cost limit and keeps what it described", async () => {
    const { dir } = await cleanedCopy();
    const facts = readFacts(dir);
    const files = Object.keys(facts);
    const client = new FakeClient(() => DESCRIBED);
    const tiny = costOf(DESCRIBE_MODEL, 4000, 2000) * 2.5;
    await expect(
      describeAll({ folder: dir, files, facts, language: "en", kind: "trip", client, budget: new Budget(dir, tiny) }),
    ).rejects.toBeInstanceOf(OverLimit);
    const kept = descriptionsFor(dir, facts, "en").size;
    expect(kept).toBeGreaterThan(0);
    expect(kept).toBeLessThan(files.length);
    const ledger = JSON.parse(fs.readFileSync(path.join(dir, ".photobook", "ai-cost.json"), "utf8"));
    expect(ledger.spentUsd).toBeLessThanOrEqual(tiny);
    expect(ledger.calls).toHaveLength(kept);
  });

  test("a declined photo is skipped, booked, and not retried as a failure", async () => {
    const { dir } = await cleanedCopy();
    const facts = readFacts(dir);
    const [file] = Object.keys(facts);
    const client = new FakeClient(() => Object.assign(new Declined("declined"), { usage: { input_tokens: 10, output_tokens: 0 } }));
    const r = await describeAll({ folder: dir, files: [file], facts, language: "en", kind: "trip", client, budget: new Budget(dir) });
    expect(r).toMatchObject({ described: 0, declined: [file], failed: [] });
  });

  test("signals are clamped and only known tags pass", () => {
    expect(signalsOf({ ...DESCRIBED, printworthiness: 9, people: -2, subject: { x: 0.9, y: 0, width: 0.5, height: 1.5 } })).toEqual({
      tags: ["seascape", "vehicle"],
      people: 0,
      printworthiness: 5,
      subject: { x: 0.9, y: 0, width: expect.closeTo(0.1, 5), height: 1 },
      focal: { x: expect.closeTo(0.95, 5), y: 0.5 },
    });
    expect(signalsOf({ ...DESCRIBED, tags: ["screenshot", "document"] }).tags).toEqual(["screenshot"]);
  });
});

describe("the story", () => {
  async function described() {
    const { dir, folder } = await cleanedCopy();
    const facts = readFacts(dir);
    const files = Object.keys(facts);
    await describeAll({ folder: dir, files, facts, language: "en", kind: "trip", client: new FakeClient(() => DESCRIBED), budget: new Budget(dir) });
    return { dir, folder, map: descriptionsFor(dir, facts, "en") };
  }

  test("asks Sonnet once with places and descriptions, keeps only known chapters and photos", async () => {
    const { dir, folder, map } = await described();
    const chapters = chaptersFor(folder);
    const { ids } = storyRequest({ book: folder.book, chapters, described: map });
    const client = new FakeClient(() => ({
      subtitle: "Three days by the lakes",
      chapters: [
        { key: "2026-08-14", title: "Old town", intro: "Arcades and a river.", captions: [{ photo: "p1", caption: "Morning light" }, { photo: "p999", caption: "invented" }] },
        { key: "1999-01-01", title: "Invented", intro: "", captions: [] },
      ],
    }));
    const r = await writeStory(dir, { book: folder.book, chapters, described: map }, client, new Budget(dir));
    expect(client.requests).toHaveLength(1);
    expect(client.requests[0].model).toBe(STORY_MODEL);
    expect(client.requests[0].text).toMatch(/Chapter 2026-08-14 at Bern, Switzerland:\n {2}p1: a red boat on a lake/);
    expect(client.requests[0].image).toBeUndefined();
    expect(Object.keys(r.story.chapters)).toEqual(["2026-08-14"]);
    expect(r.story.captions).toEqual({ [ids.get("p1")!]: "Morning light" });

    const again = await writeStory(dir, { book: folder.book, chapters, described: map }, client, new Budget(dir));
    expect(again.reused).toBe(true);
    expect(client.requests).toHaveLength(1);
  });

  test("reaches the book: chapter title and intro, captions, subtitle, layout signals", async () => {
    const { dir, folder, map } = await described();
    const chapters = chaptersFor(folder);
    const first = chapters[0].photos[0];
    const client = new FakeClient(() => ({
      subtitle: "Three days by the lakes",
      chapters: [{ key: "2026-08-14", title: "Old town", intro: "Arcades and a river.", captions: [{ photo: "p1", caption: "Morning light" }] }],
    }));
    await writeStory(dir, { book: folder.book, chapters, described: map }, client, new Budget(dir));
    const source = assembleSource(folder, { madeOn: "2026-12-06" });
    expect(source.trip.tagline).toBe("Three days, generated pictures");
    const day = source.days[0];
    expect(day).toMatchObject({ title: "Old town", paragraphs: ["Arcades and a river."], location: "Bern" });
    expect(day.photos[0]).toMatchObject({ file: first, caption: "Morning light", printworthiness: 4, tags: ["seascape", "vehicle"] });
    expect(source.days[1].photos[0].caption).toBe("a red boat on a lake");
  });

  test("the owner's notes reach the story request", async () => {
    const { folder, map } = await described();
    const chapters = chaptersFor(folder);
    const first = chapters[0].photos[0];
    const { text } = storyRequest({ book: folder.book, chapters, described: map, notes: "Short captions, please.", photoNotes: new Map([[first, "big page"]]) });
    expect(text).toContain("The owner's note for the whole book (follow it where it is about the words):\nShort captions, please.");
    expect(text).toMatch(/p1: .*\(owner's note: big page\)/);
  });

  test("the owner's own day text keeps its title and words", () => {
    const own = { key: "d", title: "Ankunft", location: "", country: "", lat: NaN, lng: NaN, paragraphs: ["Unser Text."], photos: [] };
    const story = { chapters: { d: { title: "Arrival day", intro: "Invented." } }, captions: {} };
    expect(withStory([own], story)).toEqual([own]);
  });
});

describe("on the subscription: the helper is the model", () => {
  test("description tasks go out in batches, answers are checked, kept and not asked again", async () => {
    const { exportDescribeTasks, importDescriptions } = await import("../src/ai/helper");
    const { dir } = await cleanedCopy();
    const facts = readFacts(dir);
    const files = Object.keys(facts);
    const out = exportDescribeTasks({ folder: dir, files, facts, language: "en", kind: "trip", batch: 10 });
    expect(out.batches).toHaveLength(Math.ceil(files.length / 10));
    const task = JSON.parse(fs.readFileSync(out.batches[0], "utf8"));
    expect(task.prompt).toMatch(/DESCRIBE ONLY WHAT IS VISIBLE/);
    expect(fs.existsSync(task.photos[0].preview)).toBe(true);
    const answers = [
      { file: task.photos[0].file, ...DESCRIBED },
      { file: task.photos[1].file, caption: "no score" },
      { file: "photos/elsewhere.jpg", ...DESCRIBED },
    ];
    const r = importDescriptions({ folder: dir, answers, facts, language: "en" });
    expect(r.stored).toBe(1);
    expect(r.problems.map((p) => p.file)).toEqual([task.photos[1].file, "photos/elsewhere.jpg"]);
    expect(exportDescribeTasks({ folder: dir, files, facts, language: "en", kind: "trip" }).done).toBe(1);
  });

  test("the story task goes out once; its answer is checked like the API's", async () => {
    const { exportStoryTask, importStory } = await import("../src/ai/helper");
    const { dir, folder } = await cleanedCopy();
    const input = { book: folder.book, chapters: chaptersFor(folder), described: new Map() };
    const first = exportStoryTask(dir, input);
    expect(JSON.parse(fs.readFileSync(first.file!, "utf8")).request).toContain("Chapter 2026-08-14 at Bern");
    expect(() => importStory(dir, input, { chapters: "nope" })).toThrow();
    const story = importStory(dir, input, { subtitle: "", chapters: [{ key: "2026-08-14", title: "Old town", intro: "", captions: [{ photo: "p1", caption: "Morning" }] }] });
    expect(story.chapters["2026-08-14"].title).toBe("Old town");
    expect(exportStoryTask(dir, input)).toMatchObject({ file: null });
  });
});
