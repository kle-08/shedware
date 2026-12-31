// A question that needs the web, asked of whichever provider does that kind of work (issue #185, step 3).
//
// The Claude CLI searches and reads pages itself, with those two tools alone and in the cage: its call does not
// change here. Any other provider is given what a search found (Tavily, with the owner's key), in one request and
// with no tool, so a page can tell it nothing that it could act on.
import { runClaudeOnce, type OnceOptions, type OnceResult } from "./claude-once.ts";
import { quoted } from "./ask-files.ts";
import { complete, failureOf, loadSecret } from "./llm.mjs";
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
      headers: { "content-type": "application/json", authorization: `Bearer ${key}` },
      body: JSON.stringify({
        query,
        max_results: results,
        include_answer: true,
        search_depth: "basic",
        ...(pages ? { include_raw_content: true } : {}),
      }),
    });
    data = await r.json();
  } catch (e) {
    return { ok: false, error: "tavily request failed: " + failureOf(e) };
  }
  // A wrong key or a used-up plan is not "no results".
  const wrong = data?.detail?.error ?? data?.detail;
  if (wrong)
    return { ok: false, error: `the search service refused: ${(typeof wrong === "string" ? wrong : JSON.stringify(wrong)).slice(0, 200)}` };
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

/** Names of machines at home or in an office: no search service knows them, nor should it hear of them. */
const PRIVATE =
  /(^|\.)(local|localhost|lan|internal|intranet|intra|home|office|private|box|corp|localdomain|arpa|test|invalid|onion|ts\.net)$/i;
/** The names among these that the public web knows, plain: no port, no address in numbers. */
export const publicHosts = (hosts: string[]): string[] =>
  hosts
    .map((h) => h.trim().toLowerCase().replace(/:\d+$/, "").replace(/\.+$/, ""))
    .filter((h) => /^[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z][a-z0-9-]*$/.test(h) && !PRIVATE.test(h));

/** The name a found page is given in the prompt. Its address and its title are words of whoever made the page: the
 *  address is written as a browser would send it (no quote, no blank, no line end in it), the title without quotes and
 *  line ends, so that neither ends the line it stands in. */
const nameOf = (p: Found): string => {
  try {
    const u = new URL(p.url);
    // (An address with nothing after its host gets a stroke there: it is named as it came.)
    if (/^https?:$/.test(u.protocol)) return (u.href === `${p.url}/` ? p.url : u.href).slice(0, 300);
  } catch {
    /* no address: the title names it */
  }
  return (
    p.title
      .replace(/[\s"]+/g, " ")
      .trim()
      .slice(0, 120) || "a page"
  );
};

export type AskWebOptions = Pick<OnceOptions, "tag" | "prompt" | "tools" | "cwd" | "timeoutMs"> & {
  work: Work;
  /** What to search for when the model cannot search itself. It goes to the search service: nothing the owner wrote. */
  queries: string[];
};

export const askWithWeb = async ({ queries, ...call }: AskWebOptions): Promise<OnceResult> => {
  if (searchesWeb(call.work)) return runClaudeOnce(call);
  if (!queries.length) return { ok: false, error: "there is nothing to search for" };
  const searches = await Promise.all(queries.map((q) => searchTavily(q, { pages: true, results: queries.length > 1 ? 3 : 5 })));
  const failed = searches.find((s) => !s.ok);
  // The best page of each search first, then the second ones: none of them takes the room of the others.
  const lists = searches.map((s) => (s.ok ? s.found : []));
  const found: Found[] = [];
  for (let i = 0; i < 5; i++) for (const list of lists) if (list[i] && !found.some((f) => f.url === list[i].url)) found.push(list[i]);
  if (!found.length) return failed && !failed.ok ? failed : { ok: false, error: "the search found no page" };
  let left = PAGES_MAX;
  const pages: string[] = [];
  const leftOut: string[] = [];
  for (const p of found) {
    const text = p.raw || p.content;
    if (!text) continue;
    if (left < 500) {
      leftOut.push(nameOf(p));
      continue;
    }
    const max = Math.min(PAGE_MAX, left);
    // Of a page that is cut, the lines that matched the search are given as well: they may be further down.
    const lines = p.raw.length > max && p.content ? `${quoted(`the lines of ${nameOf(p)} that matched`, p.content, 4000)}\n\n` : "";
    pages.push(lines + quoted(nameOf(p), text, max));
    left -= Math.min(text.length, max);
  }
  if (!pages.length) return { ok: false, error: "the search found no page with text" };
  const note =
    `You have no tools in this conversation: you cannot search or open a page. A search found the pages below` +
    `${leftOut.length ? ` (and these, which are NOT given: ${leftOut.join(", ")})` : ""}. ` +
    `Go by them alone; when they do not hold what is asked for, say so as told above.`;
  // The caller waits for this one: its limit is for the whole call.
  const limit = call.timeoutMs || 120000;
  return complete({
    work: call.work,
    prompt: `${call.prompt}\n\n${note}\n\n${pages.join("\n\n")}`,
    maxTokens: 0,
    timeoutMs: limit,
    idleMs: limit,
  });
};
