// dispatchAction: one validated action of the master's plan is carried out through the same deterministic paths a direct request uses. One branch per tool (the tool list is master/tools/).
// Moved out of server.mjs verbatim (AUDIT.md Phase 3).
import type { createMadePictures } from "../files/made-pictures.ts";
import type { createBuildFlow } from "../build/flow.ts";
import type { createAppData } from "../data/app-data.ts";
import type { createDesignDrafts } from "../design/drafts.ts";
import type { createFileOps } from "../files/ai-ops.ts";
import type { createConnectors } from "../integrations/connectors.ts";
import type { createNotifications } from "../notify/notifications.ts";
import type { createServices } from "../services/services.ts";
import type { createServiceSockets } from "../services/sockets.ts";
import type { createShellLayout } from "../shell/layout.ts";
import type { createSkins } from "../skins/skins.ts";
import type { CoreDeps } from "../types/os.ts";
import { DEFAULT_TOPIC } from "./distill.mjs";
import { log } from "../lib/log.ts";
import { storageName } from "../lib/app-storage.ts";
import { ALL_GRANTS } from "../storage/entities.mjs";
import { improveText } from "../build/improver.mjs";
import { STYLE_TOPIC } from "./owner-style.mjs";
import { listTrash, renameApp, revertApp } from "../build/pipeline.mjs";
import { stopService } from "../runtime/services.mjs";

import { improveAsk } from "../build/decisions.ts";
import { langOf } from "../i18n/i18n.mjs";
import { chatPlacePatch, chatPlaceUnused } from "./tools/appearance.ts";
import { appRuntime } from "../build/worktree.ts";

// What this module is given. The core dependencies are typed (types/os.ts); the rest are still `any`.
type Deps = Pick<CoreDeps, "db" | "entities" | "broadcast" | "logActivity" | "sayDone" | "tx"> & {
  contextStore: any;
  /** The approval cards (ctx.pending): an app waiting on one is not restored over (apps/lifecycle.ts). */
  pending: any;
  push: ReturnType<typeof createNotifications>["push"];
  setNotifyTiming: ReturnType<typeof createNotifications>["setNotifyTiming"];
  setNotifySource: ReturnType<typeof createNotifications>["setNotifySource"];
  designInflight: any;
  handleRequest: ReturnType<typeof createBuildFlow>["handleRequest"];
  startBuild: ReturnType<typeof createBuildFlow>["startBuild"];
  cancelBuild: ReturnType<typeof createBuildFlow>["cancelBuild"];
  amendBuild: ReturnType<typeof createBuildFlow>["amendBuild"];
  startReview: ReturnType<typeof createBuildFlow>["startReview"];
  startRedesign: ReturnType<typeof createSkins>["startRedesign"];
  handleDataEdit: ReturnType<typeof createAppData>["handleDataEdit"];
  handleDataDelete: ReturnType<typeof createAppData>["handleDataDelete"];
  handleOrganizeFiles: ReturnType<typeof createAppData>["handleOrganizeFiles"];
  handleDesignGet: ReturnType<typeof createDesignDrafts>["handleDesignGet"];
  handleDesignGenerate: ReturnType<typeof createDesignDrafts>["handleDesignGenerate"];
  handleDesignPromote: ReturnType<typeof createDesignDrafts>["handleDesignPromote"];
  patchShell: ReturnType<typeof createShellLayout>["patchShell"];
  workspaceOp: ReturnType<typeof createShellLayout>["workspaceOp"];
  addWidget: ReturnType<typeof createShellLayout>["addWidget"];
  removeWidget: ReturnType<typeof createShellLayout>["removeWidget"];
  drawIcon: (appId: string, shows: string, style?: string) => Promise<{ ok: true } | { ok: false; error: string; stops?: boolean }>;
  resizeWidget: ReturnType<typeof createShellLayout>["resizeWidget"];
  moveWidget: ReturnType<typeof createShellLayout>["moveWidget"];
  makePicture: ReturnType<typeof createMadePictures>["makePicture"];
  TASK_RUN_USD: any;
  tasks: any;
  setTask: any;
  proposeConnector: ReturnType<typeof createConnectors>["proposeConnector"];
  proposeConnectorTools: ReturnType<typeof createConnectors>["proposeConnectorTools"];
  startFileRead: ReturnType<typeof createFileOps>["startFileRead"];
  startFileEdit: ReturnType<typeof createFileOps>["startFileEdit"];
  startRevert: ReturnType<typeof createFileOps>["startRevert"];
  startFileProcess: ReturnType<typeof createFileOps>["startFileProcess"];
  startImport: ReturnType<typeof createFileOps>["startImport"];
  startExportPdf: ReturnType<typeof createFileOps>["startExportPdf"];
  closeDataSocket: ReturnType<typeof createServiceSockets>["closeDataSocket"];
  closeNetSocket: ReturnType<typeof createServiceSockets>["closeNetSocket"];
  closeBucketSocket: ReturnType<typeof createServiceSockets>["closeBucketSocket"];
  askSecrets: ReturnType<typeof createServices>["askSecrets"];
  startServiceBuild: ReturnType<typeof createServices>["startServiceBuild"];
  startServiceModify: ReturnType<typeof createServices>["startServiceModify"];
  restartService: ReturnType<typeof createServices>["restartService"];
  setServiceConfig: ReturnType<typeof createServices>["setServiceConfig"];
  startCatalogService: ReturnType<typeof createServices>["startCatalogService"];
  /** The master asks to use the web in its own browser: a card for the owner (browser/agent.ts). */
  proposeBrowse: (action: { task: string; start_url?: string }) => any;
};

export const createDispatch = ({
  db,
  entities,
  contextStore,
  pending,
  broadcast,
  sayDone,
  push,
  setNotifyTiming,
  setNotifySource,
  logActivity,
  designInflight,
  handleRequest,
  startBuild,
  cancelBuild,
  amendBuild,
  startReview,
  startRedesign,
  handleDataEdit,
  handleDataDelete,
  handleOrganizeFiles,
  handleDesignGet,
  handleDesignGenerate,
  handleDesignPromote,
  patchShell,
  workspaceOp,
  addWidget,
  removeWidget,
  drawIcon,
  makePicture,
  resizeWidget,
  moveWidget,
  TASK_RUN_USD,
  tasks,
  setTask,
  proposeConnector,
  proposeConnectorTools,
  startFileRead,
  startFileEdit,
  startRevert,
  startFileProcess,
  startImport,
  startExportPdf,
  closeDataSocket,
  closeNetSocket,
  closeBucketSocket,
  askSecrets,
  startServiceBuild,
  startServiceModify,
  restartService,
  setServiceConfig,
  startCatalogService,
  proposeBrowse,
  tx,
}: Deps) => {
  const workspaceAction = async (action: any, dctx: any = {}) => {
    const r = workspaceOp({ op: action.tool.split("_")[0], name: action.name, to: action.to, kind: action.kind });
    if (!r.ok) return { tool: action.tool, status: "failed", error: r.error };
    return { tool: action.tool, status: "shell", note: action.tool.replace("_", " ") };
  };
  // What each tool the master may emit DOES, by tool name. A handler gets the validated action and the turn's
  // context; an action whose tool has no handler here is a plain answer (see dispatchAction below).
  const HANDLERS: Record<string, (action: any, dctx: any) => any> = {
    redesign_shell: async (action, dctx) => startRedesign({ text: action.text, name: action.name, baseId: dctx.baseSkin }),
    create_app: async (action) => {
      return startBuild({
        kind: "create_app",
        text: action.text,
        surface: action.surface,
        size: action.size,
        name: action.name,
        lang: langOf(entities),
      });
    },
    modify_app: async (action) => {
      return startBuild({
        kind: "modify_app",
        text: action.text,
        app_id: action.app_id,
        surface: action.surface,
        lang: langOf(entities),
      });
    },
    build_design: async (action) => {
      // The owner's go-ahead given in chat: the same promote as the preview's OK button, plus an optional change.
      const r = handleDesignPromote({ id: action.draft_id, change: action.text });
      if (r.ok) return r;
      broadcast({ type: "reply", text: tx("design.build.failed", { error: r.error || tx("common.error") }) });
      return { tool: "build_design", status: "noop", error: r.error };
    },
    edit_data: async (action) => {
      // Author/edit/migrate an app's structured data. LLM-backed (slow) → run in the background, report in chat.
      const type = action.type,
        from = action.from || null,
        instruction = action.text || "";
      logActivity("data", from ? tx("data.migrate.start", { from, type }) : tx("data.edit.start", { type }));
      (async () => {
        try {
          const r = await handleDataEdit({ type, types: action.types, instruction, from, fileId: action.file_id || null });
          const label = (Array.isArray(action.types) && action.types.length ? action.types : [type]).join(", ");
          // The outcome of a background job: stored, so it is still in the chat after a reload (it was only
          // broadcast — a failed edit could vanish from the thread). What the editor proposed and the OS did
          // not store is said, with the reason (it used to be dropped without a word — AUDIT.md B53).
          const left = (r.rejected || []).length;
          sayDone(
            r.ok
              ? left
                ? tx("data.edit.partial", { count: r.count, type: label, left, why: r.rejected.slice(0, 3).join("; ") })
                : tx("data.edit.done", { count: r.count, type: label })
              : tx("data.edit.failed", { type: label, error: r.error }),
          );
          logActivity(
            "data",
            r.ok
              ? tx("data.edit.done.log", { type, count: r.count })
              : tx("data.edit.failed.log", { type, error: String(r.error).slice(0, 80) }),
          );
        } catch (e: any) {
          sayDone(tx("data.edit.failed", { type, error: String((e && e.message) || e).slice(0, 120) }) + ".");
        }
      })();
      return { tool: "edit_data", status: "editing", type };
    },
    delete_data: async (action) => {
      const r = handleDataDelete({ type: action.type });
      logActivity(
        "data",
        r.ok
          ? tx("data.delete.log", { type: action.type, count: r.count })
          : tx("data.delete.failed.log", { type: action.type, error: r.error }),
      );
      return { tool: "delete_data", status: r.ok ? "done" : "failed", type: action.type, count: r.count, error: r.error };
    },
    organize_files: async (action) => {
      // Tidy the shared 📁 into folders + flag duplicates. LLM-backed (slow) → background, report in chat.
      const instruction = action.text || "";
      logActivity("file", tx("files.organize.start"));
      (async () => {
        try {
          const r = await handleOrganizeFiles({ instruction });
          if (!r.ok) {
            broadcast({ type: "reply", text: tx("files.organize.failed", { error: r.error }) });
            logActivity("file", tx("files.organize.failed.log", { error: String(r.error).slice(0, 80) }));
            return;
          }
          const dupeNote = r.duplicates.length ? tx("files.organize.dupes", { n: r.duplicates.length }) : "";
          broadcast({
            type: "reply",
            text: tx("files.organize.done", { grouped: r.grouped, n: r.folders.length, folders: r.folders.join(", "), dupes: dupeNote }),
          });
          logActivity("file", tx("files.organize.done.log", { grouped: r.grouped, n: r.folders.length }));
        } catch (e: any) {
          broadcast({ type: "reply", text: tx("files.organize.failed", { error: String((e && e.message) || e).slice(0, 120) }) + "." });
        }
      })();
      return { tool: "organize_files", status: "organizing" };
    },
    design_app: async (action) => {
      // Non-trivial app → mock up the UI/flow FIRST (cheap, no WASM). Fire-and-forget: the draft saves +
      // broadcasts when ready → the client opens the preview pane. app_id redesigns an existing app.
      // A graphics game is never mocked (issue #122): a still mock shows nothing of what there is to judge in
      // one (the drawings, the scale, the camera, the feel), so the rule is a small trial build instead. The
      // assistant is told so; this is what holds when it asks for a mock anyway.
      const graphicsTarget = action.app_id && appRuntime(action.app_id, db.latestVersion(action.app_id)) === "graphics";
      if (action.surface === "graphics" || graphicsTarget) {
        broadcast({ type: "reply", text: tx("design.notGraphics") });
        return { tool: "design_app", status: "answer", refused: "graphics" };
      }
      const spec = action.text,
        targetAppId = action.app_id || null,
        name = action.name,
        refFileId = action.ref_file_id || null,
        draftId = action.draft_id || null;
      // DEDUP: don't start a 2nd NEW design for the same name while one is still generating. Two quick messages
      // ("mock đi" then "ok mock đi") otherwise make two drafts → two confusing cards for the same thing.
      const dkey =
        draftId ||
        `new:${String(name || targetAppId || "")
          .toLowerCase()
          .trim()}`;
      if (!draftId && designInflight.has(dkey)) return { tool: "design_app", status: "designing", app_id: targetAppId, dup: true };
      designInflight.add(dkey);
      logActivity("build", draftId ? tx("design.adjusting") : tx("design.start", { name: name || targetAppId || "app" }));
      (async () => {
        try {
          const r: any = await handleDesignGenerate({ id: draftId, spec, targetAppId, name, refFileId });
          // Success broadcasts design-update (→ pane). On FAILURE, tell the user in chat instead of going
          // silent (the master already said "đang thiết kế" — don't leave them hanging).
          if (!r || !r.ok) {
            logActivity("build", tx("design.failed.log", { name: name || "", error: (r && r.error) || "?" }).slice(0, 120));
            // A design that ran out of time is too much for one drawing: "describe it in more detail" makes it bigger.
            const tooBig = r?.code === "timed_out" || r?.code === "cut_off"; // (or too long for the model to write)
            // Stopped for its silence (llm/claude-once.ts): the model stalled. Neither "too big" nor an error
            // to show as it is: the owner is told what happened and that asking again is the thing to do.
            const silent = r?.code === "went_silent";
            broadcast({
              type: "reply",
              text: silent
                ? tx("design.silent", { name: name || "app" })
                : tooBig
                  ? tx("design.tooBig", { name: name || "app" })
                  : tx("design.failed", { name: name || "app", error: (r && r.error) || tx("common.error") }),
            });
            // The "designing…" card in the chat goes now: only a finished design used to remove it, so after
            // a failure it stayed until it gave up by itself.
            broadcast({ type: "design-failed", id: draftId || null });
          } else if (!draftId) {
            // NEW design (not a live edit) → drop a PERSISTENT card in chat: an OS utterance tagged with
            // design_id so it survives reload (loadHistory re-renders it) + a live event to show it now.
            const title = handleDesignGet({ id: r.id }).name || name || tx("design.defaultName");
            try {
              entities.commit({
                actor: "master",
                grants: ALL_GRANTS,
                ops: [
                  {
                    kind: "create",
                    type: "utterance",
                    data: { role: "os", text: tx("design.ready", { title }), design_id: r.id, design_name: title },
                  },
                ],
              });
            } catch (e) {
              log.warn("master/dispatch", "entities.commit failed", e);
            }
            broadcast({ type: "design-ready", id: r.id, name: title });
          }
        } catch (e: any) {
          logActivity("build", tx("design.error.log", { error: String((e && e.message) || e).slice(0, 100) }));
          broadcast({
            type: "reply",
            text: tx("design.error", { name: name || "app", error: String((e && e.message) || e).slice(0, 120) }),
          });
        } finally {
          designInflight.delete(dkey);
        }
      })();
      return { tool: "design_app", status: "designing", app_id: targetAppId };
    },
    // Polish/heal, keeping features — runs the normal modify pipeline (versioned,
    // reversible) in the background with a conservative "improve" instruction.
    improve_app: async (action, dctx) => {
      // Prefer the user's explicit ask (from the action, else their raw message) over the GENERIC
      // improveText() — so a described bug isn't thrown away and "improved" into a rewrite.
      return startBuild({ kind: "modify_app", text: improveAsk(action.text, dctx.userMessage, improveText()), app_id: action.app_id });
    },
    // Self-review: screenshot + vision-critique in the background; the verdict goes
    // to the activity feed (and could feed a follow-up improve_app).
    review_app: async (action) => startReview(action.app_id),
    // Nothing runs here: the owner starts it from the card (browser/agent.ts).
    browse: async (action) => proposeBrowse(action),
    // read_source is answered in the turn itself (a second pass with the whole source): nothing to do here.
    read_source: async (action) => ({ tool: "read_source", status: "reading", app_id: action.app_id }),
    // Read/process an uploaded file with the AI (background; answer over SSE).
    read_file: async (action) => startFileRead(action.file_id, action.instruction),
    edit_file: async (action) => startFileEdit(action.file_id, action.instruction),
    process_files: async (action) => startFileProcess(action.file_ids, action.instruction),
    import_file: async (action) => await startImport(action.file_id, action.type),
    export_pdf: async (action) => startExportPdf(action.type, action.instruction),
    revert_file: async (action) => startRevert(action.file_id),
    create_service: async (action) => startServiceBuild(action.text, action.name),
    modify_service: async (action) => startServiceModify(action.id, action.text),
    cancel_build: async (action) => cancelBuild(action.id),
    amend_build: async (action) => amendBuild(action.id, action.text),
    set_service_config: async (action) => await setServiceConfig(action.id, action.env),
    start_service: async (action) => await restartService(action.id),
    ask_secrets: async (action) => await askSecrets(action.id),
    add_backing_service: async (action) => startCatalogService(action.kind, action.name),
    stop_service: async (action) => {
      closeDataSocket(action.id);
      closeNetSocket(action.id);
      closeBucketSocket(action.id);
      return { tool: "stop_service", status: (await stopService(action.id)).ok ? "stopped" : "failed", id: action.id };
    },
    // Picture icons for installed apps: one paid request each (some twenty seconds), one after the other, so the
    // turn does not wait for them: the outcome is said in the chat when they are done. The first refusal that
    // would repeat (no key, the provider refusing the account) ends the run; what was drawn stays.
    draw_icons: async (action) => {
      const icons: Array<{ app_id: string; shows: string }> = action.icons || [];
      logActivity("picture", tx("icons.start", { n: icons.length }));
      (async () => {
        const drawn: string[] = [];
        let why = "";
        for (const it of icons) {
          const r = await drawIcon(it.app_id, it.shows, action.style || "").catch((e: any) => ({
            ok: false as const,
            error: String(e?.message || e),
            stops: false,
          }));
          if (r.ok) {
            drawn.push(it.app_id);
            broadcast({ type: "registry" }); // the shell lists the apps again, with the new icon
          } else {
            why = r.error;
            if (r.stops) break;
          }
        }
        const left = icons.length - drawn.length;
        sayDone(
          left ? tx("icons.partial", { n: drawn.length, left, why: String(why).slice(0, 200) }) : tx("icons.drawn", { n: drawn.length }),
        );
      })();
      return { tool: action.tool, status: "started", count: icons.length };
    },
    rename_app: async (action) => {
      renameApp(db, action.app_id, action.name);
      logActivity("rename", tx("app.renamed", { id: action.app_id, name: action.name }));
      broadcast({ type: "registry" });
      return { tool: action.tool, status: "renamed", app_id: action.app_id, name: action.name };
    },
    // Destructive — the device must confirm + sign (POST /delete) before anything is removed.
    delete_app: async (action) => {
      return { tool: action.tool, status: "confirm_delete", app_id: action.app_id, name: db.appName(action.app_id) || action.app_id };
    },
    // Restore from the trash: only proposed. The app comes back with its files, its storage and its permissions, so
    // the owner confirms it on a card and the device signs (POST /trash/restore, apps/admin.ts handleRestore): text
    // that steers the assistant cannot bring a deleted app back by itself (issue #160).
    restore_app: async (action) => {
      const entry = listTrash().find((x) => x.id === action.app_id);
      if (!entry) return { tool: action.tool, status: "answer", app_id: action.app_id, error: tx("trash.notFound", { id: action.app_id }) };
      return { tool: action.tool, status: "confirm_restore", app_id: action.app_id, entry: entry.dir, name: entry.name || action.app_id };
    },
    // Revert an app to an older version (re-publish its kept bundle). Owner-trust; refuses if it would re-grant
    // a sensitive cap. Same primitive the owner UI (app sheet) uses.
    revert_app: async (action) => {
      const r = revertApp({ db, appId: action.app_id, toVersion: action.to_version });
      if (r.ok) {
        logActivity("revert", tx("app.reverted", { name: db.appName(action.app_id) || action.app_id, version: r.version }));
        broadcast({ type: "version", app: action.app_id, version: r.version });
      }
      return { tool: action.tool, status: r.ok ? "reverted" : "answer", app_id: action.app_id, version: r.version, error: r.error };
    },
    open_app: async (action) => ({ tool: action.tool, status: "open_app", app_id: action.app_id }),
    // Windows are the device's own: the shell that sent the message does it, from this result.
    manage_windows: async (action) => ({
      tool: action.tool,
      status: "windows",
      op: action.op,
      ...(action.app_id ? { app_id: action.app_id } : {}),
      ...(action.workspace ? { workspace: action.workspace } : {}),
    }),
    open_files: async (action) => ({ tool: action.tool, status: "open_files" }),
    // The looks there are, shown in the chat for the owner to pick from (the shell draws them: app.js showSkinChoices).
    show_skins: async (action) => ({ tool: action.tool, status: "show_skins" }),
    // The image model draws a picture; it is kept as a file of the owner's and shown like any file. The turn
    // waits for it (some twenty seconds): the picture is what the turn answers with.
    make_picture: async (action) => {
      const r = await makePicture(action);
      if (!r.ok) return { tool: action.tool, status: "failed", error: r.error };
      return { tool: action.tool, status: "show_file", file: r.file };
    },
    show_file: async (action) => {
      const ent = entities.get({ id: action.file_id, grants: ALL_GRANTS }).entity;
      if (!ent || ent.type !== "file") return { tool: action.tool, status: "answer" };
      return { tool: action.tool, status: "show_file", file: { id: ent.id, name: ent.data.name, mime: ent.data.mime } };
    },
    remember: async (action) => {
      // Tag with source:"remember" + a topic so it shows in (and is editable from) the Settings memory
      // manager — one unified memory store the owner sees, whether a fact came from chat or the distiller.
      entities.commit({
        actor: "master",
        grants: ALL_GRANTS,
        ops: [
          {
            kind: "create",
            type: "note",
            data: {
              text: action.text,
              topic: action.topic === STYLE_TOPIC ? STYLE_TOPIC : action.topic || DEFAULT_TOPIC,
              source: "remember",
            },
          },
        ],
      });
      // Says WHAT changed: a change with no type makes every shell redraw its home and relaunch every widget
      // (seen on the first install: saving a memory flashed the whole screen).
      broadcast({ type: "data-change", ops: [{ type: "note" }] });
      return { tool: action.tool, status: "remembered", text: action.text };
    },
    forget: async (action) => {
      // Words that identify the note. Nothing, or a single character, would match nearly every note (up to
      // 200, the owner's style rules among them) — that is not "identifying" anything (AUDIT.md B15).
      const needle = String(action.text || "")
        .toLowerCase()
        .trim();
      if (needle.length < 2) return { tool: action.tool, status: "forgot", count: 0 };
      const hits = (entities.query({ filter: { type: "note", limit: 200 }, grants: ALL_GRANTS }).items || []).filter((e: any) =>
        String(e.data.text || "")
          .toLowerCase()
          .includes(needle),
      );
      for (const e of hits) entities.commit({ actor: "master", grants: ALL_GRANTS, ops: [{ kind: "archive", id: e.id }] });
      broadcast({ type: "data-change", ops: [{ type: "note" }] });
      return { tool: action.tool, status: "forgot", count: hits.length };
    },
    // Shell tools — the master reshapes the OS surface (all low-risk view config).
    set_theme: async (action) => {
      // A custom palette also drives the Home wallpaper (background="theme") so the
      // whole surface recolours — until the user picks an explicit background.
      // No mode in the action (colours whose background says neither) leaves the current mode as it is.
      patchShell({
        ...(action.value ? { theme: action.value } : {}),
        palette: action.colors || null,
        ...(action.colors ? { background: "theme" } : {}),
      });
      return { tool: action.tool, status: "shell" };
    },
    set_background: async (action) => {
      patchShell({ background: action.value });
      return { tool: action.tool, status: "shell" };
    },
    // patchShell syncs the OS language
    set_language: async (action) => {
      patchShell({ lang: action.lang });
      return { tool: action.tool, status: "shell" };
    },
    // The chat's place and size are the shell settings "dock" and "chat" (the ones the owner's drag saves).
    set_chat_position: async (action) => {
      let unused: string[] = [];
      patchShell((current: any) => {
        unused = chatPlaceUnused(current, action);
        return chatPlacePatch(current, action);
      });
      // A size or a corner that means nothing where the panel is: said, instead of a "done" that changed nothing.
      if (unused.length) broadcast({ type: "reply", text: tx("chat.place.unused", { fields: unused.join(", ") }) });
      return { tool: action.tool, status: "shell", ...(unused.length ? { unused } : {}) };
    },
    set_notify_timing: async (action) => {
      const r: any = setNotifyTiming({ quiet: action.quiet, gap: action.gap }); // {ok:false,error} or {ok:true,quiet,gap}
      if (r.ok) logActivity("notify", tx("push.timing.set", { quiet: r.quiet ? `${r.quiet.from}–${r.quiet.to}` : "—", gap: r.gap }));
      else broadcast({ type: "reply", text: r.error });
      return { tool: action.tool, status: "answer", ok: r.ok };
    },
    propose_task: async (action) => {
      const r = tasks.propose(action);
      if (!r.ok) {
        broadcast({ type: "reply", text: tx("task.propose.failed", { error: r.error }) });
        return { tool: action.tool, status: "noop", error: r.error };
      }
      logActivity("task", tx("task.proposed", { name: r.task.title, every: r.task.every }));
      return { tool: action.tool, status: "task_proposal", task: r.task, runCost: TASK_RUN_USD };
    },
    // A reminder is set at once: nothing is looked up and no model is called when its time comes, so there is
    // no card to approve. One the OS cannot keep (a time that has passed) is said in the chat.
    remind: async (action) => {
      const r = tasks.remind(action);
      if (!r.ok) {
        broadcast({ type: "reply", text: tx("remind.failed", { error: r.error }) });
        return { tool: action.tool, status: "noop", error: r.error };
      }
      logActivity(
        "task",
        tx(r.task.every ? "remind.set.every" : "remind.set", {
          text: r.task.title,
          when: action.at.replace("T", " "),
          every: r.task.every,
        }),
      );
      broadcast({ type: "tasks" });
      return { tool: action.tool, status: "answer", ok: true, task: r.task };
    },
    set_task: async (action) => {
      const r = setTask(action.id, action.action);
      if (!r.ok) broadcast({ type: "reply", text: tx("task.set.failed", { error: r.error }) });
      return { tool: action.tool, status: "answer", ok: r.ok };
    },
    set_notifications: async (action) => {
      const r = setNotifySource(action.source, action.on);
      if (r.ok) logActivity("notify", tx(r.on ? "push.src.on" : "push.src.off", { name: r.name }));
      return { tool: action.tool, status: "answer", ok: r.ok, note: r.ok ? `${r.name}: ${r.on ? "on" : "off"}` : r.error };
    },
    add_widget: async (action) => addWidget(action),
    remove_widget: async (action) => removeWidget(action),
    move_widget: async (action) => moveWidget(action),
    resize_widget: async (action) => resizeWidget(action),
    set_home: async (action) => {
      const patch: Record<string, any> = {};
      // greeting: a string sets the text (and un-hides it); `false` hides the greeting line entirely
      // (the light path previously had no way to hide it — only change the text — so "bỏ lời chào" was impossible).
      if (typeof action.greeting === "string") {
        patch.greeting = action.greeting;
        patch.homeGreeting = true;
      } else if (action.greeting === false) patch.homeGreeting = false;
      if (typeof action.show_greeting === "boolean") patch.homeGreeting = action.show_greeting;
      if (typeof action.hint === "boolean") patch.homeHint = action.hint;
      if (typeof action.clock === "boolean") patch.homeClock = action.clock;
      if (typeof action.top_clock === "boolean") patch.topClock = action.top_clock;
      if (Object.keys(patch).length) patchShell(patch);
      return { tool: action.tool, status: "shell" };
    },
    new_workspace: (action: any, dctx: any) => workspaceAction(action, dctx),
    rename_workspace: (action: any, dctx: any) => workspaceAction(action, dctx),
    delete_workspace: (action: any, dctx: any) => workspaceAction(action, dctx),
    switch_workspace: async (action) => {
      if (!entities.workspaces().some((w: any) => w.data.name === action.name))
        return { tool: action.tool, status: "failed", error: tx("err.ws.notFound", { name: action.name }) };
      patchShell({ active: action.name });
      return { tool: action.tool, status: "shell" };
    },
    // Context pack: the master DRAFTS a pack for an app from what it knows (owner memory/prefs). It is NOT
    // stored here — the owner reviews/edits/approves it in an editable card (POST /context/approve) first.
    // Returns the draft so the chat can render that card. Owner-trust gate lives at approval, not here.
    propose_connector: async (action) => proposeConnector(action),
    propose_connector_tools: async (action) => proposeConnectorTools(action),
    propose_context: async (action) => {
      const appId = action.app_id;
      const row = appId ? db.latestVersion(appId) : null;
      if (!row) return { tool: action.tool, status: "answer", error: tx("err.app.unknown") };
      return {
        tool: action.tool,
        status: "context_proposal",
        app_id: appId,
        install: row.install || "", // the approval counts for this install only (lib/app-storage.ts)
        name: db.appName(appId) || appId,
        pack: String(action.pack || "").slice(0, 8000),
        current: contextStore.get(storageName(row)) || "",
      };
    },
  };

  const dispatchAction = async (action: any, dctx: any = {}) => {
    const handler = Object.hasOwn(HANDLERS, action.tool) ? HANDLERS[action.tool] : null;
    if (handler) return handler(action, dctx);
    return { tool: "answer", status: "answer" };
  };
  return { dispatchAction };
};
