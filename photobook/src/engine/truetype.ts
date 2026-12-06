/**
 * Just enough TrueType to describe a face to a PDF.
 *
 * A `/FontDescriptor` has to carry the face's ascent, descent, cap height,
 * bounding box, italic angle and a stem width. Those could be typed in as
 * constants for the three faces this repository ships, and would then be
 * silently wrong the day somebody swaps a face — the sort of number that is
 * invisible on screen and obvious once a courier hands you twenty copies.
 * So they are read out of the font file.
 *
 * `readFontMetrics` reads four tables and stops: `head` for the units per em
 * and the bounding box, `hhea` for ascent and descent, `post` for the italic
 * angle, and `OS/2` for the cap height when the face is new enough to carry
 * one. Text is positioned by the `/Widths` array from `paid/photobook/lib/photobook/text.ts`,
 * not by anything read here.
 *
 * `subsetFont` below is the second and last thing this module does: it throws
 * away the glyphs a `/WinAnsiEncoding` document can never ask for, which is
 * about 85 % of each face (B1837). It reads `cmap`, `loca` and `glyf` to do
 * that, and rewrites none of them except `loca`.
 *
 * That is the whole remit. This is not a font parser and must not grow into
 * one — no outline interpretation, no shaping, no hinting, no renumbering of
 * glyph ids. The moment a caller needs an encoding this file cannot express,
 * the answer is a font library, not another table reader here.
 */

export type FontMetrics = {
  unitsPerEm: number;
  /** All of these are already scaled to the 1/1000 em the PDF wants. */
  ascent: number;
  descent: number;
  capHeight: number;
  italicAngle: number;
  bbox: [number, number, number, number];
};

function u16(b: Uint8Array, at: number): number {
  return (b[at] << 8) | b[at + 1];
}
function i16(b: Uint8Array, at: number): number {
  const v = u16(b, at);
  return v >= 0x8000 ? v - 0x10000 : v;
}
function u32(b: Uint8Array, at: number): number {
  return ((b[at] << 24) | (b[at + 1] << 16) | (b[at + 2] << 8) | b[at + 3]) >>> 0;
}

function tables(font: Uint8Array): Map<string, number> {
  const count = u16(font, 4);
  const found = new Map<string, number>();
  for (let i = 0; i < count; i++) {
    const at = 12 + i * 16;
    const tag = String.fromCharCode(font[at], font[at + 1], font[at + 2], font[at + 3]);
    found.set(tag, u32(font, at + 8));
  }
  return found;
}

function tableLengths(font: Uint8Array): Map<string, number> {
  const count = u16(font, 4);
  const found = new Map<string, number>();
  for (let i = 0; i < count; i++) {
    const at = 12 + i * 16;
    const tag = String.fromCharCode(font[at], font[at + 1], font[at + 2], font[at + 3]);
    found.set(tag, u32(font, at + 12));
  }
  return found;
}

export function readFontMetrics(font: Uint8Array): FontMetrics {
  const at = tables(font);
  const head = at.get("head");
  const hhea = at.get("hhea");
  if (head === undefined || hhea === undefined) {
    throw new Error("truetype: the font has no head or hhea table");
  }
  const unitsPerEm = u16(font, head + 18) || 1000;
  const scale = (v: number) => Math.round((v * 1000) / unitsPerEm);

  const bbox: [number, number, number, number] = [
    scale(i16(font, head + 36)),
    scale(i16(font, head + 38)),
    scale(i16(font, head + 40)),
    scale(i16(font, head + 42)),
  ];

  const ascent = scale(i16(font, hhea + 4));
  const descent = scale(i16(font, hhea + 6));

  // `post`'s italic angle is a 16.16 fixed-point number.
  const post = at.get("post");
  const italicAngle = post === undefined ? 0 : Math.round(((u32(font, post + 4) | 0) / 65536) * 100) / 100;

  // OS/2 version 2 and later carry sCapHeight; older faces do not, and the
  // ascent is the honest stand-in rather than a guess at a ratio.
  const os2 = at.get("OS/2");
  let capHeight = ascent;
  if (os2 !== undefined && u16(font, os2) >= 2) capHeight = scale(i16(font, os2 + 88));

  return { unitsPerEm, ascent, descent, capHeight, italicAngle, bbox };
}

/**
 * The tables a `/FontFile2` needs, and nothing else.
 *
 * `glyf`/`loca`/`hmtx`/`maxp`/`head`/`hhea` are the face; `cvt `/`fpgm`/`prep`
 * are its hinting; `cmap` is how a non-symbolic TrueType is looked up; `OS/2`
 * and `post` are read back by `readFontMetrics` above. Everything else in
 * Liberation Sans — `GPOS`, `GSUB`, `GDEF`, `kern`, `name`, `FFTM`, `gasp` —
 * is layout and bookkeeping a PDF consumer never reads. `GPOS` alone is 75 kB.
 */
const KEPT_TABLES = ["OS/2", "cmap", "cvt ", "fpgm", "glyf", "head", "hhea", "hmtx", "loca", "maxp", "post", "prep"];

/** Every glyph id the (3,1) format-4 cmap gives for these code points. */
function glyphsFor(font: Uint8Array, cmap: number, codePoints: readonly number[]): Set<number> {
  let sub = 0;
  const count = u16(font, cmap + 2);
  for (let i = 0; i < count; i++) {
    const at = cmap + 4 + i * 8;
    if (u16(font, at) === 3 && u16(font, at + 2) === 1) sub = cmap + u32(font, at + 4);
  }
  if (!sub || u16(font, sub) !== 4) {
    throw new Error("truetype: the font has no Windows Unicode format-4 cmap");
  }
  const segments = u16(font, sub + 6) / 2;
  const ends = sub + 14;
  const starts = ends + segments * 2 + 2;
  const deltas = starts + segments * 2;
  const ranges = deltas + segments * 2;

  const kept = new Set<number>([0]);
  for (const point of codePoints) {
    if (point > 0xffff) continue;
    for (let s = 0; s < segments; s++) {
      if (point > u16(font, ends + s * 2) || point < u16(font, starts + s * 2)) continue;
      const rangeOffset = u16(font, ranges + s * 2);
      let gid: number;
      if (rangeOffset === 0) {
        gid = (point + i16(font, deltas + s * 2)) & 0xffff;
      } else {
        const at = ranges + s * 2 + rangeOffset + (point - u16(font, starts + s * 2)) * 2;
        gid = u16(font, at);
        if (gid !== 0) gid = (gid + i16(font, deltas + s * 2)) & 0xffff;
      }
      if (gid !== 0) kept.add(gid);
      break;
    }
  }
  return kept;
}

/**
 * A composite glyph is drawn out of other glyphs, and dropping one of those
 * leaves an "ä" with no dots — silently, on paper. So every component is
 * pulled in, and components of components with it.
 */
function withComponents(font: Uint8Array, glyf: number, loca: number[], kept: Set<number>): void {
  const queue = [...kept];
  while (queue.length) {
    const gid = queue.pop() as number;
    const at = glyf + loca[gid];
    if (loca[gid + 1] - loca[gid] < 10 || i16(font, at) >= 0) continue;
    let p = at + 10;
    for (;;) {
      const flags = u16(font, p);
      const component = u16(font, p + 2);
      if (!kept.has(component)) {
        kept.add(component);
        queue.push(component);
      }
      p += 4 + (flags & 1 ? 4 : 2);
      if (flags & 8) p += 2;
      else if (flags & 0x40) p += 4;
      else if (flags & 0x80) p += 8;
      if (!(flags & 0x20)) break;
    }
  }
}

function checksum(table: Uint8Array): number {
  let sum = 0;
  for (let i = 0; i < table.length; i += 4) {
    const word = ((table[i] ?? 0) << 24) | ((table[i + 1] ?? 0) << 16) | ((table[i + 2] ?? 0) << 8) | (table[i + 3] ?? 0);
    sum = (sum + word) >>> 0;
  }
  return sum;
}

/**
 * The same face with every glyph the document cannot reach thrown away.
 *
 * **Glyph ids are not renumbered.** That is the whole trick, and the reason
 * this is forty lines rather than a dependency: the `cmap` stays byte for byte
 * what it was, `hmtx` and the `/Widths` array stay pointing at the same
 * glyphs, and a subset whose widths disagree with its outlines — the failure
 * that misprints rather than throws — is not expressible here. Only `glyf`
 * loses anything: the outlines of glyphs nobody kept become zero-length
 * entries, which is a legal empty glyph, and `loca` is rewritten to match.
 *
 * `codePoints` is everything the encoding can address, not everything one
 * document happened to use — for WinAnsi and its borrowed slots that is 224
 * codes, the
 * subset is therefore the same for every book and postcard, and it is computed
 * once per process rather than per file.
 */
export function subsetFont(font: Uint8Array, codePoints: readonly number[]): Uint8Array {
  const at = tables(font);
  const lengths = tableLengths(font);
  const head = at.get("head");
  const maxp = at.get("maxp");
  const glyf = at.get("glyf");
  const locaAt = at.get("loca");
  const cmap = at.get("cmap");
  if (head === undefined || maxp === undefined || glyf === undefined || locaAt === undefined || cmap === undefined) {
    throw new Error("truetype: the font is missing a table a subset needs");
  }

  const numGlyphs = u16(font, maxp + 4);
  const long = i16(font, head + 50) === 1;
  const loca: number[] = [];
  for (let i = 0; i <= numGlyphs; i++) {
    loca.push(long ? u32(font, locaAt + i * 4) : u16(font, locaAt + i * 2) * 2);
  }

  const kept = glyphsFor(font, cmap, codePoints);
  withComponents(font, glyf, loca, kept);

  // Long `loca` throughout, so nothing depends on offsets staying even.
  const outLoca = new Uint8Array((numGlyphs + 1) * 4);
  const view = new DataView(outLoca.buffer);
  const outlines: Uint8Array[] = [];
  let offset = 0;
  for (let gid = 0; gid < numGlyphs; gid++) {
    view.setUint32(gid * 4, offset);
    if (!kept.has(gid)) continue;
    const size = loca[gid + 1] - loca[gid];
    if (size <= 0) continue;
    const padded = new Uint8Array(size + ((4 - (size % 4)) % 4));
    padded.set(font.subarray(glyf + loca[gid], glyf + loca[gid] + size));
    outlines.push(padded);
    offset += padded.length;
  }
  view.setUint32(numGlyphs * 4, offset);
  const outGlyf = new Uint8Array(offset);
  let write = 0;
  for (const outline of outlines) {
    outGlyf.set(outline, write);
    write += outline.length;
  }

  const outHead = font.slice(head, head + (lengths.get("head") as number));
  new DataView(outHead.buffer).setUint32(8, 0); // checkSumAdjustment, set at the end
  new DataView(outHead.buffer).setInt16(50, 1); // indexToLocFormat: long

  const built = new Map<string, Uint8Array>([
    ["head", outHead],
    ["loca", outLoca],
    ["glyf", outGlyf],
    // A version 3.0 `post` says "no glyph names" and is a 32-byte header. It
    // keeps the italic angle `readFontMetrics` reads and drops 27 kB of names
    // no PDF consumer asks a non-symbolic font for.
    ["post", (() => {
      const post = font.slice(at.get("post") ?? 0, (at.get("post") ?? 0) + 32);
      new DataView(post.buffer).setUint32(0, 0x00030000);
      return post;
    })()],
  ]);

  const out = KEPT_TABLES.filter((tag) => at.has(tag)).map((tag) => ({
    tag,
    data: built.get(tag) ?? font.slice(at.get(tag) as number, (at.get(tag) as number) + (lengths.get(tag) as number)),
  }));

  const count = out.length;
  const entry = 2 ** Math.floor(Math.log2(count));
  let position = 12 + count * 16;
  const directory = new Uint8Array(position);
  const dv = new DataView(directory.buffer);
  dv.setUint32(0, 0x00010000);
  dv.setUint16(4, count);
  dv.setUint16(6, entry * 16);
  dv.setUint16(8, Math.log2(entry));
  dv.setUint16(10, count * 16 - entry * 16);
  out.forEach((table, i) => {
    const head16 = 12 + i * 16;
    for (let c = 0; c < 4; c++) directory[head16 + c] = table.tag.charCodeAt(c);
    dv.setUint32(head16 + 4, checksum(table.data));
    dv.setUint32(head16 + 8, position);
    dv.setUint32(head16 + 12, table.data.length);
    position += table.data.length + ((4 - (table.data.length % 4)) % 4);
  });

  const file = new Uint8Array(position);
  file.set(directory, 0);
  let atByte = directory.length;
  for (const table of out) {
    file.set(table.data, atByte);
    atByte += table.data.length + ((4 - (table.data.length % 4)) % 4);
  }

  const headAt = out.findIndex((t) => t.tag === "head");
  const headOffset = new DataView(file.buffer).getUint32(12 + headAt * 16 + 8);
  new DataView(file.buffer).setUint32(headOffset + 8, (0xb1b0afba - checksum(file)) >>> 0);
  return file;
}
