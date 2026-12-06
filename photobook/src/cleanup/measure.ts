import fs from "node:fs";
import path from "node:path";
import sharp from "sharp";
import { readExif } from "../app/ingest/exif.ts";
import { dHash, DHASH_GRID } from "../app/ingest/hash.ts";
import { IMAGE_MAX_PIXELS } from "../app/validate/media.ts";

/**
 * What only the pixels can say about a photo, measured once and kept in
 * `<folder>/.photobook/facts.json` so a second run (or the AI step) never
 * decodes the original again. One decode per photo: everything is read off a
 * small preview, which is also written to `.photobook/previews/` for the AI
 * descriptions (they never see the original).
 *
 * The arithmetic is Fernscout's (lib/ingest/imageFacts.ts, image.ts): dHash on
 * a 9x9 grey grid, brightness as mean luminance 0..1, sharp's entropy. Added
 * here: `blur`, the variance of a Laplacian on the 512 px grey preview.
 */

export const FACTS_VERSION = 1;
/** Long edge of the preview the AI step reads (and the measures are taken on). */
export const PREVIEW_EDGE = 1024;
const BLUR_EDGE = 512;

export type PhotoFacts = {
  /** Size and mtime of the file measured, so a replaced photo is measured again. */
  bytes: number;
  mtimeMs: number;
  phash: string;
  brightness: number;
  entropy: number;
  /** Variance of the Laplacian on a 512 px grey preview. Higher is crisper. */
  blur: number;
  make?: string;
  model?: string;
  /** Preview file, relative to the folder. */
  preview: string;
};

type FactsFile = { version: number; photos: Record<string, PhotoFacts> };

const round = (n: number) => Math.round(n * 1e4) / 1e4;

export function workDir(folder: string): string {
  return path.join(folder, ".photobook");
}

function factsPath(folder: string): string {
  return path.join(workDir(folder), "facts.json");
}

export function readFacts(folder: string): Record<string, PhotoFacts> {
  try {
    const raw = JSON.parse(fs.readFileSync(factsPath(folder), "utf8")) as FactsFile;
    return raw.version === FACTS_VERSION ? raw.photos : {};
  } catch {
    return {};
  }
}

function laplacianVariance(data: Buffer, w: number, h: number): number {
  let n = 0;
  let sum = 0;
  let squares = 0;
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      const v = data[i - 1] + data[i + 1] + data[i - w] + data[i + w] - 4 * data[i];
      sum += v;
      squares += v * v;
      n++;
    }
  }
  if (n === 0) return 0;
  const mean = sum / n;
  return squares / n - mean * mean;
}

/** Where a photo's small preview lives, relative to the folder. */
export function previewName(file: string): string {
  return path.join(".photobook", "previews", file.replace(/[/\\]/g, "__").replace(/\.jpe?g$/i, "") + ".jpg");
}

/** Measure one photo (path relative to the folder). */
export async function measurePhoto(folder: string, file: string): Promise<PhotoFacts> {
  const abs = path.join(folder, file);
  const stat = fs.statSync(abs);
  const preview = await sharp(abs, { limitInputPixels: IMAGE_MAX_PIXELS })
    .rotate()
    .resize(PREVIEW_EDGE, PREVIEW_EDGE, { fit: "inside", withoutEnlargement: true })
    .jpeg({ quality: 80 })
    .toBuffer();
  const previewFile = previewName(file);
  fs.mkdirSync(path.dirname(path.join(folder, previewFile)), { recursive: true });
  fs.writeFileSync(path.join(folder, previewFile), preview);

  const [stats, grid, grey] = await Promise.all([
    sharp(preview).stats(),
    sharp(preview).resize(DHASH_GRID, DHASH_GRID, { fit: "fill" }).greyscale().raw().toBuffer(),
    sharp(preview).resize(BLUR_EDGE, BLUR_EDGE, { fit: "inside" }).greyscale().raw().toBuffer({ resolveWithObject: true }),
  ]);
  const colour = stats.channels.slice(0, 3);
  const head = Buffer.alloc(128 * 1024);
  const fd = fs.openSync(abs, "r");
  const n = fs.readSync(fd, head, 0, head.length, 0);
  fs.closeSync(fd);
  let exif: ReturnType<typeof readExif> = {};
  try {
    exif = readExif(new Uint8Array(head.subarray(0, n)));
  } catch {
    // No EXIF is an answer too: screenshots and forwards have none.
  }
  return {
    bytes: stat.size,
    mtimeMs: stat.mtimeMs,
    phash: dHash(new Uint8Array(grid)),
    brightness: round(colour.reduce((s, c) => s + c.mean, 0) / colour.length / 255),
    entropy: round(stats.entropy),
    blur: round(laplacianVariance(grey.data, grey.info.width, grey.info.height)),
    ...(exif.make ? { make: exif.make } : {}),
    ...(exif.model ? { model: exif.model } : {}),
    preview: previewFile,
  };
}

/**
 * Facts for every photo, measured only where the cache has none for these
 * bytes. `onProgress` is told how many are done, for a long folder.
 */
export async function measureAll(
  folder: string,
  files: string[],
  onProgress?: (done: number, total: number) => void,
): Promise<{ facts: Record<string, PhotoFacts>; failed: { file: string; problem: string }[] }> {
  const cached = readFacts(folder);
  const facts: Record<string, PhotoFacts> = {};
  const failed: { file: string; problem: string }[] = [];
  const todo: string[] = [];
  for (const file of files) {
    const known = cached[file];
    const stat = fs.statSync(path.join(folder, file));
    if (known && known.bytes === stat.size && known.mtimeMs === stat.mtimeMs && fs.existsSync(path.join(folder, known.preview))) {
      facts[file] = known;
    } else {
      todo.push(file);
    }
  }
  let done = files.length - todo.length;
  const worker = async () => {
    for (let file = todo.shift(); file !== undefined; file = todo.shift()) {
      try {
        facts[file] = await measurePhoto(folder, file);
      } catch (error) {
        failed.push({ file, problem: `could not be measured: ${(error as Error).message}` });
      }
      onProgress?.(++done, files.length);
    }
  };
  await Promise.all(Array.from({ length: 4 }, worker));
  fs.mkdirSync(workDir(folder), { recursive: true });
  const file: FactsFile = { version: FACTS_VERSION, photos: facts };
  fs.writeFileSync(factsPath(folder), JSON.stringify(file, null, 1) + "\n");
  return { facts, failed };
}
