import fs from "node:fs";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { cleanFolder } from "../src/cleanup/clean";
import { applyEdits, applyOp, emptyEdits } from "../src/editor/edits";
import { createEditor, editorToken, type editorState } from "../src/editor/server";
import { readFolder, type PhotoFolder } from "../src/folder/read";
import type { Chapter } from "../src/folder/source";

/**
 * The editor: the edit rules on their own, then the server over HTTP on a
 * copy of example/trip (the key, the state, every kind of edit, the photos it
 * will serve, "ask for a change").
 */

type State = Awaited<ReturnType<typeof editorState>>;

const chapter = (key: string, photos: string[]): Chapter => ({ key, title: key, location: "", country: "", lat: NaN, lng: NaN, paragraphs: [], photos });

describe("edits", () => {
  const chapters = [chapter("a", ["1", "2", "3"]), chapter("b", ["4"])];
  const known = new Set(["1", "2", "3", "4", "5"]);

  test("remove, bring back, move, order and swap end where the owner put them", () => {
    let e = applyOp(emptyEdits(), { op: "remove", file: "2" }, chapters, known);
    expect(applyEdits(chapters, e).map((c) => c.photos)).toEqual([["1", "3"], ["4"]]);
    e = applyOp(e, { op: "bring-back", file: "5", chapter: "b", before: "4" }, applyEdits(chapters, e), known);
    expect(applyEdits(chapters, e).map((c) => c.photos)).toEqual([["1", "3"], ["5", "4"]]);
    e = applyOp(e, { op: "move", file: "1", chapter: "a" }, applyEdits(chapters, e), known);
    expect(applyEdits(chapters, e)[0].photos).toEqual(["3", "1"]);
    e = applyOp(e, { op: "swap", file: "3", with: "2" }, applyEdits(chapters, e), known);
    expect(applyEdits(chapters, e).map((c) => c.photos)).toEqual([["2", "1"], ["5", "4"]]);
  });

  test("titles and intros are the owner's; an empty intro clears the story's", () => {
    let e = applyOp(emptyEdits(), { op: "chapter-title", key: "a", title: " Old town " }, chapters, known);
    e = applyOp(e, { op: "chapter-intro", key: "a", intro: "" }, chapters, known);
    const [a] = applyEdits([{ ...chapters[0], paragraphs: ["From the story."] }], e);
    expect(a).toMatchObject({ title: "Old town", paragraphs: [] });
  });

  test("refuses what the book does not have", () => {
    expect(() => applyOp(emptyEdits(), { op: "remove", file: "x" }, chapters, known)).toThrow(/not a photo/);
    expect(() => applyOp(emptyEdits(), { op: "move", file: "1", chapter: "z" }, chapters, known)).toThrow(/no chapter z/);
    expect(() => applyOp(emptyEdits(), { op: "swap", file: "5", with: "1" }, chapters, known)).toThrow(/not in the book/);
  });
});

describe("the editor server", () => {
  let base = "";
  let token = "";
  let folder: PhotoFolder;
  const sent: string[] = [];
  let close = () => {};

  beforeAll(async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "photobook-editor-"));
    fs.cpSync(path.join(process.cwd(), "example", "trip"), dir, { recursive: true, filter: (src) => !src.includes(".photobook") });
    folder = await readFolder(dir);
    await cleanFolder(folder);
    const server = createEditor({ folder: async () => folder, sendRequest: async (t) => void sent.push(t) });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    token = editorToken(dir);
    close = () => server.close();
  });
  afterAll(() => close());

  const get = (p: string, withToken = true) => fetch(`${base}${p}${withToken ? `${p.includes("?") ? "&" : "?"}t=${token}` : ""}`);
  const post = (p: string, body: unknown) =>
    fetch(`${base}${p}?t=${token}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

  test("nothing without the book's key; the key in the link sets a cookie", async () => {
    expect((await get("/api/state", false)).status).toBe(403);
    expect((await get("/", false)).status).toBe(403);
    const page = await get("/");
    expect(page.status).toBe(200);
    expect(page.headers.get("set-cookie")).toMatch(/^pb=.+HttpOnly; SameSite=Strict/);
    const cookie = page.headers.get("set-cookie")!.split(";")[0];
    expect((await fetch(`${base}/api/state`, { headers: { cookie } })).status).toBe(200);
  });

  test("the state: chapters, left-out photos with their reason, and an honest price", async () => {
    const state = (await (await get("/api/state")).json()) as State;
    expect(state.chapters.map((c) => c.title)).toEqual(["Bern", "Thun", "Interlaken"]);
    expect(state.leftOut.map((l) => l.why).sort()).toEqual(["blurry", "burst", "screenshot"]);
    expect(state.pages).toBe(28);
    expect(state.price).toEqual({ state: "no_key", country: "CH" });
  });

  test("an edit answers with the new book", async () => {
    let state = (await (await post("/api/edit", { op: "swap", file: "photos/IMG_0002.jpg", with: "photos/IMG_0005.jpg" })).json()) as State;
    expect(state.chapters[0].photos.map((p) => p.file)).toContain("photos/IMG_0005.jpg");
    expect(state.leftOut.find((l) => l.file === "photos/IMG_0002.jpg")?.why).toBe("removed");
    state = (await (await post("/api/edit", { op: "caption", file: "photos/IMG_0011.jpg", caption: "By the lake" })).json()) as State;
    expect(state.chapters[1].photos[0].caption).toBe("By the lake");
    state = (await (await post("/api/edit", { op: "size", size: "pocket" })).json()) as State;
    expect(state.options).toEqual({ size: "pocket", cover: "soft" });
    state = (await (await post("/api/edit", { op: "cover", cover: "hard" })).json()) as State;
    expect(state.options.cover).toBe("soft"); // pocket has no hardcover: the editor keeps a printable product
    const bad = await post("/api/edit", { op: "remove", file: "../../etc/passwd" });
    expect(bad.status).toBe(400);
  });

  test("the pages are the engine's preview, and only the folder's photos are served", async () => {
    const html = await (await get("/preview")).text();
    expect(html).toContain('/photo?f=photos%2FIMG_0001.jpg');
    const photo = await get(`/photo?f=${encodeURIComponent("photos/IMG_0001.jpg")}`);
    expect(photo.headers.get("content-type")).toBe("image/jpeg");
    expect((await get(`/photo?f=${encodeURIComponent("book.json")}`)).status).toBe(404);
    expect((await get(`/photo?f=${encodeURIComponent("../../etc/passwd")}`)).status).toBe(404);
  });

  test("ask for a change: stored with the book and handed to Claude", async () => {
    const answer = await (await post("/api/ask", { text: "More of the lake" })).json();
    expect(answer).toEqual({ sent: true, stored: 1 });
    expect(sent[0]).toMatch(/the owner asks for a change in the editor: More of the lake/);
    expect((await post("/api/ask", { text: "  " })).status).toBe(400);
  });
});
