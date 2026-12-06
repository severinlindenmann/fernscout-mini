// The helper's import steps take a fernscout-mini trip (--trip <content-dir> <trip-id>) like every other command.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, test } from "vitest";

const CONTENT = path.join(process.cwd(), "..", "example", "content");
const TSX = path.join(process.cwd(), "node_modules", ".bin", "tsx");

function photobook(...args: string[]): string {
  return execFileSync(TSX, ["src/cli.ts", ...args], { encoding: "utf8", env: { ...process.env, INIT_CWD: process.cwd() } });
}

describe("describe-import and story-import with --trip", () => {
  test("read the trip, then the answer files after it", () => {
    const content = fs.mkdtempSync(path.join(os.tmpdir(), "photobook-trip-"));
    fs.cpSync(CONTENT, content, { recursive: true });
    const answer = path.join(content, "describe.answer.json");
    fs.writeFileSync(answer, "[]");

    photobook("ai-ok", "--trip", content, "beispielreise-2026", "--note", "test");
    expect(photobook("describe-import", "--trip", content, "beispielreise-2026", answer)).toContain("0 descriptions kept");
    expect(() => photobook("story-import", "--trip", content, "beispielreise-2026")).toThrow(/name the answer file/);
  }, 60_000);
});
