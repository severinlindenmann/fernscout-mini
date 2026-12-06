import { describe, expect, test } from "vitest";
import { advanceWidths, BORROWED_SLOTS, measure, toWinAnsi, wrap } from "../src/engine/text.ts";

/**
 * B1408. `wrap()` used to run the whole paragraph through `toWinAnsi` before
 * splitting it into lines, so what it returned was already WinAnsi-encoded —
 * a literal C1 control byte for marks like the en dash. `plan.ts` stores
 * exactly what `wrap()` returns, and `preview.ts` HTML-escapes it with no
 * decode, so a browser rendered that byte as nothing: a blank gap where a
 * dash belonged, and the words either side of it wrapped as if it were
 * missing.
 */
describe("wrap", () => {
  const PUNCTUATION = "– — … ‘ ’ “ ” •";

  test("typographic punctuation survives the round trip as real characters", () => {
    const lines = wrap(PUNCTUATION, 10, 1000);
    const text = lines.join(" ");
    for (const ch of ["–", "—", "…", "‘", "’", "“", "”", "•"]) {
      expect(text).toContain(ch);
    }
    // Never the WinAnsi-encoded byte a pre-split would have left behind.
    expect(text).not.toMatch(/[-]/);
  });

  test("a real en dash keeps the sentence spacing it had, unwrapped at this width", () => {
    const sentence =
      "Windig, und am Abend kalt und windig – gegessen wurde trotzdem glücklich.";
    const lines = wrap(sentence, 10, 5000);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toBe(sentence);
  });

});

/**
 * The eight WinAnsi marks that had no `EXTRA` width and fell through to the
 * `"n"` fallback — B1408. A real width means the layout `wrap()` computes and
 * the `/Widths` array the PDF declares agree, which is what `advanceWidths`
 * exists to guarantee.
 */
describe("advanceWidths", () => {
  // The advance Helvetica gives the base letter each mark is built on — an
  // accent adds no width in this face, which is the rule `base()` already
  // relies on for the accented Latin-1 letters (see its own doc comment).
  const EXPECTED: Record<string, { code: number; regular: number; bold: number }> = {
    florin: { code: 0x83, regular: 556, bold: 556 },
    circumflex: { code: 0x88, regular: 333, bold: 333 },
    Scaron: { code: 0x8a, regular: 667, bold: 667 }, // width of "S"
    Zcaron: { code: 0x8e, regular: 611, bold: 611 }, // width of "Z"
    tilde: { code: 0x98, regular: 333, bold: 333 },
    scaron: { code: 0x9a, regular: 500, bold: 556 }, // width of "s"
    zcaron: { code: 0x9e, regular: 500, bold: 500 }, // width of "z"
    Ydieresis: { code: 0x9f, regular: 667, bold: 667 }, // width of "Y"
    // The four slots B1920 lent to Hungarian's double acutes. Read out of all
    // three faces' own `hmtx`, each advances exactly as the base letter, so a
    // line that gains an "ő" breaks where a line with an "o" broke.
    ohungarumlaut: { code: 0x81, regular: 556, bold: 611 }, // width of "o"
    Ohungarumlaut: { code: 0x8d, regular: 778, bold: 778 }, // width of "O"
    uhungarumlaut: { code: 0x8f, regular: 556, bold: 611 }, // width of "u"
    Uhungarumlaut: { code: 0x90, regular: 722, bold: 722 }, // width of "U"
  };

  test.each(Object.entries(EXPECTED))("%s (0x%s) has its real advance width, not a fallback", (_name, spec) => {
    const regular = advanceWidths("regular");
    const bold = advanceWidths("bold");
    // advanceWidths starts at code 32 (space).
    const index = spec.code - 32;
    expect(regular[index]).toBe(spec.regular);
    expect(bold[index]).toBe(spec.bold);
  });
});

/**
 * B1920. WinAnsi has no slot for `ő` or `ű`, so `toWinAnsi()` used to fold
 * them onto `o` and `u` and a Hungarian book misspelled the language it was
 * written in. They now ride in the codes WinAnsi leaves standing for nothing,
 * which the PDF names back with a `/Differences` array.
 */
describe("Hungarian double acutes", () => {
  test("survive the encoding instead of folding onto the base letter", () => {
    const encoded = toWinAnsi("árvíztűrő");
    expect(encoded).not.toContain("u");
    expect(encoded).not.toContain("o");
    expect(encoded).toContain(String.fromCharCode(0x8f)); // ű
    expect(encoded).toContain(String.fromCharCode(0x81)); // ő
    expect(toWinAnsi("ŐŰ")).toBe(String.fromCharCode(0x8d, 0x90));
  });

  test("each borrowed code is a slot WinAnsi itself defines nothing at", () => {
    // Lending a slot that already carried a mark would silently replace it.
    for (const [, code] of BORROWED_SLOTS) {
      expect([0x81, 0x8d, 0x8f, 0x90, 0x9d], `0x${code.toString(16)} is a defined WinAnsi code`).toContain(code);
    }
  });

  test("measure the same as the letters they are built from", () => {
    for (const weight of ["regular", "bold"] as const) {
      expect(measure("árvíztűrő", 12, weight)).toBe(measure("árvízturo", 12, weight));
      expect(measure("ŐŰ", 12, weight)).toBe(measure("OU", 12, weight));
    }
  });
});

/**
 * B1979. Every leg line in the book is "Flew · Basel → Budapest", and the
 * arrow used to fall through `toWinAnsi`'s last rule and become a space, so
 * the printed page read "Basel  Budapest" on every day of every book.
 */
describe("the arrow in a leg line", () => {
  test("survives the encoding as its borrowed slot", () => {
    expect(toWinAnsi("Basel \u2192 Budapest")).toBe(`Basel ${String.fromCharCode(0x9d)} Budapest`);
  });

  test("measures as the mark it is, not as a space", () => {
    expect(measure("\u2192", 12)).toBeGreaterThan(measure(" ", 12));
  });
});
