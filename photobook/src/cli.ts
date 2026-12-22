/**
 * photobook: the command the skill runs.
 *
 *   npm run photobook -- build <folder> [--size square] [--cover soft|hard] [--out <dir>]
 *   npm run photobook -- build --trip <content-dir> <trip-id> [...]
 *   npm run photobook -- clean <folder>             (or --trip ...)
 *   npm run photobook -- keep <folder> <photo>...   bring left-out photos back
 *   npm run photobook -- ai-ok <folder> --note "<who said yes, where>"   the owner's OK to send previews
 *   npm run photobook -- describe <folder> --helper [--batch 20]   description tasks for the helper (subscription)
 *   npm run photobook -- describe-import <folder> <answer.json>...  check and keep the helper's descriptions (or --trip ...)
 *   npm run photobook -- story <folder> --helper                   the story task for the helper
 *   npm run photobook -- story-import <folder> <answer.json>       check and keep the helper's story
 *   npm run photobook -- describe|story <folder> [--limit 1] [--again]   the same through the API (needs a key)
 *   npm run photobook -- prepare-order <folder> [--country CH]   build, check and price the order; nothing is sent
 *   npm run photobook -- draft-order <folder>   the free Gelato draft order (needs prepare-order first)
 *   npm run photobook -- prepare-bundle <bundle-dir>   several books (bundle.json): build, check, one price; nothing is sent
 *   npm run photobook -- draft-bundle <bundle-dir>     one free Gelato draft order for all of them
 *   npm run photobook -- bundle <bundle-dir> [--port 4331] [--host 127.0.0.1] [--link-host <name>]   the page that orders them together
 *   npm run photobook -- edit <folder> [--port 4330] [--host 127.0.0.1] [--link-host <name the owner opens>] [--ticket PER-n]
 *
 * Reads a standard photo folder (or a fernscout-mini trip), plans the book and
 * writes the print PDFs, an HTML preview and a short report to
 * `<folder>/.photobook/book/` unless `--out` says otherwise.
 */
import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { buildPhotobook, specFor } from "./engine/build.ts";
import type { BookOptions } from "./engine/options.ts";
import { planBook } from "./engine/plan.ts";
import { renderPreview } from "./engine/preview.ts";
import { BOOK_SIZES, type CoverType } from "./engine/spec.ts";
import { readFolder, type PhotoFolder } from "./folder/read.ts";
import { readTrip } from "./folder/trip.ts";
import { cleanFolder, cleanupLine, keepPhotos } from "./cleanup/clean.ts";
import { previewName, readFacts } from "./cleanup/measure.ts";
import { aiAllowed, allowAi, assembleSource, chaptersFor, kindOptions, selectedPhotos } from "./assemble.ts";
import { ClaudeClient } from "./ai/claude.ts";
import { Budget, OverLimit } from "./ai/cost.ts";
import { describeAll, descriptionsFor } from "./ai/describe.ts";
import { writeStory, type StoryInput } from "./ai/story.ts";
import { exportDescribeTasks, exportStoryTask, importDescriptions, importStory } from "./ai/helper.ts";
import { lintLayout } from "./engine/free.ts";
import { DESIGN_VOCABULARY, activeDesign, designedOptions, listDesigns, readDesign, saveDesign, useDesign, type Design } from "./design.ts";
import { createEditor, editorToken, loadGelatoKey, optionsFor } from "./editor/server.ts";
import { checkReport } from "./order/check.ts";
import { prepareOrder, readAddress, submitDraft } from "./order/order.ts";
import { TravelHost } from "./order/travel.ts";
import { prepareBundle, submitBundleDraft } from "./order/bundle.ts";
import { createBundleServer, loadBundleFolders } from "./editor/bundle.ts";

function fail(message: string): never {
  console.error(`photobook: ${message}`);
  process.exit(2);
}

/** Paths count from where the command was typed: npm runs scripts inside photobook/ but keeps that place in INIT_CWD. */
const here = (p: string) => path.resolve(process.env.INIT_CWD ?? process.cwd(), p);

export async function loadFolder(positionals: string[], trip: boolean): Promise<PhotoFolder> {
  if (trip) {
    const [content, id] = positionals;
    if (!content || !id) fail("--trip needs <content-dir> <trip-id>");
    return readTrip(here(content), id);
  }
  const [dir] = positionals;
  if (!dir) fail("name the photo folder");
  return readFolder(here(dir));
}

export function bookOptions(folder: PhotoFolder, size: string, cover: string, design?: Design): BookOptions {
  if (!BOOK_SIZES[size]) fail(`unknown --size "${size}". One of: ${Object.keys(BOOK_SIZES).join(", ")}`);
  if (cover !== "soft" && cover !== "hard") fail(`--cover is soft or hard`);
  return { ...designedOptions(folder, design), size, coverType: cover as CoverType };
}

async function build(argv: string[]) {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      trip: { type: "boolean", default: false },
      size: { type: "string" },
      cover: { type: "string" },
      out: { type: "string" },
      design: { type: "string" },
      preview: { type: "boolean", default: false },
    },
  });
  const folder = await loadFolder(positionals, values.trip!);
  // --design builds a kept design without making it the one that prints, into its own folder.
  const design = values.design ? readDesign(folder.dir, values.design) : undefined;
  if (values.design && !design) fail(`no design "${values.design}"; see: photobook design list <folder>`);
  // The flags win; without them the design's and the editor's choice of size and cover.
  const chosen = design ? designedOptions(folder, design) : optionsFor(folder);
  const options = bookOptions(folder, values.size ?? chosen.size, values.cover ?? chosen.coverType, design);
  const bookDir = design ? path.join(folder.dir, ".photobook", "designs", design.name) : path.join(folder.dir, ".photobook", "book");
  // --preview: the same pages from the small previews, one light PDF to look at (and attach), never to print.
  const outDir = values.out ? here(values.out) : values.preview ? path.join(bookDir, "preview") : bookDir;
  fs.mkdirSync(outDir, { recursive: true });
  // After a clean-up only its candidates, with the AI descriptions and story when they exist.
  const source = assembleSource(folder);
  const resolveFile = (file: string) => {
    const small = path.join(folder.dir, previewName(file));
    return values.preview && fs.existsSync(small) ? small : path.join(folder.dir, file);
  };

  const result = await buildPhotobook({ source, options, outDir, resolveFile });
  if (values.preview) {
    const name = `${design?.name ?? "book"}-preview.pdf`;
    fs.renameSync(path.join(outDir, "book.pdf"), path.join(outDir, name));
    for (const f of ["book-interior.pdf", "book-cover.pdf"]) fs.rmSync(path.join(outDir, f), { force: true });
    console.log(`preview: ${path.join(outDir, name)} (${(fs.statSync(path.join(outDir, name)).size / 1e6).toFixed(1)} MB, not for print)`);
  }
  const book = planBook(source, specFor(options), options);
  fs.writeFileSync(path.join(outDir, "preview.html"), renderPreview(book, outDir, resolveFile));
  const report = {
    title: book.title,
    size: options.size,
    cover: options.coverType,
    photos: folder.photos.length,
    printed: book.photoCount,
    pages: result.pages,
    volumes: result.volumes,
    files: result.files,
    missing: result.missing,
    problems: folder.problems,
    warnings: book.warnings.map((w) => `${w.code}: ${w.detail}`),
  };
  fs.writeFileSync(path.join(outDir, "report.json"), JSON.stringify(report, null, 2) + "\n");
  console.log(
    `${book.title}: ${report.printed} of ${report.photos} photos, ${result.pages} pages ` +
      `(${options.size}, ${options.coverType} cover) -> ${outDir}`,
  );
  for (const p of folder.problems) console.log(`  ! ${p.file}: ${p.problem}`);
}

async function clean(argv: string[]) {
  const { values, positionals } = parseArgs({ args: argv, allowPositionals: true, options: { trip: { type: "boolean", default: false } } });
  const folder = await loadFolder(positionals, values.trip!);
  const result = await cleanFolder(folder, (done, total) => {
    if (process.stderr.isTTY) process.stderr.write(`\rmeasuring ${done}/${total}`);
  });
  if (process.stderr.isTTY) process.stderr.write("\n");
  console.log(cleanupLine(result));
  console.log(`  details: ${path.join(folder.dir, ".photobook", "cleanup.json")}`);
}

async function keep(argv: string[]) {
  const { values, positionals } = parseArgs({ args: argv, allowPositionals: true, options: { trip: { type: "boolean", default: false } } });
  const head = values.trip ? positionals.slice(0, 2) : positionals.slice(0, 1);
  const files = positionals.slice(head.length);
  const folder = await loadFolder(head, values.trip!);
  const known = new Set(folder.photos.map((p) => p.file));
  const unknown = files.filter((f) => !known.has(f));
  if (unknown.length) fail(`not photos of this folder: ${unknown.join(", ")}`);
  const kept = keepPhotos(folder.dir, files);
  console.log(`kept ${files.length}; ${kept.size} photos are now always in the book's candidates`);
}

const AI_OPTIONS = {
  trip: { type: "boolean", default: false },
  limit: { type: "string" },
  again: { type: "boolean", default: false },
  note: { type: "string" },
  helper: { type: "boolean", default: false },
  batch: { type: "string" },
} as const;

async function aiFolder(argv: string[]) {
  const { values, positionals } = parseArgs({ args: argv, allowPositionals: true, options: AI_OPTIONS });
  const folder = await loadFolder(positionals, values.trip!);
  const limit = values.limit === undefined ? undefined : Number(values.limit);
  if (limit !== undefined && !(limit > 0)) fail("--limit is a number of US dollars, like 1 or 2.50");
  return { folder, values, budget: new Budget(folder.dir, limit) };
}

function needsOk(dir: string) {
  if (!aiAllowed(dir)) {
    fail(
      "this book has no OK to send its previews to Anthropic yet. Ask the owner (orch ask), " +
        'then record it: npm run photobook -- ai-ok <folder> --note "<who, where>"',
    );
  }
}

function storyInputFor(folder: PhotoFolder): StoryInput {
  const described = descriptionsFor(folder.dir, readFacts(folder.dir), folder.book.language);
  const photoNotes = new Map(folder.photos.filter((p) => p.note).map((p) => [p.file, p.note!]));
  return { book: folder.book, chapters: chaptersFor(folder), described, notes: folder.notes, photoNotes };
}

/** The folder (one path, or --trip <content-dir> <trip-id>) and the answer files after it. */
async function importArgs(argv: string[]) {
  const { values, positionals } = parseArgs({ args: argv, allowPositionals: true, options: { trip: { type: "boolean", default: false } } });
  const head = values.trip ? positionals.slice(0, 2) : positionals.slice(0, 1);
  const folder = await loadFolder(head, values.trip!);
  return { folder, files: positionals.slice(head.length) };
}

async function describeImport(argv: string[]) {
  const { folder, files } = await importArgs(argv);
  needsOk(folder.dir);
  for (const file of files) {
    const r = importDescriptions({ folder: folder.dir, answers: JSON.parse(fs.readFileSync(here(file), "utf8")), facts: readFacts(folder.dir), language: folder.book.language });
    console.log(`${file}: ${r.stored} descriptions kept`);
    for (const p of r.problems) console.log(`  ! ${p.file}: ${p.problem}`);
  }
}

async function storyImport(argv: string[]) {
  const { folder, files } = await importArgs(argv);
  needsOk(folder.dir);
  const [file] = files;
  if (!file) fail("name the answer file");
  const story = importStory(folder.dir, storyInputFor(folder), JSON.parse(fs.readFileSync(here(file), "utf8")));
  console.log(`story kept: ${Object.keys(story.chapters).length} chapters, ${Object.keys(story.captions).length} captions`);
}

async function aiOk(argv: string[]) {
  const { folder, values } = await aiFolder(argv);
  if (!values.note) fail('say where the owner gave the OK: --note "PER-87 q1, 6 Dec 2026"');
  allowAi(folder.dir, values.note!);
  console.log(`recorded: previews of ${folder.book.title} may go to Anthropic (${values.note})`);
}

async function describe(argv: string[]) {
  const { folder, budget, values } = await aiFolder(argv);
  needsOk(folder.dir);
  const facts = readFacts(folder.dir);
  const files = selectedPhotos(folder).map((p) => p.file).filter((f) => facts[f]);
  if (files.length === 0) fail("nothing measured yet: run clean first");
  if (values.helper) {
    const r = exportDescribeTasks({ folder: folder.dir, files, facts, language: folder.book.language, kind: folder.book.kind, batch: values.batch ? Number(values.batch) : undefined });
    console.log(`${r.todo} photos to describe, ${r.done} already are. Tasks for the helper:`);
    for (const b of r.batches) console.log(`  ${b}`);
    if (r.batches.length) console.log("Each: look at the previews, write the answers to its answerFile, then: describe-import <folder> <answerFile>");
    return;
  }
  try {
    const r = await describeAll({
      folder: folder.dir, files, facts, language: folder.book.language, kind: folder.book.kind,
      client: new ClaudeClient(), budget,
      onProgress: (done, total) => process.stderr.isTTY && process.stderr.write(`\rdescribing ${done}/${total}`),
    });
    if (process.stderr.isTTY) process.stderr.write("\n");
    console.log(`${r.described} described, ${r.reused} already were; $${r.spentUsd.toFixed(4)} now, $${budget.ledger.spentUsd.toFixed(4)} of $${budget.ledger.limitUsd.toFixed(2)} for this book`);
    for (const f of r.declined) console.log(`  declined: ${f}`);
    for (const f of r.failed) console.log(`  ! ${f.file}: ${f.problem}`);
  } catch (error) {
    if (error instanceof OverLimit) fail(error.message);
    throw error;
  }
}

async function story(argv: string[]) {
  const { folder, values, budget } = await aiFolder(argv);
  needsOk(folder.dir);
  const input = storyInputFor(folder);
  if (values.helper) {
    const r = exportStoryTask(folder.dir, input);
    if (r.reused) console.log("story unchanged (same chapters and photos); nothing to write");
    else console.log(`Story task for the helper: ${r.file}\nWrite the answer to its answerFile, then: story-import <folder> <answerFile>`);
    return;
  }
  try {
    const r = await writeStory(folder.dir, input, new ClaudeClient(), budget, { again: values.again });
    console.log(
      r.reused
        ? "story unchanged (same chapters and photos); --again writes it anew"
        : `story written: ${Object.keys(r.story.chapters).length} chapters, ${Object.keys(r.story.captions).length} captions; $${r.spentUsd.toFixed(4)}, $${budget.ledger.spentUsd.toFixed(4)} of $${budget.ledger.limitUsd.toFixed(2)} for this book`,
    );
  } catch (error) {
    if (error instanceof OverLimit) fail(error.message);
    throw error;
  }
}

async function edit(argv: string[]) {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      trip: { type: "boolean", default: false },
      port: { type: "string", default: "4330" },
      host: { type: "string", default: "127.0.0.1" },
      ticket: { type: "string" },
      "link-host": { type: "string" },
    },
  });
  const folder = await loadFolder(positionals, values.trip!);
  const server = createEditor({ folder: async () => folder, ticket: values.ticket });
  const port = Number(values.port);
  const hosts = values.host!.split(",").map((h) => h.trim()).filter(Boolean);
  // One server, listening on each address asked for (loopback and the private network), never on all.
  for (const host of hosts) {
    await new Promise<void>((resolve, reject) => {
      const s = hosts.indexOf(host) === 0 ? server : createEditor({ folder: async () => folder, ticket: values.ticket });
      s.once("error", reject).listen(port, host, () => resolve());
    });
  }
  const token = editorToken(folder.dir);
  for (const host of hosts) console.log(`editor: http://${host}:${port}/?t=${token}`);
  // On BATTLEBOX a forwarder brings ports 8795-8799 of 127.0.0.1 to the private network (Management, MGMT-65).
  if (values["link-host"]) console.log(`private link: http://${values["link-host"]}:${port}/?t=${token}`);
}

async function prepare(argv: string[]) {
  const { values, positionals } = parseArgs({ args: argv, allowPositionals: true, options: { trip: { type: "boolean", default: false }, country: { type: "string" } } });
  const folder = await loadFolder(positionals, values.trip!);
  const prepared = await prepareOrder(folder, { country: values.country });
  console.log(`${folder.book.title}: ${prepared.pages} pages, ${prepared.size}, ${prepared.cover} cover`);
  console.log(checkReport(prepared.check));
  const q = prepared.quote;
  console.log("error" in q ? `Price: none (${q.error})` : `Price: ${(q.totalMinor / 100).toFixed(2)} ${q.currency} (print ${(q.printMinor / 100).toFixed(2)} + postage ${(q.shipMinor / 100).toFixed(2)} to ${q.country})`);
  console.log(`Files: ${prepared.dir} (proof: book.pdf). Nothing was sent.`);
}

async function draftOrder(argv: string[]) {
  const { values, positionals } = parseArgs({ args: argv, allowPositionals: true, options: { trip: { type: "boolean", default: false } } });
  const folder = await loadFolder(positionals, values.trip!);
  const to = readAddress();
  if (!to) fail("no address yet: put name, line1, postcode, city, country (CH) and email in ~/.config/photobook/address.json");
  const record = await submitDraft(folder.dir, new TravelHost(), to!);
  console.log(`Gelato took the draft ${record.draft!.providerRef}: it fetches and checks the files and prints nothing.`);
  console.log(`The files' link works until ${record.draft!.expiresAt}.`);
}

const chf = (minor: number) => (minor / 100).toFixed(2);

async function prepareBundleCmd(argv: string[]) {
  const { positionals } = parseArgs({ args: argv, allowPositionals: true });
  if (!positionals[0]) fail("name the bundle folder (with bundle.json)");
  const dir = here(positionals[0]);
  const record = await prepareBundle(dir, await loadBundleFolders(dir));
  for (const b of record.books) console.log(`${b.ok ? "passed" : "FAILED"}  ${b.title}: ${b.pages} pages${b.printMinor != null ? `, print ${chf(b.printMinor)}` : ""}`);
  const q = record.quote;
  console.log("error" in q ? `Price: none (${q.error})` : `Price: ${chf(q.totalMinor)} ${q.currency} (print ${chf(q.printMinor)} + one postage ${chf(q.shipMinor)}, ${q.shipmentMethodUid}), without VAT`);
  console.log("Nothing was sent.");
}

async function draftBundleCmd(argv: string[]) {
  const { positionals } = parseArgs({ args: argv, allowPositionals: true });
  if (!positionals[0]) fail("name the bundle folder (with bundle.json)");
  const dir = here(positionals[0]);
  const to = readAddress();
  if (!to) fail("no address yet: ~/.config/photobook/address.json");
  const record = await submitBundleDraft(dir, await loadBundleFolders(dir), new TravelHost(), to!);
  const bill = record.draft!.bill;
  console.log(`Gelato took the draft ${record.draft!.providerRef} for ${record.books.length} books: it checks the files and prints nothing.`);
  console.log(bill ? `Gelato's bill for it: ${chf(bill.totalMinor)} ${bill.currency} incl. VAT ${chf(bill.vatMinor)}` : "Gelato's bill is not known yet.");
}

async function bundleCmd(argv: string[]) {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: { port: { type: "string", default: "4331" }, host: { type: "string", default: "127.0.0.1" }, "link-host": { type: "string" } },
  });
  if (!positionals[0]) fail("name the bundle folder (with bundle.json)");
  const dir = here(positionals[0]);
  await loadBundleFolders(dir);
  const port = Number(values.port);
  const hosts = values.host!.split(",").map((h) => h.trim()).filter(Boolean);
  for (const host of hosts) {
    await new Promise<void>((resolve, reject) => createBundleServer({ dir }).once("error", reject).listen(port, host, () => resolve()));
  }
  const token = editorToken(dir);
  for (const host of hosts) console.log(`bundle: http://${host}:${port}/?t=${token}`);
  if (values["link-host"]) console.log(`private link: http://${values["link-host"]}:${port}/?t=${token}`);
}

/** design options | list | add <file> | use <name>: the agent's own designs (see src/design.ts). */
async function design(argv: string[]) {
  const { values, positionals } = parseArgs({ args: argv, allowPositionals: true, options: { trip: { type: "boolean", default: false }, json: { type: "boolean", default: false } } });
  const [action, ...rest] = positionals;
  if (action === "options") {
    console.log(JSON.stringify(DESIGN_VOCABULARY, null, 2));
    return;
  }
  const head = values.trip ? rest.slice(0, 2) : rest.slice(0, 1);
  const args = rest.slice(head.length);
  const folder = await loadFolder(head, values.trip!);
  if (action === "list") {
    const active = activeDesign(folder.dir)?.name;
    const kept = listDesigns(folder.dir);
    if (!kept.length) console.log("no designs yet: write one and run design add <folder> <file>");
    for (const d of kept) console.log(`${d.name === active ? "*" : " "} ${d.name}: ${d.idea ?? ""}`);
    return;
  }
  if (action === "add") {
    if (!args.length) fail("name the design file(s)");
    for (const file of args) {
      const design = JSON.parse(fs.readFileSync(here(file), "utf8")) as Design;
      const problems = saveDesign(folder, design);
      if (problems.length) fail(`${file}: ${problems.join("; ")}`);
      console.log(`${file}: kept`);
      if (design.layout) {
        const issues = lintLayout(design.layout, specFor(designedOptions(folder, design)), new Map(folder.photos.map((p) => [p.file, { width: p.width, height: p.height }])));
        const count = (s: string) => issues.filter((i) => i.severity === s).length;
        console.log(`  lint: ${count("high")} high, ${count("medium")} medium, ${count("low")} low; details: photobook design lint <folder> ${design.name}`);
      }
    }
    return;
  }
  if (action === "use") {
    if (!args[0]) fail("name the design");
    try {
      const d = useDesign(folder, args[0]);
      console.log(`${d.name} is now the design that prints`);
    } catch (error) {
      fail((error as Error).message);
    }
    return;
  }
  if (action === "lint") {
    // The visual problems of a design's free layout, measured with the renderer's own text layout.
    const d = args[0] ? readDesign(folder.dir, args[0]) : activeDesign(folder.dir);
    if (!d) fail(args[0] ? `no design "${args[0]}"` : "no design chosen; name one");
    if (!d!.layout) {
      console.log(`${d!.name} has no free layout; nothing to lint`);
      return;
    }
    const spec = specFor(designedOptions(folder, d));
    const issues = lintLayout(d!.layout, spec, new Map(folder.photos.map((p) => [p.file, { width: p.width, height: p.height }])));
    if (values.json) {
      console.log(JSON.stringify(issues, null, 1));
      return;
    }
    if (!issues.length) console.log(`${d!.name}: no problems found`);
    for (const i of issues) console.log(`${i.severity.padEnd(6)} ${i.where}: ${i.problem}`);
    const high = issues.filter((i) => i.severity === "high").length;
    if (high) console.log(`${high} high: fix them before showing the design`);
    return;
  }
  fail("design options | list <folder> | add <folder> <file>... | use <folder> <name> | lint <folder> [<name>] [--json]");
}

const commands: Record<string, (argv: string[]) => Promise<void>> = { design, build, clean, keep, "ai-ok": aiOk, describe, story, edit, "prepare-order": prepare, "draft-order": draftOrder, "prepare-bundle": prepareBundleCmd, "draft-bundle": draftBundleCmd, bundle: bundleCmd, "describe-import": describeImport, "story-import": storyImport };
loadGelatoKey();
const [command, ...rest] = process.argv.slice(2);
if (!commands[command ?? ""]) fail(`unknown command "${command ?? ""}". Commands: ${Object.keys(commands).join(", ")}`);
await commands[command](rest);
