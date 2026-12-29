// Master AI (MA1): the OS brain. One `claude -p` call per user utterance, with NO
// tools (cannot read files/keys), returning a structured plan {reply, actions[]}.
// Pictures the owner attached to the message are shown to it inside the message (files/shown-pictures.ts).
// It only DECIDES; the deterministic dispatcher (server) executes via the normal
// pipeline, where signing/approval/capability stay hard-coded. See docs/chat-turn.md.
import { log } from "../lib/log.ts";
import { buildMasterPrompt, masterPromptParts } from "../prompts/master/build.ts";
import { validateActions, validateContext } from "./tools/registry.ts";
import { complete } from "../llm/llm.mjs";
import { modelStatus } from "../llm/model-status.ts";
import { makeT, osLang } from "../i18n/i18n.mjs";
import { MESSAGES } from "../i18n/messages/core.mjs";

const t = makeT(MESSAGES);

/** Run the master model via the pluggable completion layer (default claude-cli, no tools, JSON output).
 * Resolves to the raw assistant text (the plan JSON string) or throws on failure/timeout. */
const runMaster = async ({ system, user }, images = []) => {
  // Retry once: the provider occasionally fails transiently (a claude -p that exits non-zero with no
  // output, or a one-off timeout). A single retry turns most of those into a normal reply instead of the
  // owner-facing "chưa hiểu" fallback. The first failure's reason is logged so a persistent cause stays visible.
  let last = "";
  let code = "";
  for (let attempt = 1; attempt <= 2; attempt++) {
    const r = await complete({
      prompt: user,
      system,
      work: "chat",
      json: true,
      maxTokens: 4096,
      timeoutMs: 90000,
      images,
    });
    if (r.ok) return r.text;
    last = r.error;
    code = r.code || "";
    if (attempt === 1) log.warn("master", `provider failed (attempt 1/2): ${r.error} — retrying`);
  }
  // Its code (timed_out, went_silent: lib/fail.ts) goes with it: failureReply decides on that first.
  throw Object.assign(new Error(`master failed: ${last}`), code ? { code } : {});
};

/**
 * What to tell the owner when the model could not be called at all. "I didn't understand" sends them to
 * rephrase a message that was never read: on the first VM install an expired sign-in answered every message
 * that way (AUDIT.md B66). The OS's own codes decide first (timed_out, went_silent: lib/fail.ts); the rest is an
 * outside error, the model CLI's or the provider's words, read in this one place (issue #140).
 * @param {string} error what the model call failed with
 * @param {string} lang
 * @param {string} [code] the call's code, when the OS gave one
 * @returns {string}
 */
export const failureReply = (error, lang, code = "") => {
  if (code === "timed_out" || code === "went_silent") return t("master.modelBusy", undefined, lang);
  const e = String(error || "");
  // error-text-ok-begin: the model CLI's and the providers' own words
  if (/authenticat|oauth|not logged in|log ?in|sign ?in|unauthori[sz]ed|invalid.{0,12}api.?key|\b401\b|\b403\b/i.test(e))
    return t("master.modelSignIn", undefined, lang);
  if (/timeout|timed out|overloaded|rate.?limit|\b429\b|\b529\b/i.test(e)) return t("master.modelBusy", undefined, lang);
  // error-text-ok-end
  return t("master.modelFailed", undefined, lang);
};

/** The master's prompt for one turn. The text lives in prompts/master/, one file per section. */
export const promptFor = (ctx) => buildMasterPrompt(ctx);

/**
 * The first complete JSON object in a text: from the first "{" to the "}" that closes it (braces inside
 * strings do not count). Text after it is ignored.
 * @param {string} text
 * @returns {string|null}
 */
const firstJsonObject = (text) => {
  const start = text.indexOf("{");
  if (start < 0) return null;
  let depth = 0,
    inStr = false,
    esc = false;
  for (let i = start; i < text.length; i++) {
    const c = text[i];
    if (inStr) {
      if (esc) esc = false;
      else if (c === "\\") esc = true;
      else if (c === '"') inStr = false;
      continue;
    }
    if (c === '"') inStr = true;
    else if (c === "{") depth++;
    else if (c === "}" && --depth === 0) return text.slice(start, i + 1);
  }
  return null;
};

/**
 * The plan in the model's text. The model is told to write one JSON object; in practice it sometimes adds
 * text after it, and on a pure answer it sometimes writes the answer as plain text with no object at all.
 * Both are read as what they mean instead of becoming "didn't understand".
 * @param {string} text
 * @returns {{reply?:string, actions?:Array}|null}
 */
export const parsePlan = (text) => {
  const raw = String(text || "").trim();
  if (!raw) {
    log.error("master", "empty model output");
    return null;
  }
  const candidates = [firstJsonObject(raw), (raw.match(/\{[\s\S]*\}/) || [])[0]].filter(Boolean);
  for (const c of candidates) {
    try {
      const p = JSON.parse(c);
      if (p && typeof p === "object" && !Array.isArray(p)) return p;
    } catch {
      /* try the next reading */
    }
  }
  if (/^(```(json)?\s*)?\{\s*"/.test(raw)) {
    // Starts like the envelope but does not parse: usually a TRUNCATED response (plan exceeded maxTokens).
    // Log the tail so the cause is visible instead of silently becoming "didn't understand".
    log.error("master", `plan JSON parse failed; len=${raw.length}, tail: …${raw.slice(-160)}`);
    return null;
  }
  // No envelope: the text IS the answer. Show it, with no actions.
  log.warn("master", `plain-text answer instead of the JSON envelope (len=${raw.length})`);
  return { reply: raw.replace(/^```\w*\n?|```$/g, "").trim(), actions: [] };
};

/**
 * Validate a plan against the tool whitelist and the known app ids. Drops
 * malformed actions (never throws on bad model output).
 * @returns {{reply:string, actions:Array}}
 */
export const validatePlan = (plan, context) => {
  const reply = typeof plan?.reply === "string" ? plan.reply : "";
  const raw = Array.isArray(plan?.actions) ? plan.actions : [];
  return { reply, actions: validateActions(raw, validateContext(context)) };
};

/**
 * Turn a user utterance into a validated plan. Context (apps/openApp) comes from
 * the caller (loaded from the DB). On any model/parse failure, returns a safe
 * answer-only plan so the OS degrades to a plain sentence rather than crashing: why the model could not be
 * reached, or "didn't understand" when it answered with nothing usable.
 * `model` is there only when no model is set up (llm/model-status.ts).
 * @returns {Promise<{reply:string, actions:Array, model?:import("../llm/model-status.ts").ModelStatus}>}
 */
export const planActions = async ({
  apps = [],
  openApp = null,
  message = "",
  recent = [],
  facts = [],
  appStyle = [],
  connectors = [],
  files = [],
  layout = [],
  windows = [],
  chatPlace = "",
  trash = [],
  building = [],
  awaiting = [],
  notifications = [],
  notifyTiming = null,
  tasks = [],
  attached = null,
  services = [],
  buckets = [],
  diagnostics = null,
  lang = osLang(),
  region = "",
  now = "",
  designOpen = null,
  designs = [],
  browserTasks = [],
  extraContext = "",
  images = [],
}) => {
  const attachedId = (Array.isArray(attached) ? attached[0]?.id : attached?.id) || null;
  // Why the last call gave no plan, when the model itself could not be reached (not when its text was unusable).
  let callError = "";
  let callCode = "";
  const ask = async (extra) => {
    callError = "";
    try {
      return parsePlan(
        await runMaster(
          masterPromptParts({
            apps,
            openApp,
            message,
            recent,
            facts,
            appStyle,
            connectors,
            files,
            layout,
            windows,
            chatPlace,
            trash,
            building,
            awaiting,
            notifications,
            notifyTiming,
            tasks,
            attached,
            services,
            buckets,
            diagnostics,
            lang,
            region,
            now,
            designOpen,
            designs,
            browserTasks,
            extra,
          }),
          images,
        ),
      );
    } catch (e) {
      // Surface WHY the master call failed (timeout / rate-limit / spawn) instead of silently returning the
      // "chưa hiểu" fallback — this is the only place that error was visible.
      log.error("master", "call failed", e);
      callError = String((e && e.message) || e) || "failed";
      callCode = (e && e.code) || "";
      return null;
    }
  };

  // extraContext seeds the FIRST planning pass — used e.g. to feed back web-research findings for a follow-up
  // answer (the master re-plans with the findings injected).
  const plan = await ask(extraContext || "");
  if (!plan && !callError) return { reply: t("master.notUnderstood", undefined, lang), actions: [] };
  if (!plan) {
    // No model set up at all is told apart by asking, not by the error's text; the shell then shows what to do.
    const model = await modelStatus();
    if (!model.ready) return { reply: t("master.noModel." + model.reason, undefined, lang), actions: [], model };
    return { reply: failureReply(callError, lang, callCode), actions: [] };
  }
  let v = validatePlan(plan, { apps, openApp, attachedId, trash, services, designOpen, designs, notifications, tasks });

  // "actions" may never be empty: when the master only talks, it says so with {"tool":"answer"}. An EMPTY
  // list is therefore a mistake — an action that was forgotten, or one that failed its check and was dropped —
  // and is worth one more ask. (Before, an empty list was also the normal way to "just reply", so this second
  // call ran on every question and every clarification.) The nudge is ADDED to what the first call was given:
  // a re-plan after web research must still see the findings.
  if (v.actions.length === 0) {
    const dropped = Array.isArray(plan.actions) && plan.actions.length > 0;
    const nudge = dropped
      ? `Your previous answer had reply "${v.reply}", but its action(s) were not valid (an unknown tool, a missing ` +
        `or malformed field, or an id that does not exist in the OS STATE) and were dropped. Answer again with a ` +
        `correct action — or, if nothing can be done, say so plainly and emit only {"tool":"answer"}.`
      : `Your previous answer had reply "${v.reply}" but an empty "actions". If that reply says you ARE ` +
        `creating/modifying/fixing/opening something now, return that action. If you were only answering, asking ` +
        `or proposing, return exactly {"tool":"answer"}. If the reply CLAIMS something none of your tools can do, ` +
        `correct it: say plainly you can't do that yet, with {"tool":"answer"}.`;
    const plan2 = await ask([extraContext, nudge].filter(Boolean).join("\n\n"));
    if (plan2) {
      const v2 = validatePlan(plan2, { apps, openApp, attachedId, trash, services, designOpen, designs, notifications, tasks });
      if (v2.actions.length > 0) v = { reply: v2.reply || v.reply, actions: v2.actions };
    }
  }

  if (!v.reply) v.reply = t(v.actions.length ? "master.working" : "master.unclear", undefined, lang);
  return v;
};
