// Provider abstraction for the `ai` capability (docs/design/ai-capability.md). The app is
// provider-agnostic — it only has a tier; the owner configures the provider/model.
// Keys live ONLY on the VM (vault) and NEVER appear in a request/response — this
// module reads them locally at call time.
import { OPENAI_BASE, complete } from "./llm.mjs";
import { belongs, choiceFor, providersFile, resolveOsProvider } from "./models.ts";

/**
 * Who answers a tier: the owner's own line for it in providers.json (`tiers.<tier>`, else `tiers.<default>`), else
 * what does that work for the OS (models.ts). Until 2026-12-28 it was the Claude CLI whenever no tier was written
 * down, also when the OS had another provider.
 */
const tierOf = (tier) => {
  const { tiers, default: usual } = providersFile();
  return tiers?.[tier] || tiers?.[usual] || choiceFor(tier === "smart" ? "app-smart" : "app-fast");
};

/** The key of a tier's line. A name that is written counts, and an empty one says "no key". With none written: a line
 *  with no address, or with OpenAI's own, gets OpenAI's key as before; one on the default's server gets the default's;
 *  one at another address is sent none, as a line of `work` is (OpenAI's key used to go there). */
const keyNameOf = (t) => {
  if (t.key_name !== undefined) return t.key_name || null;
  const address = (t.base_url || "").replace(/\/+$/, "");
  if (!address || address === OPENAI_BASE) return undefined;
  const usual = resolveOsProvider();
  // (The default's own name, read as the default reads it: one that is written and empty is no key.)
  return !belongs(t, usual) ? null : usual.key_name === undefined ? undefined : usual.key_name || null;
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
    keyName: keyNameOf(t),
    maxTokens: 1024,
    timeoutMs: 90000,
  });
};
