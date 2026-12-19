// Master research (web lookup for the OS brain). The master is deliberately net-blind; this is the ONE
// mediated channel that lets it look things up — never a raw pipe. Anti-injection = 3 layers:
//   L1  The READER below is a ZERO-AUTHORITY agent: its ONLY tool is WebSearch — no file/data/net-mutation
//       or any OS tool — and it runs in the cage with an empty folder. A prompt injected via web content can,
//       at worst, make the summary wrong; it cannot touch the OS.
//   L2  The caller (master) later sees ONLY the clean summary this returns, as untrusted DATA — never raw
//       attacker-controlled web HTML.
//   L3  Dangerous follow-up actions still need the owner's device signature (unchanged, lives elsewhere).
// Provider is pluggable (like ai.mjs): claude-native now (quick, no new key) → Tavily later (config swap).
// NOTE: claude-native has the reader model ingest the web directly, so the isolation leans on "the reader has
// no authority" + model resistance + L3, rather than pre-cleaned snippets. Fine for the owner's own test
// queries; the shipping posture is Tavily (snippets → tighter L1/L2). See the media roadmap memory.
import { langName as languageName, osLang } from "../i18n/i18n.mjs";
import { settings } from "../config/settings.ts";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { mkdtempSync, rmSync } from "node:fs";
import { runClaudeOnce } from "../llm/claude-once.ts";
import { complete, loadSecret, resolveOsProvider } from "../llm/llm.mjs";
import { makeT } from "../i18n/i18n.mjs";
import { MESSAGES } from "../i18n/messages/core.mjs";
import { readerPrompt } from "../prompts/master/research.ts";
import { summaryPrompt } from "../prompts/master/research.ts";

const t = makeT(MESSAGES);

/** L1 reader: claude -p whose ONLY tool is WebSearch, made like every other one-shot model call
 *  (llm/claude-once.ts): given that tool and nothing else, lean, and inside the cage with an empty folder. It
 *  used to spawn the CLI itself, OUTSIDE the cage — safe only while the tool restriction held (a setting, since
 *  removed, took it away: then it could read and write the owner's files and run commands, on a web-fed prompt).
 *  @returns {Promise<{ok, summary?, sources?, error?}>} */
const claudeNativeResearch = async ({ query, langName }) => {
  const dir = mkdtempSync(join(tmpdir(), "pai-research-"));
  let r;
  try {
    r = await runClaudeOnce({
      tag: "research",
      prompt: readerPrompt(query, langName),
      model: settings.str("PAI_RESEARCH_MODEL"),
      tools: ["WebSearch"],
      cwd: dir,
      timeoutMs: 180000,
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  if (!r.ok) return { ok: false, error: r.error };
  const text = String(r.text || "").trim();
  if (!text) return { ok: false, error: "no result from reader" };
  // Reader is asked for a JSON {summary, sources}. Extract it robustly; fall back to raw text as the
  // summary (no cards) if it didn't comply, so research still answers.
  const m = text.match(/\{[\s\S]*\}/);
  if (m) {
    try {
      const obj = JSON.parse(m[0]);
      if (obj && typeof obj.summary === "string" && obj.summary.trim()) {
        const sources = Array.isArray(obj.sources)
          ? obj.sources
              .filter((s) => s && s.url)
              .map((s) => ({
                title: String(s.title || s.url).slice(0, 120),
                url: String(s.url).slice(0, 500),
                note: String(s.note || "").slice(0, 80),
              }))
              .slice(0, 4)
          : [];
        return { ok: true, summary: obj.summary.trim(), sources };
      }
    } catch {
      /* not there or not valid JSON: keep the default */
    }
  }
  return { ok: true, summary: text, sources: [] };
};

// Tavily reader: fetch clean snippets from the Tavily API (key from vault), then summarize them with the
// TOOL-LESS completion layer. Keeps the anti-injection posture: snippets are untrusted DATA fed to a
// zero-authority completion (not a web-browsing agent). @returns {Promise<{ok, summary?, sources?, error?}>}
const tavilyResearch = async ({ query, langName }) => {
  const key = loadSecret("TAVILY") || loadSecret("tavily") || loadSecret("TAVILY_API_KEY");
  if (!key) return { ok: false, error: "no-tavily-key" };
  let data;
  try {
    const r = await fetch("https://api.tavily.com/search", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ api_key: key, query, max_results: 5, include_answer: true, search_depth: "basic" }),
    });
    data = await r.json();
  } catch (e) {
    return { ok: false, error: "tavily request failed: " + String(e) };
  }
  const results = Array.isArray(data?.results) ? data.results : [];
  if (!results.length && !data?.answer) return { ok: false, error: "tavily: no results" };
  const sources = results
    .slice(0, 4)
    .map((s) => ({ title: String(s.title || s.url).slice(0, 120), url: String(s.url || "").slice(0, 500), note: "" }));
  const snippets = results
    .map((s, i) => `[${i + 1}] ${s.title || ""}\n${s.url || ""}\n${String(s.content || "").slice(0, 800)}`)
    .join("\n\n");
  const sumPrompt = summaryPrompt(query, snippets, langName);
  const r = await complete({ prompt: sumPrompt, maxTokens: 1024, timeoutMs: 60000 });
  const summary =
    r.ok && String(r.text || "").trim()
      ? r.text.trim()
      : typeof data.answer === "string" && data.answer.trim()
        ? data.answer.trim()
        : snippets.slice(0, 1500);
  return { ok: true, summary, sources };
};

/**
 * Research a query via the configured provider. Resolution:
 *   PAI_RESEARCH_PROVIDER forces it ("claude-native" | "tavily").
 *   Else AUTO: on claude-cli brain → claude-native (WebSearch, no new key); off-claude → Tavily if a key
 *   is configured, otherwise DEGRADE gracefully (the master tells the user it can't look things up).
 * @returns {Promise<{ok, summary?, error?}>}
 */
export const researchWeb = async ({ query, lang = osLang() }) => {
  const q = String(query || "").trim();
  if (!q) return { ok: false, error: "empty query" };
  const langName = languageName(lang);
  const forced = settings.str("PAI_RESEARCH_PROVIDER");
  if (forced === "claude-native") return claudeNativeResearch({ query: q, langName });
  if (forced === "tavily") {
    const r = await tavilyResearch({ query: q, langName });
    return r.error === "no-tavily-key" ? { ok: false, error: t("research.tavilyMissing") } : r;
  }
  // AUTO. claude-cli brain → the built-in WebSearch reader (unchanged for the default install).
  if ((resolveOsProvider().provider || "claude-cli") === "claude-cli") return claudeNativeResearch({ query: q, langName });
  // Off-claude brain: Tavily if set up, else degrade (don't block — the master just can't answer from the web).
  const r = await tavilyResearch({ query: q, langName });
  return r.error === "no-tavily-key" ? { ok: false, error: t("research.searchMissing") } : r;
};
