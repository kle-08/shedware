// Export engine: render HTML → PDF (headless chrome, bwrap-isolated) and save it as a user `file`
// entity (shows in 📁, downloadable via /file/blob). The PDF bytes go to R2; the entity holds only
// metadata (so the 64KB entity cap never bites). Optional 1-page check. The shell/master hands HTML
// in; this is the "produce a document" output bridge. Render runs with the NETWORK CUT (local file).
import { settings } from "../config/settings.ts";
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { sandboxRun, sandboxReady } from "../build/sandbox.mjs";
import { complete } from "../llm/llm.mjs";
import { makeT } from "../i18n/i18n.mjs";
import { MESSAGES } from "../i18n/messages/core.mjs";
import { entityHtmlPrompt } from "../prompts/files/prompts.ts";

const t = makeT(MESSAGES);

const RENDER_MS = settings.num("PAI_EXPORT_MS");

/** Page count: pdfinfo if present, else count page objects (rough fallback). */
const pageCount = (pdfPath, bytes) => {
  try {
    const r = spawnSync("pdfinfo", [pdfPath], { encoding: "utf8" });
    if (r.status === 0) {
      const m = r.stdout.match(/Pages:\s*(\d+)/);
      if (m) return Number(m[1]);
    }
  } catch {
    /* pdfinfo is not installed: the page count stays unknown */
  }
  const m = bytes.toString("latin1").match(/\/Type\s*\/Page[^s]/g);
  return m ? m.length : 1;
};

/** Render an HTML string to PDF bytes with headless chrome inside the bwrap sandbox (net cut). */
export const renderHtmlToPdf = async (html) => {
  if (!sandboxReady()) return { ok: false, error: t("export.sandboxMissing") };
  const dir = mkdtempSync(join(tmpdir(), "pai-pdf-"));
  try {
    writeFileSync(join(dir, "index.html"), String(html || ""));
    const r = await sandboxRun(
      "google-chrome",
      [
        "--headless=new",
        "--no-sandbox",
        "--disable-gpu",
        "--user-data-dir=./prof",
        "--no-pdf-header-footer",
        "--print-to-pdf=./out.pdf",
        "index.html",
      ],
      { dir, net: false, timeoutMs: RENDER_MS },
    );
    let bytes;
    try {
      bytes = readFileSync(join(dir, "out.pdf"));
    } catch {
      return { ok: false, error: t("export.renderFailed", { detail: String(r.err || "").slice(-200) }) };
    }
    if (!bytes.length) return { ok: false, error: t("export.emptyPdf") };
    return { ok: true, bytes, pages: pageCount(join(dir, "out.pdf"), bytes) };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};

/**
 * Render HTML → PDF → save as a user `file` entity. Deps injected (render mockable in tests).
 * @returns {Promise<{ok, file_id?, name?, pages?, size?, error?}>}
 */
export const exportHtmlAsFile = async ({
  entities,
  grants,
  cfg,
  put,
  ulid,
  html,
  name = "export.pdf",
  onePage = false,
  render = renderHtmlToPdf,
}) => {
  const r = await render(html);
  if (!r.ok) return { ok: false, error: r.error };
  if (onePage && r.pages > 1) return { ok: false, error: t("export.tooLong", { pages: r.pages }) };
  const id = "ent_" + ulid();
  const r2key = `uploads/${id}`;
  const pr = await put(cfg, r2key, r.bytes);
  if (!pr.ok) return { ok: false, error: t("file.saveFailed", { status: pr.status || "?" }) };
  const safe = /\.pdf$/i.test(name) ? name : `${name}.pdf`;
  entities.commit({
    actor: "owner",
    grants,
    ops: [{ kind: "create", type: "file", id, data: { name: safe, mime: "application/pdf", size: r.bytes.length, r2key } }],
  });
  return { ok: true, file_id: id, name: safe, pages: r.pages, size: r.bytes.length };
};

// ── Render a DATA entity (e.g. a `resume` edited in an app) to PDF. The agent WRITES the HTML
//    (its strength: design a clean template from the data); the HOST renders it with the proven
//    chrome flags (no agent chrome-flag guessing). Reads the CURRENT entity, so it reflects edits.

/** Completion layer (default claude-cli), no tools, returns raw text (the HTML). maxTokens high — a
 *  full HTML document is long. Tool-less → nothing to touch, no sandbox needed. */
const runClaudeText = async (prompt) => {
  const r = await complete({ prompt, model: settings.str("PAI_AGENT_MODEL"), maxTokens: 8192, timeoutMs: 120000 });
  if (!r.ok) throw new Error(r.error);
  return r.text;
};

/** Pull an <html>…</html> (or <!doctype…) block out of model text; fall back to the whole text. */
const extractHtml = (text) => {
  const m = String(text || "").match(/<!doctype[\s\S]*<\/html>|<html[\s\S]*<\/html>/i);
  return m ? m[0] : String(text || "");
};

/** Author: ask the model to turn entity data into a self-contained 1-page HTML. Injectable for tests. */
export const authorHtmlWithClaude = async ({ data, instruction, run = runClaudeText }) => {
  const prompt = entityHtmlPrompt(data, instruction);
  const text = await run(prompt);
  const html = extractHtml(text);
  return html && /<\/html>/i.test(html) ? { ok: true, html } : { ok: false, error: t("export.badHtml") };
};

/**
 * Render the latest entity of `type` (or a given id) → 1-page PDF → user file entity. Reflects edits
 * made in an app (reads the entity now). Deps injected so tests mock the author + render.
 * @returns {Promise<{ok, file_id?, name?, pages?, error?}>}
 */
export const exportEntityPdf = async ({
  entities,
  grants,
  cfg,
  put,
  ulid,
  type,
  id,
  name,
  instruction,
  onePage = true,
  author = authorHtmlWithClaude,
  render = renderHtmlToPdf,
}) => {
  let ent = null;
  if (id) ent = entities.get({ id, grants }).entity;
  else ent = (entities.query({ filter: { type, limit: 1 }, grants }).items || [])[0] || null;
  if (!ent) return { ok: false, error: t("export.noData", { what: id || type }) };
  const a = await author({ data: ent.data, instruction });
  if (!a.ok) return { ok: false, error: a.error };
  return exportHtmlAsFile({ entities, grants, cfg, put, ulid, html: a.html, name: name || `${type || "export"}.pdf`, onePage, render });
};
