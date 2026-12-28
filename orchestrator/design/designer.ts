// The designer: one tool-limited, jailed model call that returns the screens of a design draft.
// Moved out of builder.mjs verbatim (AUDIT.md Phase 4).
import { jsonObjectIn } from "../lib/json-file.ts";
import { log } from "../lib/log.ts";
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { askAboutFiles } from "../llm/ask-files.ts";
import { settings } from "../config/settings.ts";
import { langName as languageName, osLang } from "../i18n/i18n.mjs";
import { styleBlock } from "../master/owner-style.mjs";
import { designPromptFor } from "../prompts/design/prompts.ts";
import { loadR2, getBytes } from "../storage/r2.mjs";

/**
 * @param {{lang?:string, refImage?:{r2key:string,name?:string,mime?:string}|null, prior?:{screens,transitions,flow}|null}} [opts]
 *   refImage: a user-pasted UI reference — the designer SEES it (vision) and matches its look.
 *   prior: an existing draft to REFINE (live edit) — `spec` is then the feedback, not a fresh request.
 *   currentSource: path of an INSTALLED app's source — the designer reads it and designs the change ON TOP of
 *   the current UI (existing screens reproduced, `changed` = the new/changed screen ids).
 *   ownerStyle: the owner's standing app-style rules (owner-style.mjs), appended verbatim.
 * @returns {Promise<{ok:boolean, screens?:Array, transitions?:Object, start?:string, flow?:Array, changed?:string[], error?:string}>}
 */
/**
 * The clocks of a design's model call. No limit on the whole of it: a design is asked for by the owner, who is
 * waiting for it, and a big one on a slower model went past every limit set here (3 minutes, then 6). What ends
 * it is silence: the call prints a line for every chunk it writes, and one that prints nothing for
 * PAI_AGENT_IDLE_MS is stopped.
 */
export const designCallLimits = (): { timeoutMs: number; idleMs: number } => ({ timeoutMs: 0, idleMs: settings.num("PAI_AGENT_IDLE_MS") });

export const designDraft = async (
  spec: any,
  { lang = osLang(), refImage = null, prior = null, currentSource = "", ownerStyle = [] }: any = {},
) => {
  const langName = languageName(lang);
  // If a reference image is given, fetch it to a throwaway dir and let the designer Read it (vision).
  let dir = null,
    refNote = "",
    refFile = "";
  if (refImage && refImage.r2key) {
    try {
      const cfg = loadR2();
      const res = cfg && (await getBytes(cfg, refImage.r2key));
      if (res && res.ok) {
        dir = mkdtempSync(join(tmpdir(), "pai-dsg-"));
        const safe = `ref.${(refImage.mime || "").split("/")[1] || "png"}`;
        writeFileSync(join(dir, safe), res.bytes);
        refFile = safe;
        refNote = `\n\nREFERENCE: a UI image is in this folder as "${safe}". STUDY it with the Read tool and MATCH its layout, structure, spacing, color mood, and component style as closely as the medium allows — reproduce that look across the screens (adapt content to the app request).`;
      }
    } catch (e) {
      log.warn("design/designer", "could not fetch the reference image for the designer", e);
    }
  }
  // Change to an installed app (not a live edit of a draft): hand the designer the app's source to read.
  let current = null;
  if (currentSource && !(prior && Array.isArray(prior.screens) && prior.screens.length)) {
    try {
      const runtime = currentSource.endsWith(".rs") ? "rust" : "js";
      const file = runtime === "rust" ? "current-app.rs" : "current-app.js";
      if (!dir) dir = mkdtempSync(join(tmpdir(), "pai-dsg-"));
      writeFileSync(join(dir, file), readFileSync(currentSource));
      current = { file, runtime };
    } catch (e) {
      log.warn("design/designer", "could not hand the app's source to the designer", e);
    }
  }
  // The designer reads a reference image or the app's source only when one was put in its directory; with
  // nothing to read it gets NO tool at all. It always runs in the jail, in a throwaway directory.
  if (!dir) dir = mkdtempSync(join(tmpdir(), "pai-dsg-"));
  const prompt = designPromptFor(spec, { prior, current, langName }) + styleBlock(ownerStyle) + refNote;
  // The call's clocks: designCallLimits below.
  const r = await askAboutFiles({
    tag: "design",
    prompt,
    work: "design",
    tools: refNote || current ? ["Read"] : [],
    files: [...(refNote ? [refFile] : []), ...(current ? [current.file] : [])],
    optional: refNote ? [refFile] : [],
    cwd: dir,
    ...designCallLimits(),
  });
  try {
    rmSync(dir, { recursive: true, force: true });
  } catch {
    /* best effort: nothing to do if it is already gone */
  }
  if (!r.ok) return { ok: false, error: r.error, ...(r.code ? { code: r.code } : {}) };
  try {
    const draft = jsonObjectIn(r.text);
    if (!draft) return { ok: false, error: "no JSON in design output" };
    if (!Array.isArray(draft.screens) || !draft.screens.length) return { ok: false, error: "design has no screens" };
    const ids = new Set(draft.screens.map((x: any) => x.id));
    const changed = Array.isArray(draft.changed) ? draft.changed.map(String).filter((id: any) => ids.has(id)) : null;
    return {
      ok: true,
      screens: draft.screens,
      transitions: draft.transitions || {},
      start: draft.start || draft.screens[0].id,
      flow: Array.isArray(draft.flow) ? draft.flow : [],
      ...(current || changed ? { changed: changed || [] } : {}),
    };
  } catch (e: any) {
    return { ok: false, error: "bad design output: " + String((e && e.message) || e) };
  }
};
