// Which model does which kind of work: the ONE place that knows (issue #185). Code that needs a model names the
// kind of work, never a provider, a program or a model; `tests/architecture-test.mjs` refuses those names elsewhere.
//
// Two doors take a kind of work:
//   ask   one request, text and pictures in, one answer out        llm/llm.mjs `complete({ work, … })`
//         …about files in a folder                                 llm/ask-files.ts `askAboutFiles({ work, … })`
//         …that needs the web                                      llm/ask-web.ts `askWithWeb({ work, … })`
//   work  a task with tools and a folder, done by a CLI in the cage  llm/claude-once.ts, build/agent-runner.ts
//         …with tools of ours alone, for a provider without a CLI    llm/tool-loop.ts `workWithTools({ work, … })`
//         …building, for such a provider: a CLI that belongs to none   build/build-agents.mjs, llm/model-door.ts
//
// The choice, first that applies:
//   1. providers.json `work.<kind>`: { model } on the default provider, or { provider, model, base_url, key_name }
//   2. the default: PAI_LLM_PROVIDER and its companions, else providers.json `os`, else the Claude CLI
// With the Claude CLI the model is the setting that belongs to the kind (KINDS). Another provider does not know
// those names: its own configured model is used for every kind that has no line of its own.
import { existsSync, readFileSync } from "node:fs";
import { paths } from "../config/paths.ts";
import { settings } from "../config/settings.ts";

/** Each kind of work → the setting that names its model for the Claude CLI, or that name itself. */
const KINDS = {
  chat: "PAI_MASTER_MODEL", // the assistant's plan of a turn
  edit: "PAI_MASTER_MODEL", // changing one of the owner's files
  build: "PAI_AGENT_MODEL", // writing an app, a service, a skin
  "build-hard": "PAI_AGENT_MODEL_HARD", // …the last try of a build that keeps failing
  design: "PAI_AGENT_MODEL", // a design mock
  vision: "PAI_AGENT_MODEL", // judging a screenshot
  browse: "PAI_AGENT_MODEL", // the assistant's browser
  code: "PAI_AGENT_MODEL", // reading an app's code to answer the owner
  data: "PAI_AGENT_MODEL", // edits of records, organizing files, writing an export
  light: "PAI_LIGHT_MODEL", // reading an uploaded file, distilling memory
  docs: "PAI_DOCS_MODEL", // looking up an API's documentation
  research: "PAI_RESEARCH_MODEL", // web research
  plain: "sonnet", // a short question that no setting is about
  "app-fast": "haiku", // the `ai` capability, its two tiers
  "app-smart": "sonnet",
} as const;
export type Work = keyof typeof KINDS;

/** `context`: how much the model can hold, in tokens, when the owner wrote it down. `key`: one that is not in the vault
 *  yet, only while it is tried (llm/try-model.ts). */
export type Choice = { provider: string; model?: string; base_url?: string; key_name?: string | null; context?: number; key?: string };
/** The default provider, with the model that looks at pictures when the usual one can not. */
export type OsProvider = Choice & { sees?: string };

export const CLI = "claude-cli";

/** The model of a provider for which none is written down. */
export const usualModel = (provider: string): string => (provider === "anthropic" ? "claude-sonnet-5" : "gpt-4o");

/** The vault names of the keys the OS knows itself. */
export const ANTHROPIC_KEYS = ["anthropic", "ANTHROPIC", "ANTHROPIC_API_KEY"];
export const OPENAI_KEYS = ["OPENAI", "OPENAI_API_KEY", "openai"];
/** The vault names tried for a server with OpenAI's interface: the named key alone, or, with none named (or one of
 *  these), the spellings of OpenAI's own. null: no key at all. */
export const openAiKeyNames = (keyName?: string | null): string[] =>
  keyName === null ? [] : !keyName || OPENAI_KEYS.includes(keyName) ? OPENAI_KEYS : [keyName];

/** providers.json, or {} (absent, or not JSON: the defaults then hold). */
export const providersFile = (): any => {
  const file = paths.keyDir("providers.json");
  if (!existsSync(file)) return {};
  try {
    return JSON.parse(readFileSync(file, "utf8")) || {};
  } catch {
    return {};
  }
};

/** Is the default set in the environment? It wins over the file, and is changed there alone. */
export const providerFixed = (env: NodeJS.ProcessEnv = process.env): boolean => !!env.PAI_LLM_PROVIDER;

/** The default provider: the environment, else providers.json `os`, else the Claude CLI. */
export const resolveOsProvider = (env: NodeJS.ProcessEnv = process.env): OsProvider => {
  if (env.PAI_LLM_PROVIDER)
    return {
      provider: env.PAI_LLM_PROVIDER,
      model: env.PAI_LLM_MODEL || undefined,
      base_url: env.PAI_LLM_BASE_URL || undefined,
      key_name: env.PAI_LLM_KEY_NAME || undefined,
    };
  const { os } = providersFile();
  return os && os.provider ? os : { provider: CLI };
};

// The CLI's short names ("sonnet", "opus[1m]") mean nothing to an API. With no configured model they used to
// be sent as the model id (AUDIT.md B4); now the provider's built-in default applies instead.
const isCliShorthand = (m: unknown) => typeof m === "string" && /^(sonnet|opus|haiku|fable|default)(\[[^\]]*\])?$/i.test(m.trim());

/** The effective model: the Claude CLI takes the caller's name; an API provider's configured model wins, and a name
 *  of the CLI's is never sent to it. */
export const effectiveModel = (provider: string, cfgModel?: string, callerModel?: string): string | undefined =>
  provider === CLI ? callerModel || cfgModel || "sonnet" : cfgModel || (isCliShorthand(callerModel) ? undefined : callerModel);

/** Does the program behind this kind of work search the web by itself? Another provider is given a search instead. */
export const searchesWeb = (work: Work): boolean => choiceFor(work).provider === CLI;

/** Does it open files in a folder by itself (llm/claude-once.ts)? Another provider is sent what it is to read. */
export const opensFiles = (work: Work): boolean => choiceFor(work).provider === CLI;

/** Does the Claude CLI do this kind of work? */
export const byClaudeCli = (work: Work): boolean => choiceFor(work).provider === CLI;

/** The name the Claude CLI is given for this kind of work. */
export const cliModelFor = (work: Work): string => {
  const own = providersFile().work?.[work];
  if (own?.model && (own.provider || resolveOsProvider().provider) === CLI) return own.model;
  const setting = KINDS[work];
  // No setting is about a plain question: a model written down for the CLI as the default provider is its model.
  const usual = resolveOsProvider();
  if (work === "plain" && usual.provider === CLI && usual.model) return usual.model;
  return setting.startsWith("PAI_") ? settings.str(setting) : setting;
};

/** An address as it is compared: one written with a stroke at its end is the same server. */
const sameAddress = (base?: string) => (base || "").replace(/\/+$/, "");

/** Does this line of providers.json belong to the default provider? One that names another provider, or another address,
 *  is about another server and stands alone: the default's key must not be sent there, nor OpenAI's own in its place
 *  (`key_name: null`: no key), and its model is not known there. A line with OpenAI's own key and no address means
 *  OpenAI, not the default's server, which would be sent that key. */
export const belongs = (line: Partial<Choice>, base: Choice): boolean =>
  !(
    (!!line.provider && line.provider !== base.provider) ||
    (!!line.base_url && sameAddress(line.base_url) !== sameAddress(base.base_url)) ||
    (!line.base_url && !!base.base_url && !!line.key_name && OPENAI_KEYS.includes(line.key_name))
  );

/** The provider and the model for this kind of work. `pictures`: it is shown some. */
export const choiceFor = (work: Work, { pictures = false } = {}): Choice => {
  if (!(work in KINDS)) throw new Error(`llm/models: "${work}" is not a kind of work`);
  const base = resolveOsProvider();
  const own: Partial<Choice> = { ...providersFile().work?.[work] };
  // An address with no provider, beside the Claude CLI, is a server with OpenAI's interface: the CLI has no address, and
  // was handed that server's model.
  if (own.base_url && !own.provider && base.provider === CLI) own.provider = "openai";
  const elsewhere = !belongs(own, base);
  const chosen: OsProvider = elsewhere
    ? { ...own, provider: own.provider || base.provider, ...(own.base_url && !own.key_name ? { key_name: null } : {}) }
    : { ...base, ...own };
  // A key name that is there and empty says "no key", on the default's line too: OpenAI's own must not be sent in its
  // place.
  if ("key_name" in chosen && chosen.key_name !== undefined && !chosen.key_name) chosen.key_name = null;
  // A line written for the Claude CLI ("opus") says nothing to the API that is the default now.
  if (chosen.provider !== CLI && isCliShorthand(chosen.model)) chosen.model = elsewhere ? undefined : base.model;
  // What was written down about the default's model does not hold for another one.
  const usual = !elsewhere && chosen.model === base.model;
  if (!usual && own.context === undefined) delete chosen.context;
  if (usual && base.sees && base.sees !== base.model && chosen.provider !== CLI && (pictures || work === "vision" || work === "browse")) {
    chosen.model = base.sees;
    delete chosen.context;
  }
  delete chosen.sees;
  return {
    ...chosen,
    // (A setting of the Claude CLI may hold a whole model id. Anthropic's API knows it; another server does not.)
    model:
      chosen.provider === CLI
        ? cliModelFor(work)
        : effectiveModel(chosen.provider, chosen.model, elsewhere && chosen.provider !== "anthropic" ? undefined : cliModelFor(work)),
  };
};
