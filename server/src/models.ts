/**
 * Which Claude model each AI feature uses, and what it costs. Set per feature:
 *   ASSISTANT_MODEL  the voice assistant (default claude-haiku-5-5)
 *   RECEIPT_MODEL    reading receipt photos (default claude-haiku-5-5)
 * Haiku 5.5 is the default to keep costs down while testing; set either to claude-sonnet-5-6 if the
 * comparison shows Haiku getting that job wrong.
 * `npm run eval:models` in server/ compares models on both jobs before you change these.
 */

import { existsSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";

export const DEFAULT_MODEL = "claude-haiku-5-5";

/**
 * Whether this computer has a way to call Claude: an API key, or a sign-in from `ant auth login`
 * (stored under ~/.config/anthropic, which the Anthropic SDK reads by itself). The sign-in keeps
 * keys out of plain-text environment variables when testing on your own computer.
 */
export function claudeCredentialsPresent(): boolean {
  if (process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_AUTH_TOKEN || process.env.ANTHROPIC_PROFILE) return true;
  const config = process.env.XDG_CONFIG_HOME || path.join(homedir(), ".config");
  return existsSync(path.join(config, "anthropic", "credentials"));
}
export const assistantModel = () => process.env.ASSISTANT_MODEL || DEFAULT_MODEL;
export const receiptModel = () => process.env.RECEIPT_MODEL || DEFAULT_MODEL;

/** US dollars per million tokens (list prices; Haiku 5.5's apply to prompts up to 100K tokens, far above ours). */
export const PRICES: Record<string, { input: number; cacheWrite: number; cacheRead: number; output: number }> = {
  "claude-opus-5-6": { input: 4, cacheWrite: 5, cacheRead: 0.2, output: 20 },
  "claude-opus-5-5": { input: 4, cacheWrite: 5, cacheRead: 0.2, output: 20 },
  "claude-sonnet-5-6": { input: 2, cacheWrite: 2.5, cacheRead: 0.1, output: 10 },
  "claude-haiku-5-5": { input: 0.1, cacheWrite: 0.125, cacheRead: 0.01, output: 0.5 },
};

/** Estimated cost of one response in millionths of a dollar. Unknown models are priced as Opus, to err high. */
export function costMicroUsd(model: string, u: any): number {
  const p = PRICES[model] ?? PRICES["claude-opus-5-6"];
  return Math.round(
    (u?.input_tokens ?? 0) * p.input +
      (u?.cache_creation_input_tokens ?? 0) * p.cacheWrite +
      (u?.cache_read_input_tokens ?? 0) * p.cacheRead +
      (u?.output_tokens ?? 0) * p.output,
  );
}

/**
 * Request settings that depend on the model. If Claude declines a request, Opus and Sonnet can
 * retry it on another model on Anthropic's side. Haiku 5.5 has no such fallback, and naming one is
 * an error, so it gets none; a declined request then comes back as a refusal, which callers handle.
 */
export function modelExtras(model: string): { betas?: string[]; fallbacks?: "default" } {
  if (model.startsWith("claude-haiku")) return {};
  return { betas: ["server-side-fallback-2026-07-01"], fallbacks: "default" };
}
