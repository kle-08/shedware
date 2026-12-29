// "Try it" in the model picker (issue #185, step 5): can this provider and model do what the OS needs of them? A few
// short questions, before everything depends on the answer. It tells what the model CAN do, not how well.
import { which } from "../build/sandbox.mjs";
import { OPENAI_BASE, complete, converse, failureOf, loadSecret } from "./llm.mjs";
import { ANTHROPIC_KEYS, CLI, type OsProvider, openAiKeyNames } from "./models.ts";

/** `able` null: it could not be found out this time (a busy server, no answer), and `why`. */
export type Can = { able: boolean | null; why?: string };
export type Tried = {
  /** It answered at all; else `error` says why not. */
  answers: boolean;
  error?: string;
  /** Builds and the assistant's browser need it. */
  tools: Can;
  pictures: Can;
  /** With another model for pictures: can THAT one call tools? It does the assistant's browser, which needs both. */
  seesTools?: Can;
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

/** With these a server says that it does not take such a question. Anything else says nothing about the model. */
const CANNOT = [400, 404, 415, 422, 501];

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
    return {
      answers: r.ok,
      ...(r.ok ? {} : { error: r.error.slice(0, 300) }),
      tools: { able: r.ok },
      pictures: { able: r.ok },
      builder,
      models: [],
    };
  }
  const secret = secretOf(c);
  // (A server may give its reason as something that is not text.)
  const plain = (error: unknown) => {
    const text = typeof error === "string" ? error : (JSON.stringify(error) ?? "?");
    return (secret ? text.split(secret).join("…") : text).slice(0, 300);
  };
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
      noRedirect: true,
    });
  // An address that is no model server answers with a page of its own: of that only the number is passed on. This
  // needs a session and no signature, and must not be a way to read what a machine in the owner's network says.
  const reason = (r: { error?: string; status?: number; named?: boolean }) =>
    r.status && r.named === false ? `it answered ${r.status}, with no reason in the form a model server gives one` : plain(r.error || "?");
  const can = (r: { ok: boolean; error?: string; status?: number; named?: boolean }, did: boolean): Can =>
    r.ok ? { able: did } : CANNOT.includes(r.status || 0) ? { able: false } : { able: null, why: reason(r) };
  // One after the other: a small server, or a small account, takes one request at a time.
  const models = await modelsOf(c);
  const callsTool = (model?: string) =>
    converse({
      choice: { ...c, model },
      turns: [{ role: "user", text: 'Call the tool `note` with the word "blue". Do nothing else.' }],
      tools: [NOTE],
      idleMs: PATIENCE_MS,
      once: true,
      noRedirect: true,
    }).catch((e) => ({ ok: false as const, error: failureOf(e), status: 0 }));
  const called = (r: Awaited<ReturnType<typeof callsTool>>) =>
    can(r, r.ok && r.calls.some((call) => call.name === NOTE.name && call.args?.word));
  const used = await callsTool(c.model);
  const tools = called(used);
  // A server that takes no tools refuses the whole question: does it answer a plain one?
  const said = used.ok ? used : await ask("Answer with the one word: ready");
  if (!said.ok) return { answers: false, error: reason(said), tools, pictures: { able: null }, builder, models };
  const seen = await ask("What colour is this square? Answer with one word, in English.", {
    model: c.sees,
    images: [{ mime: "image/png", data: RED }],
  });
  const other = c.sees && c.sees !== c.model ? { seesTools: called(await callsTool(c.sees)) } : {};
  return { answers: true, tools, pictures: can(seen, seen.ok && /\bred\b/i.test(seen.text)), ...other, builder, models };
};
