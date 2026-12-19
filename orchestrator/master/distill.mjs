// Distill memory: a nightly job condenses raw history (utterances + activity) into durable `note`
// entities — beyond the 30-turn window + manual remember. Keeps the thesis: a tool-less `claude -p`
// PROPOSES memory ops (JSON); `applyMemoryOps` (deterministic) commits them. Storage = note entities
// (inspectable/editable), tagged source:"distill" so the distiller only ever CHANGES its own notes. It is shown
// the ones the owner remembered by hand (so it does not duplicate them) but cannot edit or remove them — the
// code used to allow that, against this header (AUDIT.md B32). See docs/distill-memory.md.
import { jsonObjectIn } from "../lib/json-file.ts";
import { settings } from "../config/settings.ts";
import { osLang } from "../i18n/i18n.mjs";

/** The stored key of a note with no particular topic. The shell shows it as its "general" label; older
 *  distilled notes carry "general", which the shell treats the same. */
export const DEFAULT_TOPIC = "chung"; // i18n-ok: a stored key shared with the shell, not a label
import { complete } from "../llm/llm.mjs";
import { distillPrompt } from "../prompts/master/distill.ts";

const MAX_FACT = 2000; // a distilled fact is a short sentence, not a document

/** Run the completion layer (default claude-cli, no tools, JSON out) and return the assistant text. */
const runClaudeJson = async (prompt) => {
  // Light task (condense history into short notes) — cheap tier, not the master model.
  const r = await complete({ prompt, model: settings.str("PAI_LIGHT_MODEL"), json: true, maxTokens: 4096, timeoutMs: 120000 });
  if (!r.ok) throw new Error(`distill failed: ${r.error}`);
  return r.text;
};

/** Pull the first {...} JSON object out of model text. */
const parseOps = (text) => {
  const o = jsonObjectIn(text);
  return o ? (Array.isArray(o.ops) ? o.ops : []) : null;
};

/**
 * Ask the model for memory ops. `run` is injectable (tests pass a mock). Returns {ops}.
 * @param {{current:Array<{id,topic,text,own?:boolean}>, raw:string[], cap?:number, lang?:string, run?:function}} a
 */
export const distillMemory = async ({ current = [], raw = [], cap = 40, lang = osLang(), run = runClaudeJson }) => {
  if (!raw.length) return { ops: [] };
  const text = await run(distillPrompt({ current, raw, cap, lang, defaultTopic: DEFAULT_TOPIC }));
  const ops = parseOps(text);
  return { ops: Array.isArray(ops) ? ops : [] };
};

/**
 * Apply memory ops deterministically; validates kind + text. The 64KB entity cap in entities.commit is the
 * backstop. `by` says who is asking:
 *   "distill" (default) — the nightly distiller: it may add, and update/remove only notes it wrote itself;
 *   "owner"             — the owner in Settings: may edit and remove any memory note; what they add is theirs
 *                         (source "remember"), so the distiller will not rewrite it later.
 * @param {{by?: "distill"|"owner"}} [opts]
 * @returns {{added:number, updated:number, removed:number, skipped:number}}
 */
export const applyMemoryOps = (entities, grants, ops, { by = "distill" } = {}) => {
  const sum = { added: 0, updated: 0, removed: 0, skipped: 0 };
  const okText = (t) => typeof t === "string" && t.trim() && t.length <= MAX_FACT;
  // OS memory = `note` entities the owner should see/manage: distilled facts AND chat "remember" notes.
  // (App data uses its own entity types, so this never touches an app's notes.)
  const ownsDistillNote = (id) => {
    const e = entities.get({ id, grants }).entity;
    if (!e || e.type !== "note") return false;
    return e.data?.source === "distill" || (by === "owner" && e.data?.source === "remember");
  };
  const actor = by === "owner" ? "owner" : "distill";
  for (const op of Array.isArray(ops) ? ops : []) {
    if (!op || typeof op !== "object") {
      sum.skipped++;
      continue;
    }
    if (op.op === "add" && okText(op.text)) {
      const r = entities.commit({
        actor,
        grants,
        ops: [
          {
            kind: "create",
            type: "note",
            data: { text: op.text.trim(), topic: op.topic || DEFAULT_TOPIC, source: by === "owner" ? "remember" : "distill" },
          },
        ],
      });
      r.ok ? sum.added++ : sum.skipped++;
    } else if (op.op === "update" && typeof op.id === "string" && okText(op.text) && ownsDistillNote(op.id)) {
      const r = entities.commit({
        actor,
        grants,
        ops: [{ kind: "patch", id: op.id, patch: { text: op.text.trim(), topic: op.topic || DEFAULT_TOPIC } }],
      });
      r.ok ? sum.updated++ : sum.skipped++;
    } else if (op.op === "remove" && typeof op.id === "string" && ownsDistillNote(op.id)) {
      const r = entities.commit({ actor, grants, ops: [{ kind: "archive", id: op.id }] });
      r.ok ? sum.removed++ : sum.skipped++;
    } else {
      sum.skipped++;
    }
  }
  return sum;
};

/** The OS's memory notes: distilled facts and the ones the owner remembered. `own` = written by the distiller. */
export const currentMemory = (entities, grants, limit = 200) =>
  (entities.query({ filter: { type: "note", limit }, grants }).items || [])
    .filter((e) => e.data?.source === "distill" || e.data?.source === "remember")
    .map((e) => ({ id: e.id, topic: e.data.topic || DEFAULT_TOPIC, text: e.data.text, own: e.data.source === "distill" }));
