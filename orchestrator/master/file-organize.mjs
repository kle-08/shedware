// Data-lifecycle M4: the master FILE-ORGANIZER. The shared folder (📁 = `file` entities) is a flat pile
// with per-file name + AI content-summary but no structure — it trends toward "soup". Given the file
// catalog (name/mime/size/summary/tags) + an optional instruction, an isolated `claude -p` proposes a
// FOLDER for each file (grouping by topic/kind) and flags likely duplicates. The server then patches a
// `folder` field onto each file entity; the 📁 browser renders the groups. Non-destructive: duplicates are
// REPORTED, never auto-deleted (file deletion is device-signed). Prompt English; folder names in the
// configured language. No tools/keys — same isolation as data-edit.mjs.
import { jsonObjectIn } from "../lib/json-file.ts";
import { langName as languageName, osLang } from "../i18n/i18n.mjs";
import { settings } from "../config/settings.ts";
import { complete } from "../llm/llm.mjs";
import { organizePrompt } from "../prompts/master/file-organize.ts";

/**
 * @returns {Promise<{ok:boolean, assignments?:Array<{id,folder}>, duplicates?:string[][], error?:string}>}
 */
export const organizeFiles = async ({ files = [], instruction = "", lang = osLang() }) => {
  if (!files.length) return { ok: true, assignments: [], duplicates: [] };
  const langName = languageName(lang);
  const r = await complete({
    prompt: organizePrompt(files, instruction, langName),
    model: settings.str("PAI_AGENT_MODEL"),
    json: true,
    maxTokens: 8192,
    timeoutMs: 120000,
  });
  if (!r.ok) return { ok: false, error: r.error };
  try {
    const obj = jsonObjectIn(r.text);
    if (!obj) return { ok: false, error: "no JSON object in output" };
    const assignments = Array.isArray(obj.assignments) ? obj.assignments.filter((a) => a && a.id && a.folder) : [];
    const duplicates = Array.isArray(obj.duplicates) ? obj.duplicates.filter((g) => Array.isArray(g) && g.length > 1) : [];
    return { ok: true, assignments, duplicates };
  } catch (e) {
    return { ok: false, error: "bad organize output: " + String((e && e.message) || e) };
  }
};
