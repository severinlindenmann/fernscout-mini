/**
 * photobook: the command the skill runs.
 *
 *   npm run photobook -- build <folder> [--size square] [--cover soft|hard] [--out <dir>]
 *   npm run photobook -- build --trip <content-dir> <trip-id> [...]
 *
 * Reads a standard photo folder (or a fernscout-mini trip), plans the book and
 * writes the print PDFs, an HTML preview and a short report to
 * `<folder>/.photobook/book/` unless `--out` says otherwise.
 */
import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { buildPhotobook, specFor } from "./engine/build.ts";
import { DEFAULT_OPTIONS, type BookOptions } from "./engine/options.ts";
import { planBook } from "./engine/plan.ts";
import { renderPreview } from "./engine/preview.ts";
import { BOOK_SIZES, type CoverType } from "./engine/spec.ts";
import { readFolder, type PhotoFolder } from "./folder/read.ts";
import { readTrip } from "./folder/trip.ts";
import { toBookSource } from "./folder/source.ts";

function fail(message: string): never {
  console.error(`photobook: ${message}`);
  process.exit(2);
}

export async function loadFolder(positionals: string[], trip: boolean): Promise<PhotoFolder> {
  if (trip) {
    const [content, id] = positionals;
    if (!content || !id) fail("--trip needs <content-dir> <trip-id>");
    return readTrip(content, id);
  }
  const [dir] = positionals;
  if (!dir) fail("name the photo folder");
  return readFolder(dir);
}

export function bookOptions(folder: PhotoFolder, size: string, cover: string): BookOptions {
  if (!BOOK_SIZES[size]) fail(`unknown --size "${size}". One of: ${Object.keys(BOOK_SIZES).join(", ")}`);
  if (cover !== "soft" && cover !== "hard") fail(`--cover is soft or hard`);
  return { ...DEFAULT_OPTIONS, size, coverType: cover as CoverType, locale: folder.book.language };
}

async function build(argv: string[]) {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      trip: { type: "boolean", default: false },
      size: { type: "string", default: "square" },
      cover: { type: "string", default: "soft" },
      out: { type: "string" },
    },
  });
  const folder = await loadFolder(positionals, values.trip!);
  const options = bookOptions(folder, values.size!, values.cover!);
  const outDir = values.out ?? path.join(folder.dir, ".photobook", "book");
  fs.mkdirSync(outDir, { recursive: true });
  const source = toBookSource(folder);
  const resolveFile = (file: string) => path.join(folder.dir, file);

  const result = await buildPhotobook({ source, options, outDir, resolveFile });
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

const [command, ...rest] = process.argv.slice(2);
if (command === "build") await build(rest);
else fail(`unknown command "${command ?? ""}". Commands: build`);
