// Per-app context pack store (docs/context.md). An owner-APPROVED bundle of context — writing style,
// preferences, persona — that the MASTER drafts (it has the owner's memory/prefs) and the OWNER reviews/edits/
// approves. An app with [capabilities.context] receives ONLY this approved pack at runtime via context::get();
// it never sees the owner's raw memory. Stored centrally, keyed by the install's storage name
// (lib/app-storage.ts). The pack is a plain string (the master decides the format — usually a short
// markdown/prose brief). See also the sensitive data boundary in
// capabilities.mjs (apps can't read the owner's memory/utterances directly).
import { writeJsonAtomic } from "../lib/json-file.ts";
import { log } from "../lib/log.ts";
import { readFileSync, writeFileSync, existsSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";

export const createContextStore = (file) => {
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
      log.warn("master/context-store", "mkdirSync failed", e);
    }
  };
  return {
    /** The approved pack string for an app, or "" if none approved. */
    get: (appId) => {
      const v = load()[appId];
      return typeof v === "string" ? v : "";
    },
    /** Store an owner-approved pack for an app (overwrites). "" / falsy clears it. */
    set: (appId, pack) => {
      const all = load();
      if (pack) all[appId] = String(pack);
      else delete all[appId];
      save(all);
    },
    remove: (appId) => {
      const all = load();
      delete all[appId];
      save(all);
    },
    has: (appId) => typeof load()[appId] === "string",
  };
};
