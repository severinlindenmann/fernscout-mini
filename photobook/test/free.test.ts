// Free layout: the helper places every element itself; the format (page count, leaves, cover sheet) stays Gelato's.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, test } from "vitest";
import { assembleSource } from "../src/assemble";
import { checkDesign, designedOptions, saveDesign, useDesign } from "../src/design";
import { buildPhotobook, specFor } from "../src/engine/build";
import { checkLayout, coverCrop, drawFreeElements, layoutText, lintLayout, pageSurface, type FreeLayout } from "../src/engine/free";
import type { Page } from "../src/engine/pdf";
import { planBook } from "../src/engine/plan";
import { renderPreview } from "../src/engine/preview";
import { readFolder } from "../src/folder/read";

const EXAMPLE = path.join(process.cwd(), "example", "trip");

async function copy() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "photobook-free-"));
  fs.cpSync(EXAMPLE, dir, { recursive: true });
  fs.rmSync(path.join(dir, ".photobook"), { recursive: true, force: true });
  return readFolder(dir);
}

const LAYOUT: FreeLayout = {
  pages: [
    { background: "#1b2129", elements: [{ type: "text", text: "Example trip", x: 20, y: 120, w: 160, size: 40, font: "bold", color: "#f6efe4", align: "center" }] },
    { elements: [{ type: "photo", file: "photos/IMG_0001.jpg", x: -3, y: -3, w: 206, h: 206 }] },
    { elements: [{ type: "map", x: 10, y: 10, w: 180, h: 180, background: "#f6efe4", labels: true }, { type: "line", x1: 10, y1: 195, x2: 190, y2: 195 }] },
  ],
  cover: {
    background: "#f6efe4",
    front: [{ type: "photo", file: "photos/IMG_0002.jpg", x: 0, y: 40, w: 203, h: 163 }, { type: "text", text: "Example", x: 15, y: 12, w: 170, size: 24, font: "bold" }],
    back: [{ type: "rect", x: -3, y: 150, w: 203, h: 56, color: "#9e6b1f" }],
    spine: { text: "Example trip", background: "#1b2129", color: "#f6efe4", elements: [{ type: "rect", x: 1, y: 10, w: 3, h: 3, stroke: "#f6efe4" }] },
  },
};

describe("free layout", () => {
  test("a layout becomes the book: own pages padded to Gelato's rule, cover sheet for that count", async () => {
    const folder = await copy();
    expect(saveDesign(folder, { name: "free", idea: "test", options: {}, layout: LAYOUT })).toEqual([]);
    useDesign(folder, "free");
    const options = designedOptions(folder);
    expect(options.free?.pages).toHaveLength(3);

    const book = planBook(assembleSource(folder), specFor(options), options);
    const volume = book.volumes[0];
    expect(volume.pages).toHaveLength(28);
    expect(volume.pages.slice(0, 3).map((p) => p.kind)).toEqual(["free", "free", "free"]);
    expect(volume.pages.slice(3).every((p) => p.kind === "blank")).toBe(true);
    expect(volume.cover.free?.spine?.text).toBe("Example trip");
    expect(book.photoCount).toBe(2);

    const out = fs.mkdtempSync(path.join(os.tmpdir(), "photobook-free-out-"));
    const built = await buildPhotobook({ source: assembleSource(folder), options, outDir: out, resolveFile: (f) => path.join(folder.dir, f) });
    expect(built.pages).toBe(28);
    expect(built.missing).toEqual([]);
    const interior = fs.readFileSync(path.join(out, "book-interior.pdf"), "latin1");
    expect(interior.match(/\/Type\s*\/Page\b/g)).toHaveLength(30); // 28 pages + Gelato's 2 end leaves
    expect(fs.readFileSync(path.join(out, "book-cover.pdf"), "latin1").match(/\/Type\s*\/Page\b/g)).toHaveLength(1);

    const html = renderPreview(book, out, (f) => path.join(folder.dir, f));
    expect(html).toContain('data-kind="free"');
    expect(html).toContain("Example trip");
  });

  test("every problem names its page and element", async () => {
    const folder = await copy();
    const spec = specFor(designedOptions(folder));
    const photos = new Set(folder.photos.map((p) => p.file));
    const bad = {
      pages: [
        {
          elements: [
            { type: "photo", file: "photos/nope.jpg", x: 0, y: 0, w: 10, h: 10 },
            { type: "text", text: "tiny", x: 0, y: 0, w: 10, size: 3 },
            { type: "rect", x: 0, y: 0, w: 10, h: 10, color: "red" },
            { type: "circle" },
            { type: "photo", file: "photos/IMG_0001.jpg", x: 500, y: 0, w: 10, h: 10 },
          ],
        },
      ],
      cover: { front: [], back: [] },
    };
    expect(checkLayout(bad, spec, photos)).toEqual([
      'page 1, element 1: photo "photos/nope.jpg" is not in this book\'s folder',
      "page 1, element 2: size is points, 5 to 300 (under 6 pt is hard to read in print)",
      'page 1, element 3: color is a colour like "#1b2129"',
      "page 1, element 4: type is photo, text, rect, line or map",
      "page 1, element 5: lies off the page",
    ]);
    expect(checkDesign(folder, { name: "bad", options: {}, layout: bad })).toHaveLength(5);
  });

  test("a cover crop fills the box and keeps the focal point in view", () => {
    const box = { x: 0, y: 0, w: 100, h: 100 };
    const centred = coverCrop(400, 200, box);
    expect(centred).toEqual({ x: -50, y: 0, w: 200, h: 100 });
    // Focal point at the far left: the crop moves as far as it can, never leaving a gap.
    expect(coverCrop(400, 200, box, { x: 0, y: 0.5 }).x).toBe(0);
    expect(coverCrop(400, 200, box, { x: 1, y: 0.5 }).x).toBe(-100);
  });

  test("caps keep their word gaps and get real letter spacing; a rect can be an outline", async () => {
    const folder = await copy();
    const spec = specFor(designedOptions(folder));
    const page: Page = { width: 600, height: 800, operations: [], images: [] };
    drawFreeElements(pageSurface(page, spec, new Map(), []), [
      { type: "text", text: "Sevi & Viki", x: 10, y: 10, w: 150, size: 10, caps: true },
      { type: "rect", x: 10, y: 30, w: 20, h: 20, stroke: "#9e3b1f", strokeWidth: 1 },
    ]);
    expect(page.operations[0]).toContain("1.500 Tc");
    // Text state outlives ET: the spacing must end with its own text (the owner's leader-line screenshot, PER-112).
    expect(page.operations[0]).toMatch(/^q BT .* ET Q$/);
    expect(page.operations[0]).toContain("(SEVI & VIKI) Tj");
    expect(page.operations[1]).toMatch(/ re S Q$/);
    expect(page.operations).toHaveLength(2); // no fill for an outline-only rect
  });

  test("a leader starts where the text really ends; lint finds what the eye would", async () => {
    const folder = await copy();
    const spec = specFor(designedOptions(folder));
    const dish = { type: "text" as const, text: "Burger mit Süsskartoffelpommes", x: 14, y: 160, w: 120, size: 11, font: "italic" as const, leader: { to: 165 } };
    const laid = layoutText(dish);
    expect(laid.lines).toHaveLength(1);
    expect(laid.leader!.x1).toBeCloseTo(14 + laid.lines[0].w + 1.5, 5);
    expect(laid.leader!.x2).toBe(165);

    const issues = lintLayout(
      {
        pages: [
          {
            elements: [
              { type: "text", text: "Burger mit Süsskartoffelpommes", x: 14, y: 160, w: 120, size: 11 },
              { type: "line", x1: 40, y1: 162, x2: 160, y2: 162 },
              { type: "text", text: "13", x: 20, y: 20, w: 100, size: 200, font: "bold" },
              { type: "text", text: "Erster Tag", x: 20, y: 100, w: 150, size: 24 },
              { type: "text", text: "Am Rand", x: 2, y: 270, w: 50, size: 10 },
              { type: "text", text: "unter dem Foto", x: 30, y: 200, w: 60, size: 10 },
              { type: "photo", file: "photos/IMG_0001.jpg", x: 20, y: 190, w: 100, h: 40 },
            ],
          },
          { elements: [{ type: "photo", file: "photos/IMG_0001.jpg", x: 0, y: 0, w: 50, h: 50 }] },
        ],
        cover: { front: [], back: [] },
      },
      spec,
      new Map([["photos/IMG_0001.jpg", { width: 400, height: 300 }]]),
    );
    const text = issues.map((i) => `${i.severity} ${i.where}: ${i.problem}`).join("\n");
    expect(text).toContain('high page 1, element 1 (text "Burger mit Süsskartoffel..."): a line (element 2 (line)) runs through the text');
    expect(text).toContain("element 5 (text \"Am Rand\"): runs off the page");
    expect(text).toContain("element 6 (text \"unter dem Foto\"): hidden: element 7");
    expect(text).toMatch(/photo IMG_0001.jpg: prints at \d+ dpi/);
    expect(text).toContain("the same photo IMG_0001.jpg is printed 2 times");
    expect(text).toContain("26 blank page(s) will be added");
    // A big numeral has no descender: it does not collide with the heading under it.
    expect(text).not.toContain('text "13"');
    expect(issues[0].severity).toBe("high");
  });

  test("a photo can be cut round; the spine carries its own elements", async () => {
    const folder = await copy();
    const spec = specFor(designedOptions(folder));
    const page: Page = { width: 600, height: 800, operations: [], images: [] };
    const image = { width: 400, height: 300 } as never;
    drawFreeElements(pageSurface(page, spec, new Map([["photos/IMG_0001.jpg", image]]), []), [
      { type: "photo", file: "photos/IMG_0001.jpg", x: 10, y: 10, w: 60, h: 60, shape: "circle" },
    ]);
    expect(page.operations[0]).toMatch(/ c h W n$/);
    expect(page.operations.at(-1)).toBe("Q");
    expect(checkLayout({ pages: [{ elements: [] }], cover: { front: [], back: [], spine: { elements: [{ type: "rect", x: 0, y: 0, w: 2, h: 2 }] } } }, spec, new Set())).toEqual([
      "cover spine, element 1: a rect needs a color (fill) or a stroke",
    ]);
  });
});

