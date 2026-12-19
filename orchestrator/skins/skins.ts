// Skins (the regenerable look of the shell): building one on request, offering it for the owner to apply, repairing one the owner reports broken, and remembering which is active.
// Moved out of server.mjs verbatim (AUDIT.md Phase 3).
import type { CoreDeps } from "../types/os.ts";
import { writeJsonAtomic } from "../lib/json-file.ts";
import { log } from "../lib/log.ts";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { shortTitle } from "../build/builder.mjs";
import { paths } from "../config/paths.ts";
import { readJsonOr } from "../lib/json-file.ts";
import { buildSkin, buildSkinMock, buildSkinRepair } from "../build/skin-builder.mjs";

// What this module is given. The core dependencies are typed (types/os.ts); the rest are still `any`.
type Deps = Pick<CoreDeps, "broadcast" | "logActivity" | "sayDone" | "tx"> & {
  useAgent: any;
};

export const createSkins = ({ broadcast, logActivity, sayDone, useAgent, tx }: Deps) => {
  // Recently-built skin offers (so a built skin is discoverable even if the client missed the
  // ephemeral SSE `skin` event — e.g. an orchestrator restart or SSE drop during the build).
  // PAI_SKIN_STATE: a throwaway orchestrator (e2e) keeps its skin offers + applied pointer in its own folder,
  // so a test that builds/applies mock skins never rewrites the owner's.
  const SKIN_STATE = paths.state("PAI_SKIN_STATE");
  const PENDING_SKINS = join(SKIN_STATE, "pending-skins.json");
  const pendingSkins = readJsonOr(PENDING_SKINS, []);
  const notePendingSkin = (id: any, label: any) => {
    pendingSkins.push({ id, label, ts: new Date().toISOString() });
    while (pendingSkins.length > 20) pendingSkins.shift();
    try {
      writeJsonAtomic(PENDING_SKINS, pendingSkins);
    } catch (e) {
      log.warn("skins/skins", "writeFileSync failed", e);
    }
  };
  // The skin the device currently has applied, remembered SERVER-SIDE. The apply itself is
  // owner-signed client-side (localStorage pointer); the client also tells us here so a redesign
  // can ALWAYS build on the current look by default — no matter how it's triggered (chat/curl/cron),
  // the client never has to pass a base. Also makes the active skin cross-device + backed up.
  const ACTIVE_SKIN = join(SKIN_STATE, "active-skin.json");
  const readActiveSkin = () => {
    try {
      const v = JSON.parse(readFileSync(ACTIVE_SKIN, "utf8")).id;
      return v && v !== "baseline" ? v : null;
    } catch {
      return null;
    }
  };
  const writeActiveSkin = (id: any) => {
    try {
      writeJsonAtomic(ACTIVE_SKIN, { id: id || "baseline", ts: new Date().toISOString() });
    } catch (e) {
      log.warn("skins/skins", "writeFileSync failed", e);
    }
  };

  // S5 Phase 3b: build a new SKIN (the regenerable look). Unlike apps, the result is NOT
  // auto-applied — it is a proposed version the owner previews + signs to apply (kernel-gated,
  // client side). We build + store + serve it, record it as a pending offer, and announce it.
  const runRedesignFlow = async (body: any, label: any) => {
    try {
      // baseId = the skin currently applied → the redesign builds ON it (not baseline). Default to the
      // server-remembered active skin when the caller didn't pass one, so "build on current" is the
      // guaranteed default (the client no longer has to supply it for correctness).
      const baseId = body.baseId || readActiveSkin();
      const r: any = await (buildSkin as any)({
        text: body.text,
        baseId,
        useAgent,
        onProgress: (p: any) => broadcast({ type: "progress", id: "skin", ...p }),
      });
      if (r.ok) {
        logActivity("build", tx("skin.built.log", { label }));
        notePendingSkin(r.id, label);
        broadcast({ type: "skin", id: r.id, label });
        // The vision review ran on the REAL home (widget apps mounted). If it couldn't SEE the
        // requested change take effect, say so instead of a cheerful "go approve". Only the review's note
        // FOR THE OWNER is shown (their language, plain words) — its `issues` are written for the agent that
        // fixes the skin (positions, element names) and never go into the chat.
        const caveat = r.unchecked
          ? tx("skin.caveat.unchecked")
          : r.issues && r.issues.length
            ? r.note
              ? tx("skin.caveat", { note: r.note })
              : tx("skin.caveat.generic")
            : "";
        sayDone(tx("skin.built", { label, caveat }));
      } else {
        logActivity("build", tx("skin.error.log", { label, error: String(r.error || "").slice(0, 200) }));
        sayDone(tx("skin.build.failed", { label, error: String(r.error || "").slice(0, 160) }));
      }
    } catch (e: any) {
      logActivity("build", tx("skin.error.log", { label, error: String((e && e.message) || e).slice(0, 200) }));
      sayDone(tx("skin.build.error", { error: String((e && e.message) || e).slice(0, 150) }));
    } finally {
      broadcast({ type: "job", app: "skin", status: "done" });
    }
  };
  const startRedesign = (body: any) => {
    // The look's name is what the master called it for the owner. `body.text` is the instruction to the
    // agent that draws the skin — never a name: cut to a title it read as a chopped-off prompt in the chat.
    const named = String(body.name || "").trim();
    const label = named ? shortTitle(named) : tx("skin.defaultLabel");
    logActivity("build", tx("skin.redesign.start", { label }));
    broadcast({ type: "job", app: "skin", status: "building" });
    runRedesignFlow(body, label);
    return { tool: "redesign_shell", status: "queued", name: label, surface: "shell" };
  };

  // Repair a skin the owner reports broken (the recovery/repair-agent, spec §4). With the
  // agent it reads + fixes the broken skin; without (dev/mock) it rebuilds a mock. Result is
  // offered as a fresh version (same preview + owner-sign apply), never auto-applied.
  const runRepairFlow = async (id: any) => {
    try {
      const r = useAgent
        ? await (buildSkinRepair as any)({ id, onProgress: (p: any) => broadcast({ type: "progress", id: "skin", ...p }) })
        : buildSkinMock({ text: "ban sua" });
      if (r.ok) {
        logActivity("heal", tx("skin.repaired.log", { id, newId: r.id }));
        notePendingSkin(r.id, tx("skin.repair.label"));
        broadcast({ type: "skin", id: r.id, label: tx("skin.repair.label") });
        sayDone(tx("skin.repaired"));
      } else {
        logActivity("heal", tx("skin.repair.failed.log", { id, error: String(r.error || "").slice(0, 160) }));
        sayDone(tx("skin.repair.failed", { error: String(r.error || "").slice(0, 150) }));
      }
    } catch (e: any) {
      sayDone(tx("skin.repair.error", { error: String((e && e.message) || e).slice(0, 150) }));
    } finally {
      broadcast({ type: "job", app: "skin", status: "done" });
    }
  };
  const startRepair = (body: any) => {
    if (!body.id) return { ok: false, error: tx("err.id.missing") };
    logActivity("heal", tx("skin.repair.start", { id: body.id }));
    broadcast({ type: "job", app: "skin", status: "building" });
    runRepairFlow(body.id);
    return { ok: true, status: "queued" };
  };
  return { pendingSkins, readActiveSkin, writeActiveSkin, startRedesign, startRepair };
};
