// Provider abstraction for the `ai` capability (docs/design/ai-capability.md). The app is
// provider-agnostic — it only has a tier; the owner configures the provider/model.
// Keys live ONLY on the VM (vault) and NEVER appear in a request/response — this
// module reads them locally at call time. No local models (per decision).
import { paths } from "../config/paths.ts";
import { readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { homedir } from "node:os";
import { complete } from "./llm.mjs";

const CFG = paths.keyDir();
// Default: claude-cli (already logged in, no key) for both tiers. Owner overrides
// via ~/.config/pai-os/providers.json (a tier may set provider/model/base_url/key_name).
const DEFAULTS = {
  default: "fast",
  tiers: { fast: { provider: "claude-cli", model: "haiku" }, smart: { provider: "claude-cli", model: "sonnet" } },
};

const loadProviders = () => {
  const p = join(CFG, "providers.json");
  if (existsSync(p)) {
    try {
      return JSON.parse(readFileSync(p, "utf8"));
    } catch {
      /* fall through to defaults */
    }
  }
  return DEFAULTS;
};

const tierOf = (tier) => {
  const cfg = loadProviders();
  return cfg.tiers?.[tier] || cfg.tiers?.[cfg.default] || DEFAULTS.tiers.fast;
};

export const providerName = (tier = "fast") => tierOf(tier).provider || "claude-cli";

/** Ask the configured provider for a tier. Tool-less (prompt-injection boundary). Delegates the actual
 *  call to the shared completion layer (llm.mjs) so the `ai` cap gets every provider it supports
 *  (claude-cli, anthropic, openai-compatible incl. local Ollama) with no duplicate transport code. */
export const ask = async ({ tier = "fast", prompt }) => {
  if (typeof prompt !== "string" || !prompt.trim()) return { ok: false, error: "empty prompt" };
  if (prompt.length > 32768) return { ok: false, error: "prompt too large (> 32768 bytes)" };
  const t = tierOf(tier);
  return complete({
    prompt,
    provider: t.provider || "claude-cli",
    model: t.model,
    baseUrl: t.base_url,
    keyName: t.key_name,
    maxTokens: 1024,
    timeoutMs: 90000,
  });
};
