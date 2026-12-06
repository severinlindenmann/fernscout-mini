import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Anthropic from "@anthropic-ai/sdk";
import type { Usage } from "./cost.ts";

/**
 * The only file that talks to the Claude API. One call shape: a system
 * prompt, a user turn (text, optionally one JPEG), and a JSON schema the
 * answer must follow (structured output). The steps above it pass a fake
 * `AiClient` in tests, so no test spends anything.
 *
 * The key: `ANTHROPIC_API_KEY` when set, else the file
 * `~/.config/photobook/anthropic.key` (mode 600, the owner's rule for small
 * secrets on this Mac), else the SDK's own lookup (an `ant auth login`
 * profile). Never in the folder, never in git.
 */

export type AiRequest = {
  model: string;
  system: string;
  text: string;
  /** A JPEG preview, never the original. */
  image?: Buffer;
  schema: Record<string, unknown>;
  maxTokens: number;
  effort: "low" | "medium" | "high";
};

export type AiAnswer = { json: unknown; usage: Usage };

export interface AiClient {
  complete(request: AiRequest): Promise<AiAnswer>;
}

/** The model declined (stop_reason "refusal"); the photo or chapter is skipped, not retried. */
export class Declined extends Error {}

/** Models with a server-side fallback on a refusal (Haiku has none). */
const FALLBACK_MODELS = new Set(["claude-sonnet-5-5"]);

function keyFromFile(): string | undefined {
  if (process.env.ANTHROPIC_API_KEY) return undefined;
  const file = path.join(os.homedir(), ".config", "photobook", "anthropic.key");
  try {
    return fs.readFileSync(file, "utf8").trim() || undefined;
  } catch {
    return undefined;
  }
}

export class ClaudeClient implements AiClient {
  private readonly client = (() => {
    const apiKey = keyFromFile();
    return apiKey ? new Anthropic({ apiKey }) : new Anthropic();
  })();

  async complete(request: AiRequest): Promise<AiAnswer> {
    const content: Anthropic.Beta.BetaContentBlockParam[] = [];
    if (request.image) {
      content.push({
        type: "image",
        source: { type: "base64", media_type: "image/jpeg", data: request.image.toString("base64") },
      });
    }
    content.push({ type: "text", text: request.text });
    const fallback = FALLBACK_MODELS.has(request.model);
    const response = await this.client.beta.messages.create({
      model: request.model,
      max_tokens: request.maxTokens,
      system: request.system,
      messages: [{ role: "user", content }],
      output_config: { effort: request.effort, format: { type: "json_schema", schema: request.schema } },
      // On a refusal the API re-runs the request on a fitting model by itself.
      ...(fallback ? { betas: ["server-side-fallback-2026-07-01"], fallbacks: "default" as const } : {}),
    });
    const usage = { input_tokens: response.usage.input_tokens, output_tokens: response.usage.output_tokens };
    if (response.stop_reason === "refusal") throw Object.assign(new Declined("the model declined"), { usage });
    if (response.stop_reason === "max_tokens") throw Object.assign(new Error("the answer was cut off (max_tokens)"), { usage });
    const text = response.content.map((b) => (b.type === "text" ? b.text : "")).join("").trim();
    return { json: JSON.parse(text), usage };
  }
}
