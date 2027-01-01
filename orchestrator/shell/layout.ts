// The shell's layout and settings, kept as entities (docs/design/shell.md): workspaces, the widgets on each, and the operations the owner's device and the master perform on them.
// Moved out of server.mjs verbatim (AUDIT.md Phase 3).
import type { CoreDeps } from "../types/os.ts";
import { writeJsonAtomic } from "../lib/json-file.ts";
import { log } from "../lib/log.ts";
import { writeFileSync } from "node:fs";
import { isWidgetSize } from "../../host-web/js/widget-sizes.mjs";
import { mergeChat } from "../../host-web/js/chat-place.js";
import { paths } from "../config/paths.ts";
import { ALL_GRANTS } from "../storage/entities.mjs";
import { readJsonOr } from "../lib/json-file.ts";

// What this module is given. The core dependencies are typed (types/os.ts); the rest are still `any`.
type Deps = Pick<CoreDeps, "db" | "entities" | "broadcast" | "tx"> & {
  storedLang: any;
  syncLang: any;
  LAYOUT_TYPES: any;
};

export const createShellLayout = ({ db, entities, storedLang, syncLang, LAYOUT_TYPES, broadcast, tx }: Deps) => {
  // Shell layout + settings live as entities (docs/design/shell.md). The shell (the owner's
  // trusted surface) reads any type for widgets and writes only layout types.
  const shellState = () => ({
    settings: entities.shellSettings()?.data || {},
    workspaces: entities.workspaces().map((w: any) => ({ id: w.id, ...w.data })),
  });
  const handleShellCommit = (body: any) => {
    for (const op of body.ops || []) {
      const t = op.type || entities.get({ id: op.id, grants: ALL_GRANTS }).entity?.type;
      if (!LAYOUT_TYPES.has(t)) return { ok: false, error: `shell may only edit layout, not ${t}` };
    }
    // The chat panel's sizes (`chat` on the shell entity) are laid over what is stored, side by side: a device
    // sends the side it changed. Written whole, a device that had been away wrote its older copy of the other
    // sides back over a size set elsewhere.
    const stored = entities.shellSettings();
    const ops = !Array.isArray(body.ops)
      ? body.ops // not a list: refused below, as before
      : body.ops.map((op: any) =>
          stored && op.kind === "patch" && op.id === stored.id && op.patch && typeof op.patch.chat === "object" && op.patch.chat
            ? { ...op, patch: { ...op.patch, chat: mergeChat(stored.data?.chat, op.patch.chat) } }
            : op,
        );
    const prevLang = storedLang();
    const r = entities.commit({ actor: "owner", grants: ALL_GRANTS, ops });
    // The Settings dialog saves the language through here: follow it (and the seed workspace names) BEFORE
    // the event below, so the redraw it triggers already sees the renamed workspaces.
    if (r.ok) syncLang(prevLang);
    // Carry which settings changed so the client can react lightly (a dock toggle must NOT full-refresh the
    // stage — that remounts widget iframes and looks like a page reload).
    if (r.ok) broadcast({ type: "shell-change", keys: (body.ops || []).flatMap((o: any) => (o.patch ? Object.keys(o.patch) : [])) });
    return r;
  };
  // Master shell helpers (edit the shell/workspace entities, then nudge the device).
  // `patch`: the settings to change, or a function that makes them from the settings as they are now (a
  // change that depends on what is stored: the chat panel's size keeps the sides that were not named).
  const patchShell = (change: any) => {
    const s = entities.shellSettings();
    const patch = typeof change === "function" ? change(s?.data || {}) : change;
    // A change worked out from the settings as they are can come out as "nothing": then nothing is written
    // and no device is told (an event with no keys made every one of them redraw its whole stage).
    if (typeof change === "function" && !Object.keys(patch || {}).length) return;
    const prevLang = storedLang();
    if (s) entities.commit({ actor: "master", grants: ALL_GRANTS, ops: [{ kind: "patch", id: s.id, patch }] });
    // A language change (the master's set_language) reaches every module + renames the seed workspaces.
    if (patch && "lang" in patch) syncLang(prevLang);
    // Tell the client WHICH settings changed so it can do a light re-apply (e.g. background-only → just
    // repaint the wallpaper layer) instead of a full refreshShell that remounts the stage + widgets.
    broadcast({ type: "shell-change", keys: Object.keys(patch || {}) });
  };
  // Create / rename / delete a workspace — ONE place for the assistant's tools and the rail's own menu. A
  // workspace is a full space (its widgets, its open windows); names are unique because the shell's "active"
  // pointer and every tool address a workspace by name. Deleting archives it (its widgets go with it; the
  // windows that were open in it move to the workspace on screen) and never removes the last one.
  const workspaceOp = ({ op, name, to, kind }: any) => {
    const all = entities.workspaces();
    const byName = (n: any) => all.find((w: any) => w.data.name === n) || null;
    const clean = (n: any) =>
      String(n || "")
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, 40);
    const active = entities.shellSettings()?.data.active;
    if (op === "new") {
      const n = clean(name);
      if (!n) return { ok: false, error: tx("err.ws.nameMissing") };
      if (byName(n)) return { ok: false, error: tx("err.ws.exists", { name: n }) };
      entities.commit({
        actor: "master",
        grants: ALL_GRANTS,
        ops: [{ kind: "create", type: "workspace", data: { name: n, kind: kind || "work", panels: [] } }],
      });
      patchShell({ active: n });
      return { ok: true, name: n };
    }
    const w = byName(String(name || ""));
    if (!w) return { ok: false, error: tx("err.ws.notFound", { name }) };
    if (op === "rename") {
      const n = clean(to);
      if (!n) return { ok: false, error: tx("err.ws.newNameMissing") };
      if (n === w.data.name) return { ok: true, name: n };
      if (byName(n)) return { ok: false, error: tx("err.ws.exists", { name: n }) };
      entities.commit({ actor: "master", grants: ALL_GRANTS, ops: [{ kind: "patch", id: w.id, patch: { name: n } }] });
      if (active === w.data.name) patchShell({ active: n });
      else broadcast({ type: "shell-change" });
      return { ok: true, name: n };
    }
    if (op === "delete") {
      if (all.length <= 1) return { ok: false, error: tx("err.ws.last") };
      entities.commit({ actor: "master", grants: ALL_GRANTS, ops: [{ kind: "archive", id: w.id }] });
      if (active === w.data.name) patchShell({ active: all.find((x: any) => x.id !== w.id).data.name });
      else broadcast({ type: "shell-change" });
      return { ok: true, name: w.data.name, widgets: (w.data.panels || []).length };
    }
    return { ok: false, error: tx("err.op.invalid") };
  };
  const activeWorkspace = () => {
    const name = entities.shellSettings()?.data.active;
    return entities.workspaces().find((w: any) => w.data.name === name) || entities.workspaces()[0] || null;
  };
  const addWidget = (action: any) => {
    const w = activeWorkspace();
    if (!w) return { tool: action.tool, status: "answer" };
    // An app has ONE tile per workspace. "Bring the app back and pin it" used to give two: the restore puts the
    // old tile back, then the pin added another (seen in the playthrough: "Home has HCMC Weather twice"). A
    // second add for an app that is already here keeps the tile — and takes the size, when one is asked for.
    if (action.app) {
      const mine = (w.data.panels || []).find((p: any) => p.source?.app === action.app);
      if (mine) {
        if (isWidgetSize(action.size) && mine.size !== action.size) {
          const panels = (w.data.panels || []).map((p: any) => (p === mine ? { ...p, size: action.size } : p));
          entities.commit({ actor: "master", grants: ALL_GRANTS, ops: [{ kind: "patch", id: w.id, patch: { panels } }] });
          broadcast({ type: "shell-change" });
        }
        return { tool: action.tool, status: "shell", note: "already on this workspace" };
      }
    }
    // A mini-app widget (source.app) draws itself; otherwise a fixed data lens.
    const source = action.app ? { app: action.app } : { widget: action.kind || "count", type: action.type };
    // `size` = one of the fixed tile sizes (widget-sizes.mjs). Left off → the shell uses the app's own default.
    // Its id is the tile's name on the board, so no two may share one. It is taken from the random end of a
    // ulid: the start is the time, and its first 8 characters change only about once a second, so widgets added
    // one after the other (the starter apps at a first start) all got the same id, and the board moved them as
    // one tile, one under the other.
    const taken = new Set((w.data.panels || []).map((p: any) => p.id));
    let id = "";
    do id = "w-" + entities.ulid().slice(-8);
    while (taken.has(id));
    const panels = [
      ...(w.data.panels || []),
      {
        id,
        source,
        title: action.title || action.type || action.app || "Widget",
        span: 1,
        ...(isWidgetSize(action.size) ? { size: action.size } : {}),
      },
    ];
    entities.commit({ actor: "master", grants: ALL_GRANTS, ops: [{ kind: "patch", id: w.id, patch: { panels } }] });
    broadcast({ type: "shell-change" });
    return { tool: action.tool, status: "shell", note: "added widget" };
  };
  /** Auto-pin after a build: a widget app gets ONE tile. A later version of an app that is already on a
   *  board keeps the tile it has (each new version used to add another one). */
  const pinAppWidget = (spec: any) => {
    if (!spec?.widget) return;
    if (entities.workspaces().some((w: any) => (w.data.panels || []).some((p: any) => p.source?.app === spec.id))) return;
    addWidget({ tool: "add_widget", app: spec.id, title: spec.nameVi });
  };
  // Remove matching widget panel(s) from ANY workspace (a widget can be on home, not the
  // active space). Matches by title or entity type. Low-risk + reversible (re-addable);
  // does NOT delete the underlying entities.
  const removeWidget = (action: any) => {
    const needle = String(action.title || "").toLowerCase();
    const type = action.type || null;
    const only = action.id ? String(action.id) : null; // ONE tile, by its id (two tiles can share a title)
    let removed = 0;
    for (const w of entities.workspaces()) {
      const panels = w.data.panels || [];
      const keep = panels.filter((p: any) => {
        const hit = only
          ? p.id === only
          : (type && p.source?.type === type) ||
            (needle &&
              String(p.title || "")
                .toLowerCase()
                .includes(needle)) ||
            (needle &&
              String(p.source?.type || "")
                .toLowerCase()
                .includes(needle)) ||
            (needle &&
              String(p.source?.app || "")
                .toLowerCase()
                .includes(needle));
        if (hit) removed++;
        return !hit;
      });
      if (keep.length !== panels.length)
        entities.commit({ actor: "master", grants: ALL_GRANTS, ops: [{ kind: "patch", id: w.id, patch: { panels: keep } }] });
    }
    if (removed) broadcast({ type: "shell-change" });
    return { tool: action.tool, status: "shell", note: `removed ${removed} widget` };
  };
  // Drop EVERY widget panel pointing at a given app id — exact match. Called when an app is
  // deleted so a delete never leaves a dangling "không thấy app" tile on the home board.
  // The panels a deleted app had on the home screen are remembered next to the trash, so restoring the
  // app puts its widgets back where they were (a restore that returned the app but not its tile looked
  // like a half-undone delete).
  const TRASH_WIDGETS = paths.state("PAI_TRASH_WIDGETS_FILE", "trash-widgets.json");
  const readTrashWidgets = () => readJsonOr(TRASH_WIDGETS, {}) || {};
  const writeTrashWidgets = (all: any) => {
    try {
      writeJsonAtomic(TRASH_WIDGETS, all);
    } catch (e) {
      log.warn("shell/layout", "writeFileSync failed", e);
    }
  };
  const removeWidgetsForApp = (id: any) => {
    let removed = 0;
    const taken = [];
    for (const w of entities.workspaces()) {
      const panels = w.data.panels || [];
      const keep = panels.filter((p: any) => p.source?.app !== id);
      removed += panels.length - keep.length;
      for (const p of panels) if (p.source?.app === id) taken.push({ workspace: w.id, panel: p });
      if (keep.length !== panels.length)
        entities.commit({ actor: "master", grants: ALL_GRANTS, ops: [{ kind: "patch", id: w.id, patch: { panels: keep } }] });
    }
    if (taken.length) {
      const all = readTrashWidgets();
      all[id] = taken;
      writeTrashWidgets(all);
    }
    if (removed) broadcast({ type: "shell-change" });
    return removed;
  };
  /** Put a restored app's widgets back on the workspaces they were on (the active one when that is gone). */
  const restoreWidgetsForApp = (id: any) => {
    const all = readTrashWidgets();
    const taken = Array.isArray(all[id]) ? all[id] : [];
    let restored = 0;
    for (const t of taken) {
      const w = entities.workspaces().find((x: any) => x.id === t.workspace) || activeWorkspace();
      if (!w || !t.panel) continue;
      const panels = w.data.panels || [];
      if (panels.some((p: any) => p.source?.app === id)) continue; // already there
      entities.commit({ actor: "master", grants: ALL_GRANTS, ops: [{ kind: "patch", id: w.id, patch: { panels: [...panels, t.panel] } }] });
      restored++;
    }
    if (id in all) {
      delete all[id];
      writeTrashWidgets(all);
    }
    if (restored) broadcast({ type: "shell-change" });
    return restored;
  };
  // Boot sweep: remove widget panels whose app no longer exists (orphaned by a delete before this
  // cleanup, or a crash/duplicate-orchestrator race) so the home board never shows dead tiles.
  const sweepDanglingWidgets = () => {
    const installed = new Set(db.allApps().map((a: any) => a.app_id));
    let removed = 0;
    for (const w of entities.workspaces()) {
      const panels = w.data.panels || [];
      const keep = panels.filter((p: any) => !p.source?.app || installed.has(p.source.app));
      removed += panels.length - keep.length;
      if (keep.length !== panels.length)
        entities.commit({ actor: "master", grants: ALL_GRANTS, ops: [{ kind: "patch", id: w.id, patch: { panels: keep } }] });
    }
    if (removed) log.info("boot", `removed ${removed} dangling widget(s) (their app was deleted)`);
    return removed;
  };
  sweepDanglingWidgets();
  // Give a widget panel another of the fixed tile sizes (any workspace; matched like move/remove).
  const resizeWidget = (action: any) => {
    if (!isWidgetSize(action.size)) return { tool: action.tool, status: "answer" };
    const needle = String(action.title || "").toLowerCase();
    let resized = 0;
    for (const w of entities.workspaces()) {
      const panels = (w.data.panels || []).map((p: any) => {
        const hit =
          needle &&
          (String(p.title || "")
            .toLowerCase()
            .includes(needle) ||
            String(p.source?.app || "")
              .toLowerCase()
              .includes(needle) ||
            String(p.source?.type || "")
              .toLowerCase()
              .includes(needle));
        if (!hit || p.size === action.size) return p;
        resized++;
        return { ...p, size: action.size };
      });
      if (resized) entities.commit({ actor: "master", grants: ALL_GRANTS, ops: [{ kind: "patch", id: w.id, patch: { panels } }] });
      if (resized) break;
    }
    if (!resized) return { tool: action.tool, status: "answer" };
    broadcast({ type: "shell-change" });
    return { tool: action.tool, status: "shell", note: `resized widget to ${action.size}` };
  };
  // Move a widget on the home grid. Tiles sit at cells (panel.at), and only the SHELL knows how many columns
  // the board has on this screen — so the server records the wish (panel.want) and the shell turns it into a
  // cell against the real layout (app.js resolveWants), then saves the place. "above|below|left_of|right_of"
  // need another widget (`of`); "first" = top-left, "last" = under everything.
  const moveWidget = (action: any) => {
    const w = activeWorkspace();
    if (!w) return { tool: action.tool, status: "answer" };
    const panels = [...(w.data.panels || [])];
    const find = (needle: any, skip = -1) =>
      panels.findIndex(
        (p, k) =>
          k !== skip &&
          (String(p.title || "")
            .toLowerCase()
            .includes(needle) ||
            String(p.source?.app || "")
              .toLowerCase()
              .includes(needle) ||
            String(p.source?.type || "")
              .toLowerCase()
              .includes(needle)),
      );
    const needle = String(action.title || "").toLowerCase();
    const i = needle ? find(needle) : -1;
    if (i < 0) return { tool: action.tool, status: "answer" };
    const to = action.to === "left" ? "left_of" : action.to === "right" ? "right_of" : action.to;
    let want = null;
    if (to === "first" || to === "last") want = { to };
    else if (["above", "below", "left_of", "right_of"].includes(to)) {
      const other = String(action.of || "").toLowerCase();
      const t = other ? find(other, i) : -1;
      if (t < 0) return { tool: action.tool, status: "answer" };
      want = { to, of: panels[t].id };
    }
    if (!want) return { tool: action.tool, status: "answer" };
    panels[i] = { ...panels[i], want };
    entities.commit({ actor: "master", grants: ALL_GRANTS, ops: [{ kind: "patch", id: w.id, patch: { panels } }] });
    broadcast({ type: "shell-change" });
    return {
      tool: action.tool,
      status: "shell",
      note: `moving widget ${to}${want.of ? " of " + (panels.find((p) => p.id === want.of)?.title || "") : ""}`,
    };
  };
  return {
    shellState,
    handleShellCommit,
    patchShell,
    workspaceOp,
    addWidget,
    pinAppWidget,
    removeWidget,
    removeWidgetsForApp,
    restoreWidgetsForApp,
    resizeWidget,
    moveWidget,
  };
};
