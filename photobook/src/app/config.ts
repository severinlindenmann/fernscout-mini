import fs from "node:fs";
import os from "node:os";
import path from "node:path";

/**
 * Stand-in for Fernscout's server config: only `features.photobook` is read
 * (by `engine/gelato.ts`, for `live`).
 *
 * Read from `~/.config/photobook/config.json` (or `PHOTOBOOK_CONFIG`). No file,
 * or no `live: true` in it, means every Gelato order is a free draft.
 */
export function loadServerConfig(): { features: { photobook: Record<string, unknown> } } {
  const file = process.env.PHOTOBOOK_CONFIG || path.join(os.homedir(), ".config", "photobook", "config.json");
  let photobook: Record<string, unknown> = {};
  try {
    const raw = JSON.parse(fs.readFileSync(file, "utf8")) as { photobook?: Record<string, unknown> };
    photobook = raw.photobook ?? {};
  } catch {
    // No config: drafts only.
  }
  return { features: { photobook } };
}
