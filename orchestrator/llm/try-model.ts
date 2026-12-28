// "Try it" in the model picker (issue #185, step 5): can this provider and model do what the OS needs of them? A few
// short questions, before everything depends on the answer. It tells what the model CAN do, not how well.
import { which } from "../build/sandbox.mjs";
import { OPENAI_BASE, complete, converse, failureOf, loadSecret } from "./llm.mjs";
import { ANTHROPIC_KEYS, CLI, type OsProvider, openAiKeyNames } from "./models.ts";

export type Tried = {
  /** It answered at all; else `error` says why not. */
  answers: boolean;
  error?: string;
  /** Builds and the assistant's browser need it. */
  tools: boolean;
  pictures: boolean;
  /** The program that writes the apps with this provider, and whether it is installed. */
  builder: { name: string; there: boolean };
  /** The models the server says it has, to choose from. */
  models: string[];
};

/** A local server loads the model first. */
const PATIENCE_MS = 120_000;
/** A red square, 96 by 96. */
const RED =
  "iVBORw0KGgoAAAANSUhEUgAAAGAAAABgCAIAAABt+uBvAAAApElEQVR4nO3QMQ0AMAzAsIEof2QDMwZ7m8NSAEQ+d0afzvpBPECAAAECFA4QIECAAIUDBAgQIEDhAAECBAhQOECAAAECFA4QIECAAIUDBAgQIEDhAAECBAhQOECAAAECFA4QIECAAIUDBAgQIEDhAAECBAhQOECAAAECFA4QIECAAIUDBAgQIEDhAAECBAhQOECAAAECFA4QIECAAIUDBAgQoM0eq0WSHWx5IugAAAAASUVORK5CYII=";
const NOTE = {
  name: "note",
  description: "Writes one word down.",
  inputSchema: { type: "object", properties: { word: { type: "string", description: "the word" } }, required: ["word"] },
};

const secretOf = (c: OsProvider): string => {
  if (c.key) return c.key;
  for (const n of c.provider === "anthropic" ? ANTHROPIC_KEYS : openAiKeyNames(c.key_name)) {
    const v = loadSecret(n);
    if (v) return String(v);
  }
  return "";
};

/** The server's own list. Not every server has one: an empty list is no fault. */
const modelsOf = async (c: OsProvider): Promise<string[]> => {
  const key = secretOf(c);
  const [url, headers]: [string, Record<string, string>] =
    c.provider === "anthropic"
      ? ["https://api.anthropic.com/v1/models?limit=100", { "x-api-key": key, "anthropic-version": "2023-06-01" }]
      : [`${c.base_url || OPENAI_BASE}/models`, key ? { authorization: `Bearer ${key}` } : {}];
  try {
    const r = await fetch(url, { headers, redirect: "error", signal: AbortSignal.timeout(10_000) });
    const j: any = r.ok ? await r.json() : null;
    const ids = (Array.isArray(j?.data) ? j.data : []).map((m: any) => m?.id);
    return ids.filter((id: unknown) => typeof id === "string" && /^[\x21-\x7e]{1,200}$/.test(id)).slice(0, 1000);
  } catch {
    return []; // the questions below say what is wrong
  }
};

export const tryModel = async (c: OsProvider): Promise<Tried> => {
  const name = c.provider === CLI ? "claude" : "opencode";
  const builder = { name, there: !!which(name) };
  if (c.provider === CLI) {
    // Its program has the tools and the eyes: only whether it answers is a question.
    const r = await complete({ provider: CLI, model: c.model, prompt: "Answer with the one word: ready", timeoutMs: 60_000 });
    return { answers: r.ok, ...(r.ok ? {} : { error: r.error.slice(0, 300) }), tools: r.ok, pictures: r.ok, builder, models: [] };
  }
  const secret = secretOf(c);
  const plain = (error: string) => (secret ? error.split(secret).join("…") : error).slice(0, 300);
  const ask = (prompt: string, o: { model?: string; images?: { mime: string; data: string }[] } = {}) =>
    complete({
      provider: c.provider,
      model: o.model || c.model,
      baseUrl: c.base_url,
      keyName: c.key_name,
      key: c.key,
      prompt,
      images: o.images,
      maxTokens: 0,
      timeoutMs: 0,
      idleMs: PATIENCE_MS,
    });
  const asksForTool = converse({
    choice: c,
    turns: [{ role: "user", text: 'Call the tool `note` with the word "blue". Do nothing else.' }],
    tools: [NOTE],
    idleMs: PATIENCE_MS,
    once: true,
  }).catch((e) => ({ ok: false as const, error: failureOf(e) }));
  const looks = ask("What colour is this square? Answer with one word, in English.", {
    model: c.sees,
    images: [{ mime: "image/png", data: RED }],
  });
  const [models, used, seen] = await Promise.all([modelsOf(c), asksForTool, looks]);
  const tools = used.ok && used.calls.some((call) => call.name === NOTE.name && call.args?.word);
  const pictures = seen.ok && /\bred\b/i.test(seen.text);
  // A server that takes no tools refuses the whole question: does it answer a plain one?
  const said = used.ok ? used : await ask("Answer with the one word: ready");
  return { answers: said.ok, ...(said.ok ? {} : { error: plain(said.error) }), tools, pictures, builder, models };
};
