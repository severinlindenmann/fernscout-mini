/**
 * The subset must keep every glyph the encoding can reach, and must keep glyph
 * ids where they were — because `/Widths` and the `cmap` are addressed by
 * character code and glyph id respectively, and a subset that renumbers one
 * without the other misprints instead of failing.
 */
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

import { BORROWED_SLOTS, WIN_ANSI_CODE_POINTS } from "../src/engine/text.ts";
import { readFontMetrics, subsetFont } from "../src/engine/truetype.ts";

const FACES = ["LiberationSans-Regular.ttf", "LiberationSans-Bold.ttf", "LiberationSans-Italic.ttf"];

function tableOf(font: Uint8Array, tag: string): { at: number; length: number } {
  const count = (font[4] << 8) | font[5];
  for (let i = 0; i < count; i++) {
    const at = 12 + i * 16;
    const found = String.fromCharCode(font[at], font[at + 1], font[at + 2], font[at + 3]);
    if (found !== tag) continue;
    const u32 = (o: number) => ((font[o] << 24) | (font[o + 1] << 16) | (font[o + 2] << 8) | font[o + 3]) >>> 0;
    return { at: u32(at + 8), length: u32(at + 12) };
  }
  throw new Error(`no ${tag} table`);
}

/** Every glyph's bytes, by glyph id, read straight out of `glyf` and `loca`. */
function outlines(font: Uint8Array): (string | null)[] {
  const head = tableOf(font, "head").at;
  const maxp = tableOf(font, "maxp").at;
  const glyf = tableOf(font, "glyf").at;
  const loca = tableOf(font, "loca").at;
  const numGlyphs = (font[maxp + 4] << 8) | font[maxp + 5];
  const long = ((font[head + 50] << 8) | font[head + 51]) === 1;
  const offset = (i: number) =>
    long
      ? (((font[loca + i * 4] << 24) | (font[loca + i * 4 + 1] << 16) | (font[loca + i * 4 + 2] << 8) | font[loca + i * 4 + 3]) >>> 0)
      : (((font[loca + i * 2] << 8) | font[loca + i * 2 + 1]) * 2);
  const out: (string | null)[] = [];
  for (let gid = 0; gid < numGlyphs; gid++) {
    const size = offset(gid + 1) - offset(gid);
    out.push(size <= 0 ? null : Buffer.from(font.subarray(glyf + offset(gid), glyf + offset(gid) + size)).toString("hex"));
  }
  return out;
}

/** Character code (WinAnsi) → glyph id, through the (3,1) format-4 cmap. */
function codeToGlyph(font: Uint8Array): Map<number, number> {
  const cmap = tableOf(font, "cmap").at;
  const u16 = (o: number) => (font[o] << 8) | font[o + 1];
  const i16 = (o: number) => (u16(o) >= 0x8000 ? u16(o) - 0x10000 : u16(o));
  let sub = 0;
  for (let i = 0; i < u16(cmap + 2); i++) {
    const at = cmap + 4 + i * 8;
    if (u16(at) === 3 && u16(at + 2) === 1) {
      sub = cmap + (((font[at + 4] << 24) | (font[at + 5] << 16) | (font[at + 6] << 8) | font[at + 7]) >>> 0);
    }
  }
  const segments = u16(sub + 6) / 2;
  const ends = sub + 14;
  const starts = ends + segments * 2 + 2;
  const deltas = starts + segments * 2;
  const ranges = deltas + segments * 2;
  const found = new Map<number, number>();
  WIN_ANSI_CODE_POINTS.forEach((point, index) => {
    for (let s = 0; s < segments; s++) {
      if (point > u16(ends + s * 2) || point < u16(starts + s * 2)) continue;
      const rangeOffset = u16(ranges + s * 2);
      let gid =
        rangeOffset === 0
          ? (point + i16(deltas + s * 2)) & 0xffff
          : u16(ranges + s * 2 + rangeOffset + (point - u16(starts + s * 2)) * 2);
      if (rangeOffset !== 0 && gid !== 0) gid = (gid + i16(deltas + s * 2)) & 0xffff;
      if (gid !== 0) found.set(index + 32, gid);
      return;
    }
  });
  return found;
}

describe("print face subsetting", () => {
  for (const file of FACES) {
    const original = new Uint8Array(fs.readFileSync(path.join(process.cwd(), "src", "engine", "print-fonts", file)));
    const subset = subsetFont(original, WIN_ANSI_CODE_POINTS);

    it(`${file}: every WinAnsi code still reaches the same glyph, byte for byte`, () => {
      const before = codeToGlyph(original);
      const after = codeToGlyph(subset);
      expect([...after.entries()]).toEqual([...before.entries()]);

      const beforeGlyphs = outlines(original);
      const afterGlyphs = outlines(subset);
      expect(afterGlyphs.length).toBe(beforeGlyphs.length);
      // Every reachable glyph — and, via the composite walk, the accents an
      // "ä" is built from — survives unchanged.
      for (const gid of before.values()) expect(afterGlyphs[gid]).toBe(beforeGlyphs[gid]);
      // A German sharp s and a Hungarian o-acute are composites or specials
      // people notice immediately; name them so a regression reads plainly.
      // ő Ő ű Ű ride in the WinAnsi slots that stand for nothing (B1920);
      // the subset has to keep them like any other reachable glyph, or a
      // Hungarian book prints an empty box where the language wants a letter.
      for (const ch of "äöüßÀÉÍÓÚýñ–—…‘’“”€őŐűŰ") {
        const code = ch.codePointAt(0) as number;
        const index = WIN_ANSI_CODE_POINTS.indexOf(code);
        expect(index, `${ch} is not in WinAnsi`).toBeGreaterThanOrEqual(0);
        expect(afterGlyphs[before.get(index + 32) as number], `${ch} lost its outline`).toBe(
          beforeGlyphs[before.get(index + 32) as number],
        );
      }
    });

    it(`${file}: each borrowed slot reaches its own real glyph`, () => {
      // A `/Differences` name that resolved to nothing, or two names that
      // resolved to the same glyph, misprints rather than fails — so check
      // the slots land where the font dictionary says they do.
      const codes = codeToGlyph(subset);
      const gids = BORROWED_SLOTS.map(([, code]) => codes.get(code));
      for (const [ch, code, name] of BORROWED_SLOTS) {
        expect(codes.get(code), `${ch} (/${name}) reaches no glyph at ${code}`).toBeGreaterThan(0);
      }
      expect(new Set(gids).size, "two borrowed slots share a glyph").toBe(BORROWED_SLOTS.length);
    });

    it(`${file}: the descriptor metrics are unchanged and the file is much smaller`, () => {
      expect(readFontMetrics(subset)).toEqual(readFontMetrics(original));
      expect(subset.length).toBeLessThan(original.length / 4);
    });
  }
});
