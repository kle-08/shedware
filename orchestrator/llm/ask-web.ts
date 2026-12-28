// A question that needs the web, asked of whichever provider does that kind of work (issue #185, step 3).
//
// The Claude CLI searches and reads pages itself, with those two tools alone and in the cage: its call does not
// change here. Any other provider is given what a search found (Tavily, with the owner's key), in one request and
// with no tool, so a page can tell it nothing that it could act on.
import { runClaudeOnce, type OnceOptions, type OnceResult } from "./claude-once.ts";
import { LONGEST_MS, quoted } from "./ask-files.ts";
import { complete, loadSecret } from "./llm.mjs";
import { type Work, searchesWeb } from "./models.ts";

export type Found = { title: string; url: string; content: string; raw: string };
/** What is answered when no search is set up: a caller tells this from a search that failed. */
export const NO_SEARCH = "no-tavily-key";
const SEARCH_MS = 60_000;

/** Search with Tavily. `pages`: with the text of the pages, not only the lines that match. */
export const searchTavily = async (
  query: string,
  { pages = false, results = 5 }: { pages?: boolean; results?: number } = {},
): Promise<{ ok: true; answer: string; found: Found[] } | { ok: false; error: string }> => {
  const key = loadSecret("TAVILY") || loadSecret("tavily") || loadSecret("TAVILY_API_KEY");
  if (!key) return { ok: false, error: NO_SEARCH };
  let data: any;
  try {
    const r = await fetch("https://api.tavily.com/search", {
      method: "POST",
      signal: AbortSignal.timeout(SEARCH_MS),
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        api_key: key,
        query,
        max_results: results,
        include_answer: true,
        search_depth: "basic",
        ...(pages ? { include_raw_content: true } : {}),
      }),
    });
    data = await r.json();
  } catch (e) {
    return { ok: false, error: "tavily request failed: " + String(e) };
  }
  const found = (Array.isArray(data?.results) ? data.results : []).map((s: any) => ({
    title: String(s?.title || s?.url || ""),
    url: String(s?.url || ""),
    content: String(s?.content || ""),
    raw: String(s?.raw_content || ""),
  }));
  const answer = typeof data?.answer === "string" ? data.answer.trim() : "";
  return found.length || answer ? { ok: true, answer, found } : { ok: false, error: "tavily: no results" };
};

/** The most of one page, and of all of them, that is sent. */
const PAGE_MAX = 40_000;
const PAGES_MAX = 120_000;

export type AskWebOptions = Pick<OnceOptions, "tag" | "prompt" | "tools" | "cwd" | "timeoutMs"> & {
  work: Work;
  /** What to search for when the model cannot search: it goes to the search service, so nothing of the owner's is in it. */
  query: string;
};

export const askWithWeb = async ({ query, ...call }: AskWebOptions): Promise<OnceResult> => {
  if (searchesWeb(call.work)) return runClaudeOnce(call);
  const s = await searchTavily(query, { pages: true });
  if (!s.ok) return s;
  let left = PAGES_MAX;
  const pages: string[] = [];
  for (const p of s.found) {
    const text = (p.raw || p.content).slice(0, Math.min(PAGE_MAX, left));
    if (!text) continue;
    left -= text.length;
    pages.push(quoted(p.url || p.title, text));
  }
  if (!pages.length) return { ok: false, error: "the search found no page with text" };
  const note =
    `You have no tools in this conversation: you cannot search or open a page. A search for ${JSON.stringify(query)} found the pages below. ` +
    `Go by them alone; when they do not hold what is asked for, say so as told above.`;
  return complete({
    work: call.work,
    prompt: `${call.prompt}\n\n${note}\n\n${pages.join("\n\n")}`,
    maxTokens: 0,
    timeoutMs: LONGEST_MS,
    idleMs: call.timeoutMs || 120000,
  });
};
