// Data-lifecycle M1: the master entity read/write PRIMITIVE. Given the types an edit may write (with their
// declared shapes, docs/data-contracts.md), the records it may touch or point at, and an instruction, an
// isolated model call returns entity OPS (create/patch/archive). The server checks each op against the
// declaration, swaps labels for ids, and commits. This one primitive powers both "migrate data
// between apps" and "author/edit an app's data for me" — the OS data stays usable as apps come and go.
// No tools/keys. Prompt is English (community); user-facing CONTENT is written in the configured language.
import { langName as languageName, osLang } from "../i18n/i18n.mjs";
import { settings } from "../config/settings.ts";
import { complete } from "../llm/llm.mjs";
import { editPrompt } from "../prompts/master/data-edit.ts";

/**
 * @returns {Promise<{ok:boolean, ops?:Array<{kind,id?,data}>, error?:string}>}
 */
export const editEntityData = async ({
  targets,
  contract = "",
  existing = [],
  instruction,
  from = null,
  sourceItems = [],
  lang = osLang(),
  fileText = "",
}) => {
  const langName = languageName(lang);
  const r = await complete({
    prompt: editPrompt({ targets, contract, existing, from, sourceItems, instruction, langName, fileText }),
    model: settings.str("PAI_AGENT_MODEL"),
    json: true,
    maxTokens: 8192,
    timeoutMs: 120000,
  });
  if (!r.ok) return { ok: false, error: r.error };
  try {
    const m = String(r.text || "").match(/\[[\s\S]*\]/);
    if (!m) return { ok: false, error: "no JSON ops in output" };
    const ops = JSON.parse(m[0]);
    if (!Array.isArray(ops)) return { ok: false, error: "ops not an array" };
    return { ok: true, ops };
  } catch (e) {
    return { ok: false, error: "bad ops output: " + String((e && e.message) || e) };
  }
};
