// Designs are free (any engine option), the print format is not: checked against the option rules and Gelato's products.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, test } from "vitest";
import { activeDesign, checkDesign, designedOptions, listDesigns, saveDesign, useDesign } from "../src/design";
import { readFolder } from "../src/folder/read";
import { writeEdits, emptyEdits } from "../src/editor/edits";

const EXAMPLE = path.join(process.cwd(), "example", "trip");

async function copy() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "photobook-design-"));
  fs.cpSync(EXAMPLE, dir, { recursive: true });
  fs.rmSync(path.join(dir, ".photobook"), { recursive: true, force: true });
  return readFolder(dir);
}

describe("design files", () => {
  test("any engine option goes in; the design prints until the owner picks a size", async () => {
    const folder = await copy();
    const design = {
      name: "lake-map",
      idea: "Big map first, quiet chapters.",
      options: { titleStyle: "map", chapterStyle: "typeonly", backStyle: "mosaic", mapStyle: "numbered", mapTerrain: true, includeCosts: false, photoBudget: "highlights", size: "portrait", coverType: "hard" },
    };
    expect(saveDesign(folder, design)).toEqual([]);
    expect(listDesigns(folder.dir).map((d) => d.name)).toEqual(["lake-map"]);
    expect(designedOptions(folder).titleStyle).toBeUndefined(); // kept, not chosen yet

    useDesign(folder, "lake-map");
    expect(activeDesign(folder.dir)?.name).toBe("lake-map");
    const options = designedOptions(folder);
    expect(options).toMatchObject({ titleStyle: "map", chapterStyle: "typeonly", mapTerrain: true, includeCosts: false, size: "portrait", coverType: "hard" });

    // The owner's size and cover from the editor win over the design.
    writeEdits(folder.dir, { ...emptyEdits(), size: "square", cover: "soft" });
    expect(designedOptions(folder)).toMatchObject({ size: "square", coverType: "soft", titleStyle: "map" });
  });

  test("a bad field is named and nothing is kept", async () => {
    const folder = await copy();
    expect(checkDesign(folder, { name: "x", options: { titleStyle: "poster" } })).toEqual(['titleStyle: "poster" is not allowed']);
    expect(checkDesign(folder, { name: "x", options: { colour: "red" } })).toEqual(["colour: not a book option"]);
    expect(checkDesign(folder, { name: "Bad Name", options: {} })[0]).toMatch(/^name:/);
    expect(saveDesign(folder, { name: "x", options: { size: "a3" } })).toEqual(['size: "a3" is not allowed']);
    expect(listDesigns(folder.dir)).toEqual([]);
  });

  test("a size and cover Gelato does not make is refused", async () => {
    const folder = await copy();
    expect(checkDesign(folder, { name: "big-soft", options: { size: "large-square", coverType: "soft" } })).toEqual([
      "size large-square with a soft cover is not a Gelato product",
    ]);
  });

  test("using a design that was never kept says which exist", async () => {
    const folder = await copy();
    saveDesign(folder, { name: "one", options: {} });
    expect(() => useDesign(folder, "two")).toThrow(/no design "two"; kept: one/);
  });
});
