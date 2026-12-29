// Skins (the regenerable look of the shell): building one on request, offering it for the owner to apply, repairing one the owner reports broken, remembering which is active, and deleting one the owner no longer wants.
// Moved out of server.mjs verbatim (AUDIT.md Phase 3).
import type { CoreDeps } from "../types/os.ts";
import { writeJsonAtomic } from "../lib/json-file.ts";
import { log } from "../lib/log.ts";
import { copyFileSync, mkdirSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { shortTitle } from "../build/builder.mjs";
import { paths } from "../config/paths.ts";
import { readJsonOr } from "../lib/json-file.ts";
import { buildSkin, buildSkinMock, buildSkinRepair, SKIN_PREVIEW } from "../build/skin-builder.mjs";
import { isPaired, verifyDevice } from "../security/devices.ts";
import { isPlainFile } from "../lib/no-links.ts";
import { badSignature } from "../lib/fail.ts";
import { bundledSkins, isBundledSkin, SKIN_ID, skinFile } from "./bundled.ts";

// What this module is given. The core dependencies are typed (types/os.ts); the rest are still `any`.
type Deps = Pick<CoreDeps, "broadcast" | "logActivity" | "sayDone" | "tx"> & {
  useAgent: any;
};

/**
 * The skin a redesign builds on, or null for the built-in one. The skin the owner signed for is that skin,
 * whatever device asked: a phone that had not loaded it yet used to send "baseline", and the look was started
 * over. Before any signed apply, the asking device's own skin is taken, then what was last reported.
 * @param applied the skin the owner signed for, if any
 * @param own the skin of the device that asked
 * @param reported what the stored file names when it carries no signature
 */
export const redesignBase = (applied: { id: string } | null, own: unknown, reported: string | null): string | null => {
  if (applied) return applied.id === "baseline" ? null : applied.id;
  return typeof own === "string" && own && own !== "baseline" ? own : reported;
};

/** What a skin build is called on the list of what is building. Not an app id: those have no "@". */
export const SKIN_JOB = "@skin";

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
  // The skin the owner has applied, kept HERE: one choice for every device (issue #55). It is written only by
  // applySkin, with a paired device's signature over "apply-skin:<id>"; each device's shell follows it
  // (host-web/js/app.js adoptAppliedSkin) and keeps its own copy to boot from without the network.
  // Before this, the choice lived in each browser, and the file held what a device last reported, unsigned:
  // a file with no `signed` mark is still read as the base of a redesign, but no device follows it.
  const ACTIVE_SKIN = join(SKIN_STATE, "active-skin.json");
  const readStored = (): any => {
    try {
      return JSON.parse(readFileSync(ACTIVE_SKIN, "utf8"));
    } catch {
      return null;
    }
  };
  /**
   * Whether this skin is the one in use (the applied one, or the one last reported while nothing is signed
   * for), for a deletion: true too when the stored choice is there but cannot be read, so that a skin is never
   * deleted on a guess.
   */
  const mayBeInUse = (id: string): boolean => {
    let text;
    try {
      text = readFileSync(ACTIVE_SKIN, "utf8");
    } catch (e: any) {
      return !(e && e.code === "ENOENT"); // no file: nothing is in use
    }
    try {
      return JSON.parse(text)?.id === id;
    } catch {
      return true;
    }
  };
  /** The id of the skin in use, or null for the built-in one (or when nothing is known). */
  const readActiveSkin = () => {
    const v = readStored()?.id;
    return typeof v === "string" && v !== "baseline" ? v : null;
  };
  /** The skin the owner signed for, or null when none was applied this way yet. */
  const appliedSkin = (): { id: string; ts: string } | null => {
    const v = readStored();
    return v && v.signed === true && typeof v.id === "string" && typeof v.ts === "string" ? { id: v.id, ts: v.ts } : null;
  };
  const skinExists = (id: string) => SKIN_ID.test(id) && isPlainFile(skinFile(id, "skin.js"));
  /**
   * The ids of the skins whose source is stored. Each device shows only these in its list of skins, so a skin
   * deleted while a device was away leaves that device's list too.
   * @returns null when the folder could not be read, which says nothing about what is stored
   */
  const storedSkins = (): string[] | null => {
    const bundled = bundledSkins().map((s) => s.id);
    try {
      return [...new Set([...bundled, ...readdirSync(paths.registry("presentations")).filter(skinExists)])];
    } catch (e: any) {
      return e && e.code === "ENOENT" ? bundled : null;
    }
  };
  /** The stored skins that have a small picture of themselves (`/presentations/<id>/preview.jpg`). */
  /**
   * Keep a copy of a bundled skin in the registry when the owner applies it. Its id is the hash of its file, so
   * a later version of the code that changes or drops the skin no longer has that id: the copy is what the
   * applied skin is then served and built upon from, and it stays the owner's until they delete it.
   */
  const keepBundledCopy = (id: string) => {
    try {
      mkdirSync(paths.registry("presentations", id), { recursive: true });
      for (const file of ["skin.js", SKIN_PREVIEW]) {
        const to = paths.registry("presentations", id, file);
        if (isPlainFile(paths.bundledSkins(id, file)) && !isPlainFile(to)) copyFileSync(paths.bundledSkins(id, file), to);
      }
    } catch (e) {
      log.warn("skins/skins", "the applied bundled skin could not be copied to the registry", e);
    }
  };
  const skinPreviews = (): string[] => (storedSkins() || []).filter((id) => isPlainFile(skinFile(id, SKIN_PREVIEW)));
  /**
   * Make a skin (or "baseline", the built-in one) the applied one for every device.
   * @param body {id, signature}: the signature of a paired device over "apply-skin:<id>"
   */
  const applySkin = (body: any) => {
    const id = String((body && body.id) || "");
    if (!isPaired()) return { ok: false, error: "no paired device" };
    if (id !== "baseline" && !skinExists(id)) return { ok: false, error: "no such skin" };
    if (!verifyDevice(`apply-skin:${id}`, body.signature)) return badSignature();
    if (isBundledSkin(id)) keepBundledCopy(id);
    const ts = new Date().toISOString();
    try {
      writeJsonAtomic(ACTIVE_SKIN, { id, ts, signed: true });
    } catch (e: any) {
      log.warn("skins/skins", "the applied skin could not be stored", e);
      return { ok: false, error: String((e && e.message) || e).slice(0, 160) };
    }
    logActivity("build", tx(id === "baseline" ? "skin.applied.baseline.log" : "skin.applied.log", { id }));
    broadcast({ type: "skin-applied", id, ts });
    return { ok: true, id, ts };
  };

  /**
   * Delete a stored skin, for every device: its source and its place among the offers. The skin in use stays:
   * the applied one, and the one last reported while nothing is signed for (a redesign builds on it). Its
   * offer is marked, not removed: the last build stays the last build, so no device takes the one before it
   * for a new skin and offers it again.
   * @param body {id, signature}: the signature of a paired device over "delete-skin:<id>"
   */
  const handleSkinDelete = (body: any) => {
    const id = String((body && body.id) || "");
    if (!isPaired()) return { ok: false, error: "no paired device" };
    if (!SKIN_ID.test(id)) return { ok: false, error: "no such skin" };
    // A skin that comes with the code is not the owner's to delete: it would be back at the next start.
    if (isBundledSkin(id)) return { ok: false, error: tx("skin.delete.bundled") };
    if (mayBeInUse(id)) return { ok: false, error: tx("skin.delete.inuse") };
    if (!verifyDevice(`delete-skin:${id}`, body?.signature)) return badSignature();
    const label = pendingSkins.findLast((p: any) => p && p.id === id)?.label;
    try {
      // The folder itself, never what a link in its place points at: rmSync removes a link, it does not follow it.
      rmSync(paths.registry("presentations", id), { recursive: true, force: true });
    } catch (e: any) {
      log.warn("skins/skins", "the skin could not be deleted", e);
      return { ok: false, error: String((e && e.message) || e).slice(0, 160) };
    }
    const offers = pendingSkins.filter((p: any) => p && p.id === id && !p.deleted);
    if (offers.length) {
      for (const p of offers) p.deleted = true;
      try {
        writeJsonAtomic(PENDING_SKINS, pendingSkins);
      } catch (e) {
        log.warn("skins/skins", "the skin offers could not be stored", e);
      }
    }
    logActivity("delete", tx("skin.deleted.log", { name: label || id }));
    broadcast({ type: "skin-deleted", id });
    return { ok: true, id };
  };

  // S5 Phase 3b: build a new SKIN (the regenerable look). Unlike apps, the result is NOT
  // auto-applied — it is a proposed version the owner previews + signs to apply (kernel-gated,
  // client side). We build + store + serve it, record it as a pending offer, and announce it.
  // A skin build under way. It is not an app, so it was on no list of what is building: the chat's build card
  // asked "is it still building?", was told no, and said "Done" twenty seconds after the build began (issue
  // #101); and the health answer counted no build while one ran. It is listed under a name no app can have.
  let jobs = 0;
  const skinJobs = (): string[] => (jobs > 0 ? [SKIN_JOB] : []);
  const runRedesignFlow = async (body: any, label: any) => {
    try {
      // The redesign builds ON the skin in use, not on the built-in one (redesignBase).
      const baseId = redesignBase(appliedSkin(), body.baseId, readActiveSkin());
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
      jobs = Math.max(0, jobs - 1);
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
    jobs++;
    runRedesignFlow(body, label);
    return { tool: "redesign_shell", status: "queued", name: label, surface: "shell", app_id: SKIN_JOB };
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
      jobs = Math.max(0, jobs - 1);
      broadcast({ type: "job", app: "skin", status: "done" });
    }
  };
  const startRepair = (body: any) => {
    if (!body.id) return { ok: false, error: tx("err.id.missing") };
    logActivity("heal", tx("skin.repair.start", { id: body.id }));
    broadcast({ type: "job", app: "skin", status: "building" });
    jobs++;
    runRepairFlow(body.id);
    return { ok: true, status: "queued" };
  };
  return {
    pendingSkins,
    readActiveSkin,
    appliedSkin,
    storedSkins,
    skinPreviews,
    bundledSkins,
    applySkin,
    handleSkinDelete,
    startRedesign,
    startRepair,
    skinJobs,
  };
};
