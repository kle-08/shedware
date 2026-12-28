// A model at work with tools of ours, for a provider that has no program to do it (issue #185, step 3): the model
// asks for a tool, the tool runs here, its answer goes back, until the model answers in words.
//
// It has the tools it is given and no others: there is no shell, no file and no network behind it but what a tool
// does itself. The Claude CLI does the same work in its cage, with the same tools over MCP; nothing about that
// changes here.
import type { ToolResult } from "../browser/page-tools.ts";
import { WENT_SILENT, converse } from "./llm.mjs";
import type { Work } from "./models.ts";

export type Toolset = {
  tools: { name: string; description: string; inputSchema: any }[];
  call: (name: string, args: any) => Promise<ToolResult>;
};
export type ToolAnswer = { id: string; name: string; content: ToolResult["content"]; isError?: boolean };
/** One entry of the conversation. `raw`: the model's own message, given back exactly as it came. */
export type Turn = { role: "user"; text: string } | { role: "assistant"; raw: any } | { role: "tools"; answers: ToolAnswer[] };

/** The most times the model may ask for tools: a run that goes round in circles ends. */
export const TURNS_MAX = 400;
/** Pictures and text of earlier answers are dropped when there are more than this, down to the second number: in
 *  steps, not one at a time, so that a provider that keeps the beginning of a conversation can go on doing so. */
const PICTURES = { most: 12, keep: 4 };
const LETTERS = { most: 400_000, keep: 200_000 };
const DROPPED = "[an earlier answer, left out to save room]";

const weigh = (content: ToolResult["content"]) => content.reduce((n, c) => n + (c.type === "text" ? c.text.length : 0), 0);

/** Drop what is old when the conversation has grown too large. The newest answers always stay. */
export const makeRoom = (turns: Turn[]): void => {
  const answers = turns.flatMap((t) => (t.role === "tools" ? t.answers : []));
  const pictures = answers.reduce((n, a) => n + a.content.filter((c) => c.type === "image").length, 0);
  if (pictures > PICTURES.most) {
    let left = PICTURES.keep;
    for (const a of [...answers].reverse())
      a.content = a.content.map((c) =>
        c.type !== "image" || left-- > 0 ? c : { type: "text" as const, text: "[an earlier picture, left out]" },
      );
  }
  if (answers.reduce((n, a) => n + weigh(a.content), 0) > LETTERS.most) {
    let left = LETTERS.keep;
    for (const [i, a] of [...answers].reverse().entries()) {
      left -= weigh(a.content);
      if (i > 0 && left < 0) a.content = [{ type: "text", text: DROPPED }];
    }
  }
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
  /** One answer of the model. (A tool may take longer: it can wait for the owner.) */
  idleMs: number;
  ask?: typeof converse;
}): Promise<{ ok: true; text: string } | { ok: false; error: string }> => {
  const turns: Turn[] = [{ role: "user", text: prompt }];
  const until = Date.now() + timeoutMs;
  for (let i = 0; i < TURNS_MAX; i++) {
    if (signal?.aborted) return { ok: false, error: "stopped" };
    if (Date.now() > until) return { ok: false, error: `timed out after ${Math.round(timeoutMs / 1000)}s` };
    const r = await ask({ work, turns, tools: toolset.tools, signal, timeoutMs: idleMs });
    if (signal?.aborted) return { ok: false, error: "stopped" };
    if (!r.ok) return { ok: false, error: r.silent ? `${WENT_SILENT} for ${Math.round(idleMs / 1000)}s` : r.error };
    if (!r.calls.length) return r.text.trim() ? { ok: true, text: r.text } : { ok: false, error: "the model gave no answer" };
    turns.push({ role: "assistant", raw: r.raw });
    const answers: ToolAnswer[] = [];
    // One after the other: they act on one page.
    for (const c of r.calls) {
      if (signal?.aborted) return { ok: false, error: "stopped" };
      const known = toolset.tools.some((t) => t.name === c.name);
      const said: ToolResult = !known
        ? {
            content: [
              {
                type: "text",
                text: `Error: there is no tool "${String(c.name).slice(0, 80)}". Use one of: ${toolset.tools.map((t) => t.name).join(", ")}.`,
              },
            ],
            isError: true,
          }
        : c.args === null
          ? { content: [{ type: "text", text: "Error: the arguments were not valid JSON. Call the tool again." }], isError: true }
          : await toolset.call(c.name, c.args).catch((e: any) => ({
              content: [{ type: "text" as const, text: `Error: ${String(e?.message || e).slice(0, 300)}` }],
              isError: true,
            }));
      answers.push({ id: c.id, name: c.name, content: said.content, ...(said.isError ? { isError: true } : {}) });
    }
    turns.push({ role: "tools", answers });
    makeRoom(turns);
  }
  return { ok: false, error: `the model asked for tools ${TURNS_MAX} times without coming to an end` };
};
