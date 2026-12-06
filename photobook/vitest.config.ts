import os from "node:os";
import path from "node:path";
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    include: ["test/**/*.test.ts"],
    testTimeout: 30_000,
    // Never the Mac's own ~/.config/photobook/config.json: on a Mac with real orders switched on, tests that expect
    // the default (drafts only) would read "live" (PER-119). A file that does not exist means the defaults; a test
    // that needs a config writes its own and points PHOTOBOOK_CONFIG at it.
    env: { PHOTOBOOK_CONFIG: path.join(os.tmpdir(), "photobook-tests-no-config.json") },
  },
});
