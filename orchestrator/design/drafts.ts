// Design drafts (the design-spec gate): a mocked design is saved, shown, revised and, once the owner agrees, promoted to a build.
// Moved out of server.mjs verbatim (AUDIT.md Phase 3).
// The body is the original JavaScript with annotations only; request bodies are still `any` (types pending).
import type { createBuildFlow } from "../build/flow.ts";
import type { CoreDeps } from "../types/os.ts";
import { writeJsonAtomic } from "../lib/json-file.ts";
import { log } from "../lib/log.ts";
import { existsSync, mkdirSync, readdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { designBuildText, designDraft } from "../build/builder.mjs";
import { paths } from "../config/paths.ts";
import { ALL_GRANTS } from "../storage/entities.mjs";
import { ownerStyle } from "../master/owner-style.mjs";
import { latestSource } from "../build/pipeline.mjs";
import { langOf } from "../i18n/i18n.mjs";

// What this module is given. The core dependencies are typed (types/os.ts); the rest are still `any`.
type Deps = Pick<CoreDeps, "db" | "entities" | "broadcast" | "tx"> & {
  builds: any;
  startBuild: ReturnType<typeof createBuildFlow>["startBuild"];
};

export const createDesignDrafts = ({ db, entities, broadcast, builds, startBuild, tx }: Deps) => {
  // ── Design-spec drafts (design-spec gate) ──────────────────────────────────────────────────────
  // A draft = preview screens (view-tree + CSS) + a transition map, tied to the app it will become.
  // The preview pane renders it with NO WASM; on approval it's promoted to a real build over the same
  // app id. Stored as a registry FILE (a build artifact that can exceed the 64KB entity cap; backed up
  // with the registry). Written only by the trusted host (master/agent), never by an app.
  // PAI_DESIGNS_DIR: a throwaway orchestrator (tests) keeps its drafts out of the owner's list.
  const DESIGNS_DIR = paths.state("PAI_DESIGNS_DIR", "designs");
  const designPath = (id: any) => join(DESIGNS_DIR, `${String(id || "").replace(/[^a-zA-Z0-9_-]/g, "")}.json`);
  const handleDesignSave = (body: any) => {
    try {
      mkdirSync(DESIGNS_DIR, { recursive: true });
      const id = /^dsg_[a-z0-9]+$/.test(body.id || "")
        ? body.id
        : "dsg_" + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
      const prev = existsSync(designPath(id)) ? JSON.parse(readFileSync(designPath(id), "utf8")) : {};
      const draft = {
        id,
        targetAppId: body.targetAppId ?? prev.targetAppId ?? null,
        name: body.name ?? prev.name ?? tx("design.defaultName"),
        spec: body.spec ?? prev.spec ?? "",
        screens: Array.isArray(body.screens) ? body.screens : prev.screens || [],
        transitions: body.transitions ?? prev.transitions ?? {},
        start: body.start ?? prev.start ?? null,
        flow: Array.isArray(body.flow) ? body.flow : prev.flow || [],
        // A change to an installed app: the app version the mock started from + which screens are new/changed
        // (the rest reproduce the app as it is). Absent on a from-scratch design.
        ...((body.basedOn ?? prev.basedOn)
          ? { basedOn: body.basedOn ?? prev.basedOn, changed: Array.isArray(body.changed) ? body.changed : prev.changed || [] }
          : {}),
        status: body.status ?? prev.status ?? "draft",
        // Changes the owner asked for together with the go-ahead: built into the app, not drawn in the mock.
        ...((body.ownerChanges ?? prev.ownerChanges) ? { ownerChanges: body.ownerChanges ?? prev.ownerChanges } : {}),
        updated: new Date().toISOString(),
      };
      if (!draft.start && draft.screens[0]) draft.start = draft.screens[0].id;
      writeJsonAtomic(designPath(id), draft);
      broadcast({ type: "design-update", id, targetAppId: draft.targetAppId });
      return { ok: true, id };
    } catch (e) {
      return { ok: false, error: String((e && (e as Error).message) || e) };
    }
  };
  const handleDesignGet = (body: any) => {
    try {
      return { ok: true, ...JSON.parse(readFileSync(designPath(body.id), "utf8")) };
    } catch {
      return { ok: false, error: tx("err.design.notFound") };
    }
  };
  // List drafts (newest first) so the client can reopen one after a close/reload — the preview pane
  // isn't lost just because it was dismissed; the draft lives on disk until promoted.
  const handleDesignList = () => {
    try {
      const files = existsSync(DESIGNS_DIR) ? readdirSync(DESIGNS_DIR).filter((f) => f.endsWith(".json")) : [];
      const items = files
        .map((f) => {
          try {
            const d = JSON.parse(readFileSync(join(DESIGNS_DIR, f), "utf8"));
            return { id: d.id, name: d.name, targetAppId: d.targetAppId, status: d.status, updated: d.updated };
          } catch {
            return null;
          }
        })
        .filter(Boolean);
      items.sort((a: any, b: any) => (String(a.updated) < String(b.updated) ? 1 : -1));
      return { ok: true, items };
    } catch (e) {
      return { ok: false, error: String((e && (e as Error).message) || e) };
    }
  };
  /** Drafts the owner has not built yet — what the master may build_design. Recent ones only (newest first):
   * an abandoned draft from last week must not be what "ok làm đi" builds; it still builds from its open preview. */
  const WAITING_DESIGN_MS = 3 * 24 * 3600 * 1000;
  const waitingDesigns = () =>
    (handleDesignList().items || [])
      .filter((d: any) => d.status !== "promoted" && Date.now() - Date.parse(d.updated || 0) < WAITING_DESIGN_MS)
      .slice(0, 6)
      .map((d: any) => ({ id: d.id, name: d.name, targetAppId: d.targetAppId || null }));
  const handleDesignDelete = (body: any) => {
    try {
      const p = designPath(body.id);
      if (existsSync(p)) unlinkSync(p);
      return { ok: true };
    } catch (e) {
      return { ok: false, error: String((e && (e as Error).message) || e) };
    }
  };
  // Generate a fresh draft from a spec (cheap mockup, no WASM), save it, broadcast → the client opens
  // the preview pane. Also used by the master's design_app action. Re-gen for live edits passes `id`.
  const handleDesignGenerate = async (body: any) => {
    const lang = langOf(entities);
    let refImage = null;
    if (body.refFileId) {
      const ent = entities.get({ id: body.refFileId, grants: ALL_GRANTS }).entity;
      if (ent && ent.type === "file" && ent.data?.r2key && String(ent.data.mime || "").startsWith("image/"))
        refImage = { r2key: ent.data.r2key, name: ent.data.name, mime: ent.data.mime };
    }
    // Live edit: if id points to an existing draft, feed it as `prior` so the designer REFINES it
    // (applies the feedback, keeps prior tweaks) instead of generating a brand-new design.
    let prior = null;
    let undrawn = [];
    if (body.id) {
      const d = handleDesignGet({ id: body.id });
      if (d.ok && Array.isArray(d.screens) && d.screens.length) {
        prior = { screens: d.screens, transitions: d.transitions, flow: d.flow, ...(d.basedOn ? { changed: d.changed || [] } : {}) };
        undrawn = (d.ownerChanges || []).filter(Boolean);
      }
    }
    // A redraw puts the changes that only rode along with a build INTO the mock, so the drawing is the truth again.
    const ask = undrawn.length
      ? `${body.spec || ""}\n\nAlso draw in these changes the owner already asked for (not in the mock yet): ${undrawn.join("; ")}`
      : body.spec || "";
    // A design for an INSTALLED app starts from its current UI: the designer reads the app's source.
    let currentSource = "",
      basedOn;
    if (!prior && body.targetAppId) {
      try {
        const ver = db.latestVersion(body.targetAppId);
        const sp = latestSource(body.targetAppId, ver);
        if (sp && existsSync(sp)) {
          currentSource = sp;
          basedOn = String(ver?.version || "current");
        }
      } catch (e) {
        log.warn("design/drafts", "could not read the app's current source for the design", e);
      }
    }
    const r: any = await designDraft(ask, {
      lang,
      refImage,
      prior,
      currentSource,
      ownerStyle: ownerStyle(entities, ALL_GRANTS as any),
    } as any);
    if (!r.ok) return { ok: false, error: r.error, ...(r.code ? { code: r.code } : {}) };
    // On a live edit (prior), keep the ORIGINAL spec (undefined → handleDesignSave preserves prev.spec);
    // body.spec here is the feedback, not the app description.
    return handleDesignSave({
      id: body.id,
      targetAppId: body.targetAppId ?? null,
      name: body.name || undefined,
      spec: prior ? undefined : body.spec || "",
      screens: r.screens,
      transitions: r.transitions,
      start: r.start,
      flow: r.flow,
      ...(basedOn ? { basedOn } : {}),
      ...(Array.isArray(r.changed) ? { changed: r.changed } : {}),
      // a redrawn mock is a draft again (not yet built), with nothing left undrawn
      ...(prior ? { status: "draft", ownerChanges: [] } : {}),
    });
  };
  // Approve a draft → build the REAL app so its UI/flow MATCHES the approved design, installed over the
  // same app id (or a new one). Reuses the normal build pipeline + approval (device-sign for sensitive
  // caps) — promote adds no new trust path, it just seeds the build with the approved screens.
  const handleDesignPromote = (body: any) => {
    const d = handleDesignGet({ id: body.id });
    if (!d.ok) return d;
    const designJson = JSON.stringify({ screens: d.screens, transitions: d.transitions, flow: d.flow });
    // Changes the owner asked for with a go-ahead are not drawn in the mock, so EVERY build of this draft
    // carries them (the preview's button after a chat go-ahead too) until the mock is redrawn with them in.
    const change = typeof body.change === "string" ? body.change.trim().slice(0, 2000) : "";
    const asked = [...(d.ownerChanges || []), ...(change ? [change] : [])];
    const text = designBuildText(d, designJson, asked.join("\n"));
    const kind = d.targetAppId ? "modify_app" : "create_app";
    const r = startBuild({
      kind,
      text,
      app_id: d.targetAppId || undefined,
      name: d.name,
      // A mock is screens of a view, so a NEW app from it is a view app. With no surface the build picks one
      // from words in the request, and this request holds the whole mock: a form whose mock said "vẽ" or
      // "nét" was built as a canvas game. A change to an installed app names none: it keeps what the app is.
      ...(d.targetAppId ? {} : { surface: "view" }),
      lang: langOf(entities),
    });
    // mark + re-broadcast (pane can reflect "đang dựng"); a change that rode along is kept on the draft as a record
    handleDesignSave({ id: body.id, status: "promoted", ...(change ? { ownerChanges: asked } : {}) });
    return { ok: true, ...r };
  };
  return {
    handleDesignSave,
    handleDesignGet,
    handleDesignList,
    waitingDesigns,
    handleDesignDelete,
    handleDesignGenerate,
    handleDesignPromote,
  };
};
