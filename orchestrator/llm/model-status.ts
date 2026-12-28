// Is there a model the OS can call at all? Asked when a shell starts and when the assistant's call failed, so
// that an install with nothing set up says so, and what to do, instead of answering "I could not reach the model".
//
// It costs nothing: no model is called. The Claude CLI is asked for its sign-in (`claude auth status`), which
// answers with a field; for an API provider the vault is asked whether the key is there. It says whether a model
// is SET UP, not whether the next call will work (an expired sign-in or a wrong key shows only in a call). When
// it cannot tell, it says ready: a false alarm on every start would be worse than none.
import { cliSignIn, loadSecret } from "./llm.mjs";
import { choiceFor } from "./models.ts";

/** `cli-missing`: no `claude` program. `signed-out`: it has no sign-in. `no-key`: the API provider's key is not in
 *  the vault. `unknown-provider`: PAI_LLM_PROVIDER or providers.json names one the OS does not have. */
export type NoModel = "cli-missing" | "signed-out" | "no-key" | "unknown-provider";
export type ModelStatus = { ready: true } | { ready: false; reason: NoModel };

const READY: ModelStatus = { ready: true };
const no = (reason: NoModel): ModelStatus => ({ ready: false, reason });

const cliStatus = async (timeoutMs: number): Promise<ModelStatus> => {
  const said = await cliSignIn(timeoutMs);
  return said === "missing" ? no("cli-missing") : said === "out" ? no("signed-out") : READY;
};

let asking: Promise<ModelStatus> | null = null;

export const modelStatus = async (timeoutMs = 8000): Promise<ModelStatus> => {
  const { provider, base_url, key_name } = choiceFor("chat");
  if (provider === "claude-cli") return (asking ??= cliStatus(timeoutMs).finally(() => (asking = null))); // several shells ask at once
  const has = (names: string[]) => names.some((n) => loadSecret(n));
  if (provider === "anthropic") return has(["anthropic", "ANTHROPIC", "ANTHROPIC_API_KEY"]) ? READY : no("no-key");
  // Another address than OpenAI's own may be a local server, which needs no key.
  if (provider === "openai") return base_url || has([key_name || "OPENAI", "OPENAI_API_KEY", "openai"]) ? READY : no("no-key");
  return no("unknown-provider");
};
