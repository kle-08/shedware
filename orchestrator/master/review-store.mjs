// Last review_app verdict per app, kept IN FULL. The activity feed only carries a clipped one-liner, and the
// master reads chat/activity lines clipped to 200 chars — so the complete issue list lives here: it is posted
// to chat when the review finishes (reviewMessage) and handed to the master verbatim (reviewForMaster), so
// "fix those issues" carries every issue down to the builder.
import { writeJsonAtomic } from "../lib/json-file.ts";
import { log } from "../lib/log.ts";
import { readFileSync, writeFileSync, existsSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { makeT, osLang } from "../i18n/i18n.mjs";
import { MESSAGES } from "../i18n/messages/core.mjs";

const t = makeT(MESSAGES);

/**
 * @typedef {Object} Review
 * @property {string} app_id
 * @property {string} name
 * @property {string} version app version that was reviewed
 * @property {string} ts ISO time
 * @property {boolean} ok false = the review itself failed (no screenshot…)
 * @property {boolean} good
 * @property {string[]} issues
 * @property {string} [error]
 */

/** @param {string} file */
export const createReviewStore = (file) => {
  const load = () => {
    try {
      return existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) || {} : {};
    } catch {
      return {};
    }
  };
  const save = (all) => {
    try {
      mkdirSync(dirname(file), { recursive: true });
      writeJsonAtomic(file, all, { indent: 2 });
    } catch (e) {
      log.warn("master/review-store", "mkdirSync failed", e);
    }
  };
  return {
    /**
     * @param {{ok:boolean, app_id:string, name?:string, good?:boolean, issues?:string[], error?:string}} v reviewApp's verdict
     * @param {string} version
     * @returns {Review}
     */
    set: (v, version) => {
      const rec = {
        app_id: v.app_id,
        name: v.name || v.app_id,
        version: String(version || ""),
        ts: new Date().toISOString(),
        ok: !!v.ok,
        good: !!v.good,
        issues: Array.isArray(v.issues) ? v.issues.map(String) : [],
        ...(v.error ? { error: String(v.error) } : {}),
      };
      const all = load();
      all[v.app_id] = rec;
      save(all);
      return rec;
    },
    /** @returns {Review|null} */
    get: (appId) => load()[appId] || null,
    /** @returns {Review|null} the most recent review of any app */
    latest: () => Object.values(load()).sort((a, b) => String(b.ts).localeCompare(String(a.ts)))[0] || null,
    remove: (appId) => {
      const all = load();
      delete all[appId];
      save(all);
    },
  };
};

/**
 * The chat message for a finished review — the WHOLE verdict, so chat is where the owner reads it.
 * @param {Review} r
 * @param {string} [lang] defaults to the OS language
 * @returns {string}
 */
export const reviewMessage = (r, lang = osLang()) => {
  if (!r.ok) return t("review.failed", { name: r.name, error: r.error || t("review.unknownError", undefined, lang) }, lang);
  if (r.good || !r.issues.length) return t("review.good", { name: r.name }, lang);
  const head = t(r.issues.length > 1 ? "review.issues" : "review.issuesOne", { name: r.name, count: r.issues.length }, lang);
  const tail = t("review.tail", undefined, lang);
  return [head, ...r.issues.map((s, i) => `${i + 1}. ${s}`), tail].join("\n");
};

/**
 * The same verdict as the master sees it (English frame, issues verbatim). `currentVersion` lets it tell a
 * review of an older version from a fresh one.
 * @param {Review|null} r
 * @param {string} [currentVersion]
 * @returns {string} "" when there is nothing to show
 */
export const reviewForMaster = (r, currentVersion = "") => {
  if (!r || !r.ok) return "";
  const stale = currentVersion && r.version && String(currentVersion) !== r.version;
  const head =
    `LAST REVIEW of app "${r.app_id}" (${r.name}) — done ${r.ts}, on version ${r.version || "?"}` +
    (stale ? ` (the app is now ${currentVersion}: some of these may already be fixed)` : "") +
    `. The user already saw this full list in chat.`;
  if (r.good || !r.issues.length) return `${head}\nVerdict: good, no issues.`;
  return [
    head,
    `Issues (COMPLETE list, verbatim — when the user asks to fix "those"/"the rest"/"all", copy every issue they mean into the modify_app text; never tell them you can't read the list):`,
    ...r.issues.map((s, i) => `${i + 1}. ${s}`),
  ].join("\n");
};
