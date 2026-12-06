import { expect, test } from "vitest";
import fs from "node:fs";
import path from "node:path";

/**
 * Open core. Inside a Next bundle `import.meta.url` points into .next, so
 * lib/postcard/pdf.ts finds its print faces through the checkout-root
 * fallback — which has to name where the faces live now that they are under
 * src/engine/ (fernscout-mini: run from photobook/). Without them every real photobook or postcard order throws "cannot
 * find the print face". (Rendering itself is covered by the postcard and
 * photobook build tests, which run here too.)
 */
test("the checkout-root fallback in pdf.ts names the folder the print faces are in", () => {
  const source = fs.readFileSync(path.join(process.cwd(), "src/engine/pdf.ts"), "utf8");
  const match = /path\.join\(process\.cwd\(\), ((?:"[^"]+", )+)file\)/.exec(source);
  expect(match, "pdf.ts no longer has a process.cwd() fallback").not.toBeNull();
  const dir = [...match![1].matchAll(/"([^"]+)"/g)].map((m) => m[1]);
  for (const face of ["LiberationSans-Regular.ttf", "LiberationSans-Bold.ttf", "LiberationSans-Italic.ttf"]) {
    expect(fs.existsSync(path.join(process.cwd(), ...dir, face)), `${dir.join("/")}/${face}`).toBe(true);
  }
});
