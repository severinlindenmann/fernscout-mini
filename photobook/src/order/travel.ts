import crypto from "node:crypto";
import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import type { FileHost } from "./order.ts";

/**
 * The file host the owner chose for Gelato (PER-89 q2, answer A): the
 * fernscout-mini server (travel.severin.io) keeps a book's PDFs under a random
 * id for 24 hours (`server/src/print.rs`, docs/api.md "Print files").
 *
 * Signed in the way `mini` is: the server address from
 * `~/.config/fernscout-mini/config.json` (`MINI_URL` wins), the sync token
 * from the Keychain item `mini login` wrote (`MINI_TOKEN` wins). The token is
 * only ever sent to that server, never printed.
 */

function serverUrl(): string {
  const env = process.env.MINI_URL;
  if (env) return env;
  const dir = process.env.MINI_CONFIG_DIR || path.join(os.homedir(), ".config", "fernscout-mini");
  try {
    const url = (JSON.parse(fs.readFileSync(path.join(dir, "config.json"), "utf8")) as { url?: string }).url;
    if (url) return url;
  } catch {
    // Not signed in.
  }
  throw new Error("no fernscout-mini server: sign in once with `mini login <server>`");
}

function syncToken(url: string): Promise<string> {
  if (process.env.MINI_TOKEN) return Promise.resolve(process.env.MINI_TOKEN);
  const service = process.env.MINI_KEYCHAIN_SERVICE || "fernscout-mini";
  return new Promise((resolve, reject) =>
    execFile("/usr/bin/security", ["find-generic-password", "-s", service, "-a", url, "-w"], (error, stdout) => {
      const token = stdout.trim();
      if (error || !token) reject(new Error(`no sync token for ${url} in the Keychain: sign in with \`mini login ${url}\``));
      else resolve(token);
    }),
  );
}

export class TravelHost implements FileHost {
  constructor(
    private readonly url = serverUrl(),
    private readonly token: () => Promise<string> = () => syncToken(url),
  ) {}

  /** The server's base, always ending in "/" (it may sit under a path, like /a/travel/). */
  private base(): string {
    return this.url.endsWith("/") ? this.url : `${this.url}/`;
  }

  async publish(files: { name: string; path: string }[]) {
    const id = crypto.randomBytes(24).toString("base64url");
    const token = await this.token();
    const urls: Record<string, string> = {};
    let expires = 0;
    for (const file of files) {
      const sha = crypto.createHash("sha256").update(fs.readFileSync(file.path)).digest("hex");
      const response = await fetch(`${this.base()}api/print/${id}/${file.name}`, {
        method: "PUT",
        headers: {
          authorization: `Bearer ${token}`,
          "content-type": "application/pdf",
          "content-length": String(fs.statSync(file.path).size),
          "x-sha256": sha,
        },
        body: Readable.toWeb(fs.createReadStream(file.path)) as ReadableStream,
        duplex: "half",
      } as RequestInit);
      const answer = (await response.json().catch(() => ({}))) as { expires?: number; error?: string };
      if (!response.ok) throw new Error(`the server refused ${file.name}: ${response.status} ${answer.error ?? ""}`.trim());
      expires = answer.expires ?? expires;
      urls[file.name] = `${this.base()}print/${id}/${file.name}`;
    }
    return { urls, expiresAt: new Date(expires * 1000).toISOString() };
  }
}
