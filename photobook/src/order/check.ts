import fs from "node:fs";
import path from "node:path";
import { pdfxReadiness } from "../engine/pdfx.ts";
import type { Photobook } from "../engine/plan.ts";
import { fitsRule, type BookSpec } from "../engine/spec.ts";

/**
 * The check before any order, on the files that would be sent. Each line is
 * what Gelato's prepress refuses (Fernscout learned these from real test
 * prints), checked here so a draft order is never the first to find out:
 *
 * - the page count fits Gelato's rule (28-200, even);
 * - the interior file has the book's pages plus 2 blank leaves (B1173: the
 *   files must total pageCount + 3 with the cover);
 * - the cover sheet is the size the cover geometry says, spine included;
 * - every photo was found and embedded;
 * - no photo prints below the hero floor of 200 DPI (a warning, not a stop);
 * - colours: PDF/X readiness, said plainly (no ICC profile means plain RGB).
 */

export type CheckLine = { ok: boolean; what: string; detail: string; blocking: boolean };
export type CheckResult = { ok: boolean; lines: CheckLine[] };

const PT_PER_MM = 72 / 25.4;

/** `/Count n` of the page tree and every page's `/MediaBox`, read straight from our own PDF writer's output. */
export function pdfFacts(bytes: Buffer): { pages: number; mediaBoxes: [number, number][] } {
  const text = bytes.toString("latin1");
  const count = /\/Type \/Pages[^>]*?\/Count (\d+)/.exec(text) ?? /\/Count (\d+)[^>]*?\/Type \/Pages/.exec(text);
  const boxes = [...text.matchAll(/\/MediaBox \[\s*0 0 ([\d.]+) ([\d.]+)\s*\]/g)].map((m) => [Number(m[1]), Number(m[2])] as [number, number]);
  return { pages: count ? Number(count[1]) : -1, mediaBoxes: boxes };
}

export function checkBook(input: {
  book: Photobook;
  spec: BookSpec;
  dir: string;
  files: string[];
  missing: string[];
  iccProfile: boolean;
}): CheckResult {
  const { book, spec, dir } = input;
  const lines: CheckLine[] = [];
  const add = (ok: boolean, what: string, detail: string, blocking = true) => lines.push({ ok, what, detail, blocking });

  for (const volume of book.volumes) {
    const stem = book.volumes.length > 1 ? `v${volume.index}` : "book";
    const label = book.volumes.length > 1 ? `Volume ${volume.index}: ` : "";
    add(
      fitsRule(volume.interiorPages, spec.pageCount),
      `${label}page count`,
      `${volume.interiorPages} pages; Gelato takes ${spec.pageCount.min}-${spec.pageCount.max}, in steps of ${spec.pageCount.multipleOf}`,
    );
    const interiorFile = path.join(dir, `${stem}-interior.pdf`);
    const coverFile = path.join(dir, `${stem}-cover.pdf`);
    if (!fs.existsSync(interiorFile) || !fs.existsSync(coverFile)) {
      add(false, `${label}files`, `${stem}-interior.pdf or ${stem}-cover.pdf is missing; build the book first`);
      continue;
    }
    const interior = pdfFacts(fs.readFileSync(interiorFile));
    add(
      interior.pages === volume.interiorPages + 2,
      `${label}interior file`,
      `${interior.pages} pages in the file for ${volume.interiorPages} book pages (Gelato wants pages + 2 blank leaves)`,
    );
    const cover = pdfFacts(fs.readFileSync(coverFile));
    const box = cover.mediaBoxes[0];
    const wantW = volume.cover.widthMm;
    const wantH = volume.cover.heightMm;
    const sizeOk = Boolean(box) && Math.abs(box[0] / PT_PER_MM - wantW) < 0.5 && Math.abs(box[1] / PT_PER_MM - wantH) < 0.5;
    add(
      cover.pages === 1 && sizeOk,
      `${label}cover and spine`,
      box
        ? `${(box[0] / PT_PER_MM).toFixed(1)} x ${(box[1] / PT_PER_MM).toFixed(1)} mm, wanted ${wantW.toFixed(1)} x ${wantH.toFixed(1)} mm with a ${volume.spineWidthMm.toFixed(1)} mm spine`
        : "no page size found in the cover file",
    );
  }

  add(input.missing.length === 0, "photos", input.missing.length ? `not found: ${input.missing.slice(0, 5).join(", ")}` : "every photo found and embedded");

  const soft = book.warnings.filter((w) => w.code === "low-resolution");
  add(soft.length === 0, "resolution", soft.length ? `${soft.length} photos print under 200 DPI (they still print, a little soft)` : "every photo at 200 DPI or more", false);

  const readiness = pdfxReadiness({ outputIntent: input.iccProfile, fontsEmbedded: true, cmykContent: false, transparency: false });
  add(
    true,
    "colours",
    readiness.version
      ? `PDF/X (${readiness.version}) with the printer's colour profile`
      : "plain RGB with embedded fonts, no colour profile: Gelato converts the colours itself (fine for a first print; a profile comes with PRINT_ICC_PROFILE)",
    false,
  );

  return { ok: lines.every((l) => l.ok || !l.blocking), lines };
}

export function checkReport(result: CheckResult): string {
  return [
    result.ok ? "Check passed." : "Check FAILED: nothing is sent to Gelato.",
    ...result.lines.map((l) => `  ${l.ok ? "ok  " : l.blocking ? "FAIL" : "warn"} ${l.what}: ${l.detail}`),
  ].join("\n");
}
