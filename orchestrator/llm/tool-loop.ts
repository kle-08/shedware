// A model at work with tools of ours, for a provider that has no program to do it (issue #185, step 3): the model
// asks for a tool, the tool runs here, its answer goes back, until the model answers in words.
//
// It has the tools it is given and no others: there is no shell, no file and no network behind it but what a tool
// does itself. The Claude CLI does the same work in its cage, with the same tools over MCP; nothing about that
// changes here.
import type { ToolResult } from "../browser/page-tools.ts";
import { fitPicture } from "../files/shown-pictures.ts";
import { WENT_SILENT, converse } from "./llm.mjs";
import { type Work, choiceFor } from "./models.ts";

export type Toolset = {
  tools: { name: string; description: string; inputSchema: any }[];
  call: (name: string, args: any) => Promise<ToolResult>;
};
export type ToolAnswer = { id: string; name: string; content: ToolResult["content"]; isError?: boolean };
/** One entry of the conversation. `raw`: the model's own message, given back exactly as it came. */
export type Turn = { role: "user"; text: string } | { role: "assistant"; raw: any } | { role: "tools"; answers: ToolAnswer[] };

/** The most times the model may ask for tools: a run that goes round in circles ends. */
export const TURNS_MAX = 400;
/** What is old is dropped when there is more than the first number, down to the second: in steps, not one at a time,
 *  so that a provider that keeps the beginning of a conversation can go on doing so. */
const PICTURES = { most: 12, keep: 4 };
/** Letters of base64: a request may hold 32 MB with Anthropic. */
const PICTURE_LETTERS = { most: 20_000_000, keep: 8_000_000 };
const LETTERS = { most: 240_000, keep: 120_000 };
/** …less for a model whose window is known to be small: about two letters for each token it holds. */
const lettersFor = (context?: number) => {
  const most = Math.min(LETTERS.most, context ? Math.max(8_000, context * 2) : LETTERS.most);
  return { most, keep: most / 2 };
};
/** When a provider refuses the request: the model's window may be smaller than this allows for. */
const tightFor = (context?: number) => ({
  pictures: { most: 1, keep: 1 },
  letters: { most: 0, keep: Math.min(40_000, lettersFor(context).keep) },
});
const DROPPED = "[an earlier answer, left out to save room]";
/** How often in a row an answer that was cut for its length is asked for again, shorter. */
const CUT_MAX = 3;

type Content = ToolResult["content"];
/** Half of an emoji, left by a cut, becomes a replacement mark. */
const wellFormed = (s: string): string => Buffer.from(s, "utf8").toString("utf8");
const say = (text: string): Content => [{ type: "text", text }];
const failed = (text: string): ToolResult => ({ content: say(`Error: ${text}`), isError: true });
const weigh = (content: Content) => content.reduce((n, c) => n + (c.type === "text" ? c.text.length : 0), 0);
/** Of a model's message its thinking is not counted: it can not be left out (providers want it back whole), and must
 *  not take the room of what the tools answered. */
const spoken = (raw: any): any =>
  Array.isArray(raw) ? raw.filter((b) => !/thinking/.test(String(b?.type))) : [raw?.content, raw?.tool_calls];
const weightOf = (t: Turn): number =>
  t.role === "user"
    ? t.text.length
    : t.role === "assistant"
      ? JSON.stringify(spoken(t.raw)).length
      : t.answers.reduce((n, a) => n + weigh(a.content), 0);

/** Long texts in what a tool was asked to do (a whole file it wrote), cut to their beginning. */
const shorter = (v: any): any =>
  typeof v === "string"
    ? v.length > 500
      ? `${wellFormed(v.slice(0, 200))} [the rest is left out to save room]`
      : v
    : Array.isArray(v)
      ? v.map(shorter)
      : v && typeof v === "object"
        ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, shorter(x)]))
        : v;
/** The model's own message with its calls shortened, in either provider's form; the rest of it stays as it came. */
const shorterCalls = (raw: any): any =>
  Array.isArray(raw)
    ? raw.map((b) => (b?.type === "tool_use" ? { ...b, input: shorter(b.input) } : b))
    : raw?.tool_calls
      ? {
          ...raw,
          tool_calls: raw.tool_calls.map((c: any) => ({
            ...c,
            function: { ...c.function, arguments: JSON.stringify(shorter(JSON.parse(c.function.arguments))) },
          })),
        }
      : raw;

/**
 * Drop what is old when the conversation has grown too large. The last answers were not sent yet: they stay, but for
 * pictures that no request could hold together, and the model is told so. True when anything was dropped.
 */
export const makeRoom = (turns: Turn[], { pictures: some, letters: text } = { pictures: PICTURES, letters: LETTERS }): boolean => {
  const size = () =>
    turns.reduce(
      (n, t) =>
        n + weightOf(t) + (t.role === "tools" ? t.answers.flatMap((a) => a.content).filter((c) => c.type === "image").length * 1000 : 0),
      0,
    );
  const before = size();
  const last = turns.at(-1);
  let letters = 0;
  if (last?.role === "tools")
    for (const a of last.answers)
      a.content = a.content.map((c) => {
        if (c.type !== "image") return c;
        if (letters + c.data.length > PICTURE_LETTERS.most)
          return { type: "text" as const, text: "[this picture was left out: too many large ones at once. Ask for it again, by itself]" };
        letters += c.data.length;
        return c;
      });

  const older = turns.slice(0, -1).reverse();
  const answers = older.flatMap((t) => (t.role === "tools" ? [...t.answers].reverse() : []));
  const pictures = answers.flatMap((a) => a.content.flatMap((c) => (c.type === "image" ? [c.data.length] : [])));
  if (pictures.length > some.most || letters + pictures.reduce((n, l) => n + l, 0) > PICTURE_LETTERS.most) {
    let left = some.keep;
    let room = Math.min(PICTURE_LETTERS.keep, PICTURE_LETTERS.most - letters);
    for (const a of answers)
      a.content = a.content.map((c) => {
        if (c.type !== "image") return c;
        room -= c.data.length;
        return left-- > 0 && room >= 0 ? c : { type: "text" as const, text: "[an earlier picture, left out]" };
      });
  }

  if (turns.reduce((n, t) => n + weightOf(t), 0) <= text.most) return size() < before;
  let left = text.keep;
  // The calls that the last answers belong to stay whole as well.
  for (const t of older.slice(1)) {
    left -= weightOf(t);
    if (left >= 0) continue;
    if (t.role === "assistant") t.raw = shorterCalls(t.raw);
    else if (t.role === "tools") for (const a of t.answers) if (weigh(a.content) > DROPPED.length) a.content = say(DROPPED);
  }
  return size() < before;
};

/** When there is nothing older to leave out: the last answers themselves, each cut to its share. True when any was. */
const cutLast = (turns: Turn[], keep: number): boolean => {
  const last = turns.findLast((t) => t.role === "tools");
  if (!last) return false;
  const share = Math.max(1000, Math.floor(keep / last.answers.length));
  let any = false;
  for (const a of last.answers) {
    if (weigh(a.content) <= share + 200) continue;
    any = true;
    const text = a.content.flatMap((c) => (c.type === "text" ? [c.text] : [])).join("\n");
    a.content = [
      ...say(`${wellFormed(text.slice(0, share))}\n[cut here: the answers together were too long. Ask for less at a time]`),
      ...a.content.filter((c) => c.type === "image"),
    ];
  }
  return any;
};

/** Pictures out of files, made ready for a provider: one that it can not read would end the whole run. A picture of the
 *  page is not one of these: the model points at places in it, and it must keep its size. */
export const fitFilePictures = async (said: ToolResult, fit: typeof fitPicture = fitPicture): Promise<ToolResult> => {
  const content: Content = [];
  for (const c of said.content) {
    const ready = c.type === "image" ? await fit(Buffer.from(c.data, "base64")) : null;
    if (c.type !== "image") content.push(c);
    else if (ready) content.push({ type: "image", data: ready.bytes.toString("base64"), mimeType: ready.mime });
    else return failed("this picture is damaged, too large or of a kind that cannot be shown. Convert it, or use another one.");
  }
  return { ...said, content };
};

export const workWithTools = async ({
  work,
  prompt,
  toolset,
  signal,
  timeoutMs,
  idleMs,
  ask = converse,
}: {
  work: Work;
  prompt: string;
  toolset: Toolset;
  signal?: AbortSignal;
  /** The whole run. */
  timeoutMs: number;
  /** The longest the model may say nothing. (A tool may take longer: it can wait for the owner.) */
  idleMs: number;
  ask?: typeof converse;
}): Promise<{ ok: true; text: string } | { ok: false; error: string }> => {
  // Once for the whole run: the conversation is in this provider's form, and is for its server alone.
  const choice = choiceFor(work);
  const tight = tightFor(choice.context);
  const turns: Turn[] = [{ role: "user", text: wellFormed(prompt) }];
  // The owner's Stop and the end of the time, in one: whatever is under way then is not waited for.
  const ctrl = new AbortController();
  const stop = () => ctrl.abort();
  const timer = setTimeout(stop, timeoutMs);
  signal?.addEventListener("abort", stop, { once: true });
  if (signal?.aborted) stop();
  const ended = new Promise<null>((done) => {
    if (ctrl.signal.aborted) done(null);
    ctrl.signal.addEventListener("abort", () => done(null), { once: true });
  });
  const over = () => ({ ok: false as const, error: signal?.aborted ? "stopped" : `timed out after ${Math.round(timeoutMs / 1000)}s` });
  const use = async (name: string, args: any): Promise<ToolResult> => {
    if (!toolset.tools.some((t) => t.name === name))
      return failed(`there is no tool "${name.slice(0, 80)}". Use one of: ${toolset.tools.map((t) => t.name).join(", ")}.`);
    if (args === null) return failed("the arguments were not valid JSON. Call the tool again.");
    return toolset.call(name, args).catch((e: any) => failed(String(e?.message || e).slice(0, 300)));
  };
  let cut = 0;
  let asked = false;
  try {
    for (let i = 0; i < TURNS_MAX; i++) {
      if (ctrl.signal.aborted) return over();
      const r = await ask({ choice, turns, tools: toolset.tools, signal: ctrl.signal, idleMs });
      if (ctrl.signal.aborted) return over();
      if (!r.ok) {
        // Perhaps too long for this model: once more with less, as long as there is something to leave out.
        if (r.refused && (makeRoom(turns, tight) || cutLast(turns, tight.letters.keep))) continue;
        if (!r.tooLong || ++cut > CUT_MAX)
          return { ok: false, error: r.silent ? `${WENT_SILENT} for ${Math.round(idleMs / 1000)}s` : r.error };
        // Cut again, though it was told to be short: the window may be full, which some servers report the same way.
        if (cut > 1) makeRoom(turns, tight);
        turns.push({
          role: "user",
          text: "Your last message was too long: it was cut off, and nothing in it was done. Go on in smaller parts.",
        });
        continue;
      }
      cut = 0;
      if (!r.calls.length) {
        if (r.text.trim()) return { ok: true, text: r.text };
        // Some models end a task without a word. It is asked for its answer, once: what it did is not known otherwise,
        // and neither "done" nor "failed" would be true.
        if (asked) return { ok: false, error: "the model gave no answer" };
        asked = true;
        turns.push({
          role: "user",
          text: "You ended without a word. Say what you did and what you found; if the task is not done yet, go on with it.",
        });
        continue;
      }
      turns.push({ role: "assistant", raw: r.raw });
      const answers: ToolAnswer[] = [];
      // One after the other: they act on one page.
      for (const c of r.calls) {
        const said = ctrl.signal.aborted ? null : await Promise.race([use(c.name, c.args), ended]);
        if (!said || ctrl.signal.aborted) return over();
        // A text cut in the middle of an emoji is not valid in a request.
        const content = said.content.map((p) => (p.type === "text" ? { ...p, text: wellFormed(p.text) } : p));
        answers.push({ id: c.id, name: c.name, content, ...(said.isError ? { isError: true } : {}) });
      }
      turns.push({ role: "tools", answers });
      makeRoom(turns, { pictures: PICTURES, letters: lettersFor(choice.context) });
    }
    return { ok: false, error: `the model asked for tools ${TURNS_MAX} times without coming to an end` };
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", stop);
  }
};
