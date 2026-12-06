# The faces a printed book embeds

PDF/X requires every font to be embedded, and the base-14 Helvetica this
writer used to reference is exactly what it forbids. Gelato's own product
template embeds a subsetted face and declares PDF/X-4, so referencing was the
one thing our file did that their reference file does not.

**Liberation Sans 2.1.5**, under the SIL Open Font License 1.1 (`LICENSE`),
which permits embedding and redistribution.

It is here rather than any other face because it is **metric-compatible with
Arial, and therefore with Helvetica** for the Latin set: the same advance
widths, so nothing in an already-laid-out book moves.

That compatibility is belt; the braces are that `lib/postcard/pdf.ts` writes a
`/Widths` array taken from `lib/photobook/text.ts` — the very table `measure()`
uses to decide where a line breaks. For a simple font a PDF consumer positions
text from `/Widths`, not from the font program, so the page cannot shift even
if a future face disagrees with the table.

Subset, since B1837. `subsetFont()` in `lib/postcard/truetype.ts` keeps only
the glyphs the document's encoding can reach — about 60 KB of each 410 KB face
— without renumbering glyph ids, so the `cmap` and the `/Widths` array above
cannot fall out of step with the outlines. Replacing one of these files needs
nothing extra: the subset is computed from whatever face is read.

That encoding is WinAnsi plus four borrowed slots. WinAnsi defines no
character at 0x81, 0x8D, 0x8F or 0x90, and Hungarian needs `ő ű Ő Ű`, which it
has no home for at all — so a Hungarian book printed `arvizturo` until B1920.
The four letters go in the empty slots, `lib/postcard/pdf.ts` names them back
with a `/Differences` array on `/BaseEncoding /WinAnsiEncoding`, and
`BORROWED_SLOTS` in `lib/photobook/text.ts` is the single list both the
encoder and the subset read. A face swapped in here must carry those four
glyphs; all three Liberation faces do, at the advance of the base letter.
