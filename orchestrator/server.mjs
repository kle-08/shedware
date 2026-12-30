// The orchestrator, assembled. createOrchestrator opens the database, builds each part from its own module
// (notifications, build flow, data, shell layout, services, …) in dependency order, registers the scheduler's
// jobs, and returns the HTTP server (http/routes.ts). The parts are factories that receive what they need;
// nothing here contains behaviour beyond the wiring, the language sync and the three nightly jobs.
import { writeJsonAtomic } from "./lib/json-file.ts";
import { announcePairingCode } from "./security/pairing.ts";
import { isPaired } from "./security/devices.ts";
import { dirname } from "node:path";
import { log } from "./lib/log.ts";
import { settings } from "./config/settings.ts";
import { paths } from "./config/paths.ts";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { openDb } from "./storage/db.mjs";
import { ensureKeys } from "./security/keys.mjs";
import { specFromRequest, specFromReport, mockBuilder, agentBuilder } from "./build/builder.mjs";
import { createBuildControl } from "./build/build-control.mjs";
import { createPendingStore } from "./build/pending-store.mjs";
import { createContextStore } from "./master/context-store.mjs";
import { ownerStyle, withoutStyle, withoutStyleOps } from "./master/owner-style.mjs";
import { createReviewStore } from "./master/review-store.mjs";
import { process_, pruneTrash, rollbackOrphanPreviews, syncInstallCodes } from "./build/pipeline.mjs";
import { closeInterruptedBuilds } from "./build/interrupted.ts";
import { makeEntities, ALL_GRANTS, SEED_WORKSPACE_NAMES } from "./storage/entities.mjs";
import { mockFetch } from "./net-mock.mjs";
// Dev/test only: when PAI_NET_MOCK is set, the net capability is served canned fixtures (no live services,
// no vault key) so the playthrough harness can exercise a real net app deterministically. net.mjs defaults
// fetchImpl to the real `fetch`, so this is `undefined` (→ real fetch) in production.
const NET_FETCH = settings.raw("PAI_NET_MOCK") ? mockFetch : undefined;
import { researchWeb } from "./master/research.mjs";
import { podmanReady } from "./runtime/services.mjs";
import { scanCandidates, staleApps, reviewApp, improveText } from "./build/improver.mjs";
import { snapshot } from "./storage/backup.mjs";
import { createScheduler } from "./runtime/scheduler.mjs";
import { everyMs } from "./runtime/app-runtime.mjs";
import { createNotifications } from "./notify/notifications.ts";
import { createTasks } from "./master/tasks.mjs";
import { distillMemory, applyMemoryOps, currentMemory } from "./master/distill.mjs";
import { makeT, setOsLang, langOf, langName, normLang, DEFAULT_LANG } from "./i18n/i18n.mjs";
import { complete } from "./llm/llm.mjs";
import { createLimits } from "./runtime/limits.ts";
import { createActivity } from "./activity/log.ts";
import { createModelSettings } from "./config/model-settings.ts";
import { createProviderSetting } from "./llm/provider-setting.ts";
import { createPictureMaker } from "./integrations/picture-maker.ts";
import { createSpeech } from "./integrations/speech.ts";
import { createPictureOrders } from "./build/pictures.ts";
import { createMadePictures } from "./files/made-pictures.ts";
import { loadR2, getBytes as r2getBytes, put as r2put } from "./storage/r2.mjs";
import { shrinkPicture } from "./files/picture-shrink.ts";
import { pictureAlpha } from "./files/picture-alpha.ts";
import { createAppMedia } from "./files/app-media.ts";
import { createAppPictures } from "./files/app-pictures.ts";
import { createUploads } from "./files/uploads.ts";
import { createCapHandlers } from "./runtime/cap-handlers.ts";
import { createDesignDrafts } from "./design/drafts.ts";
import { createAppData } from "./data/app-data.ts";
import { createShellLayout } from "./shell/layout.ts";
import { createBucketAccess } from "./integrations/bucket.ts";
import { createConnectors } from "./integrations/connectors.ts";
import { createBucketMedia } from "./integrations/bucket-media.ts";
import { createFileOps } from "./files/ai-ops.ts";
import { createServiceSockets } from "./services/sockets.ts";
import { createServices } from "./services/services.ts";
import { createBuildFlow } from "./build/flow.ts";
import { STARTER_APPS } from "./apps/starter.ts";
import { createSkins } from "./skins/skins.ts";
import { skinFile } from "./skins/bundled.ts";
import { createDispatch } from "./master/dispatch.ts";
import { createScheduleSweep } from "./runtime/schedule-sweep.ts";
import { createAppAdmin } from "./apps/admin.ts";
import { createMasterTurn } from "./master/turn.ts";
import { createApprovals } from "./approvals/approvals.ts";
import { createHttpServer } from "./http/routes.ts";
import { createBrowser } from "./browser/browser.ts";
import { createBrowserAgent } from "./browser/agent.ts";
import { MESSAGES } from "./i18n/messages/server.mjs";

// Every line the owner reads comes from the table, in the OS language (`tx`, not `t`: this file uses `t` for locals).
const tx = makeT(MESSAGES);

const PENDING_FILE = paths.state("PAI_PENDING_FILE", "pending.json");
const CONTEXT_FILE = paths.state("PAI_CONTEXT_FILE", "context-packs.json");

// The two pure flow decisions live in build/decisions.ts; re-exported here for the tests that import them from this file.
export { improveAsk, shouldVisionReview } from "./build/decisions.ts";

export const createOrchestrator = ({ useAgent = false } = {}) => {
  ensureKeys();
  // A fresh data folder (first run, or PAI_DATA_DIR pointing somewhere new) has nothing in it yet: the
  // database's folder and the registry must exist before anything is opened or saved there.
  mkdirSync(paths.registry(), { recursive: true });
  if (paths.db() !== ":memory:") mkdirSync(dirname(paths.db()), { recursive: true });
  const db = openDb(paths.db());
  const entities = makeEntities(db._db);
  entities.seedCoreTypes();
  // A fresh install starts in PAI_FIRST_LANG when it is set (test boxes and throwaway orchestrators: English).
  entities.seedDefaultShell(
    settings.raw("PAI_FIRST_LANG") ? normLang(settings.raw("PAI_FIRST_LANG")) : undefined,
    settings.raw("PAI_FIRST_LANG") ? "setting" : "default",
    settings.raw("PAI_STARTER_APPS") !== "off", // a fresh install gets the apps that come with the code (apps/starter.ts)
  );
  // The OS language lives in the shell settings entity. Every module asks i18n.mjs for it, so the server
  // mirrors it there at boot and after every write that can change it (syncLang).
  const storedLang = () => langOf(entities);
  setOsLang(storedLang());
  // The two workspaces of a fresh board carry seed names in the language of that moment
  // (entities.seedDefaultShell). One that still carries the seed name of language `from` gets the seed name
  // of `to`; a workspace the owner renamed (any other name) is never touched, and neither is one whose new
  // name is already taken.
  const renameSeedWorkspaces = (from, to) => {
    let renamed = 0;
    for (const key of Object.keys(SEED_WORKSPACE_NAMES[from] || {})) {
      const oldName = SEED_WORKSPACE_NAMES[from][key],
        newName = SEED_WORKSPACE_NAMES[to]?.[key];
      const all = entities.workspaces();
      const w = all.find((x) => x.data.name === oldName);
      if (!w || !newName || oldName === newName || all.some((x) => x.data.name === newName)) continue;
      entities.commit({ actor: "master", grants: ALL_GRANTS, ops: [{ kind: "patch", id: w.id, patch: { name: newName } }] });
      // The shell's "active" pointer addresses a workspace by name: keep it on the same workspace.
      const s = entities.shellSettings();
      if (s && s.data.active === oldName)
        entities.commit({ actor: "master", grants: ALL_GRANTS, ops: [{ kind: "patch", id: s.id, patch: { active: newName } }] });
      renamed++;
    }
    return renamed;
  };
  /** Call right after a write that may have changed the language setting; `prev` is the language before it. */
  const syncLang = (prev) => {
    const lang = storedLang();
    setOsLang(lang);
    return lang !== prev ? renameSeedWorkspaces(prev, lang) : 0;
  };
  // An install that was already switched to English before seed names followed the language.
  if (storedLang() !== DEFAULT_LANG) renameSeedWorkspaces(DEFAULT_LANG, storedLang());
  const LAYOUT_TYPES = new Set(["workspace", "shell"]);
  // pending survives restarts (persisted to disk) — an approval after a restart used to fail with "no
  // pending request" because this was a RAM-only Map. See pending-store.mjs.
  const ctx = {
    db,
    specFromRequest,
    specFromReport,
    pending: createPendingStore(PENDING_FILE),
    entities,
    // The owner's standing app-style rules — read fresh per build, handed verbatim to the build agent.
    ownerStyle: () => ownerStyle(entities, ALL_GRANTS),
    lang: () => storedLang(),
  };
  // No build is running yet, so a preview still recorded on disk belongs to a build that died with the last
  // process: take it back off the shell. (A build that waits for the owner's approval has no preview installed.)
  const rolledBack = rollbackOrphanPreviews();
  if (rolledBack.length) log.info("boot", `took ${rolledBack.length} unfinished preview(s) back off the shell: ${rolledBack.join(", ")}`);
  const resynced = syncInstallCodes(db);
  if (resynced.length)
    log.info("boot", `the registry and the shell named different installs of: ${resynced.join(", ")}; the shell follows the registry`);
  // Per-app owner-approved context packs (docs/context.md). The master DRAFTS a pack (propose_context);
  // the owner reviews/edits/approves in an app card; only then is it stored here and served at app launch.
  const contextStore = createContextStore(CONTEXT_FILE);
  // Last review_app verdict per app, in full (the activity line is clipped) — posted to chat + fed to the master.
  const reviewStore = createReviewStore(paths.state("PAI_REVIEWS_FILE", "reviews.json"));
  const builder = useAgent ? agentBuilder : mockBuilder;
  // A device is already paired: say how another one gets in (the code is asked for by its shell).
  if (isPaired()) announcePairingCode();
  const sseClients = new Set();

  const broadcast = (event) => {
    const line = `data: ${JSON.stringify(event)}\n\n`;
    for (const res of sseClients) res.write(line);
    // Every message the OS puts in the chat passes here: when nobody is looking at an OS page, it also
    // becomes a notification (chatNotice, below).
    if (event && event.type === "reply" && event.text && !event.noNotice) {
      try {
        chatNotice(event.text);
      } catch (e) {
        log.warn("server", "chatNotice failed", e);
      }
    }
  };
  // Presence, chat notices, per-source switches, quiet hours, the inbox and notifyOwner: notify/notifications.ts.
  // (broadcast, above, calls chatNotice; nothing is broadcast before this line runs.)
  const {
    push,
    setPresence,
    chatNotice,
    notifyTiming,
    setNotifyTiming,
    flushHeld,
    notifySources,
    setNotifySource,
    notifState,
    markNotifsRead,
    settleNotifs,
    notifyOwner,
    handleAppNotify,
  } = createNotifications({ db, entities, broadcast, tx });
  // A ping every 20s: the page treats a stream that stays silent as dead and opens a new one (kernel.js).
  setInterval(() => broadcast({ type: "ping" }), 20000).unref();

  // Bounds on what an app or the master may cause per second / per day: runtime/limits.ts.
  const { allowCommit, allowResearch, broadcastDataChange } = createLimits({ broadcast });

  // The activity feed and the stored 'done' line of the chat: activity/log.ts.
  const { activityRing, logActivity, sayDone, statusText } = createActivity({ broadcast, entities, tx });

  // Builds the last process did not finish: closed in the queue, and said in the chat (build/interrupted.ts).
  const interrupted = closeInterruptedBuilds({ db, logActivity, sayDone, tx });
  if (interrupted.length) log.info("boot", `closed ${interrupted.length} build(s) cut off by the restart: ${interrupted.join(", ")}`);

  // Which models the master and the build agent use, set from Settings: config/model-settings.ts.
  const { handleGetModels, handleSetModels } = createModelSettings({ logActivity, tx });
  const providerSetting = createProviderSetting({ logActivity, tx });
  // The picture maker: an image model the owner chooses, asked with a key from the vault (docs/graphics.md).
  const pictures = createPictureMaker({ tx, logActivity });
  const speech = createSpeech({ tx });

  // Deterministic scheduler (kernel). Backup is a FIXED job — it fires on its own
  // schedule regardless of the master. More jobs (overnight improve, distill,
  // reminders) register here later; discretionary ones can call the master for
  // content, but none can disable backup.
  const runBackup = async () => {
    const r = await snapshot(db);
    logActivity(
      "backup",
      tx("backup.done", {
        entities: r.entities,
        oplog: r.oplog,
        file: r.file,
        // "R2" only for a real bucket: with none, the second copy is a folder on this same machine.
        where: r.r2 ? " · R2 " + r.r2 : r.copy === "folder" ? " · local + file-store folder" : " · local",
      }),
    );
    return r;
  };
  // Nightly self-improvement pass (overnight-improver Phase 2 — the autonomy loop).
  // Deterministic kernel job: scan for apps worth improving, improve the top few
  // through the NORMAL pipeline (so fuzz still gates — a broken build installs
  // nothing), then self-review the result and log everything to the activity feed.
  // Decluttering is only SUGGESTED (deletion is destructive → owner-confirmed).
  // No auto-rollback: fuzz already blocks the dangerous case (a crash), and the
  // vision critic is too noisy to revert on automatically; versions are retained
  // so a revert stays possible on demand.
  // In-flight build ids (shared by startBuild + the nightly pass so they don't
  // double-build the same app). Declared here so the nightly job — which may fire on
  // boot via scheduler.start() — never hits a temporal-dead-zone on it.
  const inflight = new Set();
  // The ledger of running builds (apps + services) — what makes cancel_build / amend_build possible.
  const builds = createBuildControl();
  const designInflight = new Set(); // keys of designs currently being mocked — dedup rapid duplicate design_app
  const NIGHTLY_MAX = settings.num("PAI_NIGHTLY_MAX");
  const runNightly = async () => {
    // The stand-in builder (an orchestrator started without AGENT=1) does not edit an app: it writes the
    // starter template over whatever is there. A pass that "improves" installed apps with it would replace
    // each one by the template and publish that, with nobody watching. No agent, no pass.
    if (!useAgent) {
      logActivity("improve", tx("nightly.noAgent"));
      return { skipped: "no_agent" };
    }
    const candidates = scanCandidates(db)
      .filter((c) => !inflight.has(c.app_id))
      .slice(0, NIGHTLY_MAX);
    logActivity("improve", candidates.length ? tx("nightly.count", { n: candidates.length }) : tx("nightly.none"));
    for (const c of candidates) {
      const name = db.appName(c.app_id) || c.app_id;
      logActivity("improve", tx("nightly.improving", { name, reasons: c.reasons.join("; ") }));
      inflight.add(c.app_id);
      broadcast({ type: "job", app: c.app_id, status: "building" });
      try {
        // unattended: nobody is there to try a preview or answer an approval, so neither is left behind.
        const request = { kind: "modify_app", app_id: c.app_id, text: improveText(), unattended: true };
        const res = await process_(ctx, request, builder, { onProgress: () => {} });
        if (res.status !== "published") {
          logActivity("improve", `${name}: ${statusText(res.status)}${res.error ? " — " + String(res.error).slice(0, 180) : ""}`);
          continue;
        }
        broadcast({ type: "version", app: res.spec.id, version: res.spec.version });
        logActivity("improve", tx("nightly.improved", { name, version: res.spec.version }));
        const v = await reviewApp(db, c.app_id);
        logActivity(
          "review",
          !v.ok
            ? tx("review.unviewable", { name, error: v.error })
            : v.good
              ? tx("review.good", { name })
              : tx("nightly.issues", { name, issues: (v.issues || []).slice(0, 2).join("; ") }),
        );
        if (v.ok && !v.good) broadcast({ type: "review-result", result: v });
      } catch (e) {
        logActivity("improve", tx("name.error", { name, error: String((e && e.message) || e).slice(0, 180) }));
      } finally {
        inflight.delete(c.app_id);
        broadcast({ type: "job", app: c.app_id, status: "done" });
      }
    }
    const stale = staleApps(db);
    if (stale.length)
      logActivity(
        "declutter",
        tx("nightly.declutter", {
          n: stale.length,
          apps: stale
            .slice(0, 3)
            .map((s) => db.appName(s.app_id) || s.app_id)
            .join(", "),
        }),
      );
  };

  // Distill long-term memory (docs/chat-turn.md): nightly, read NEW utterances (since a cursor)
  // + recent activity, condense into durable `note` entities (source:"distill"). A tool-less claude -p
  // proposes ops; applyMemoryOps commits them deterministically. Incremental via a persisted cursor.
  const DISTILL_STATE = paths.registry("distill-state.json");
  const loadDistillCursor = () => {
    try {
      return JSON.parse(readFileSync(DISTILL_STATE, "utf8")).cursor || null;
    } catch {
      return null;
    }
  };
  const saveDistillCursor = (cursor) => {
    try {
      writeJsonAtomic(DISTILL_STATE, { cursor }, { indent: 2 });
    } catch (e) {
      log.warn("server", "writeFileSync failed", e);
    }
  };
  const runDistill = async () => {
    const cursor = loadDistillCursor();
    const q = entities.query({ filter: { type: "utterance", cursor, limit: 400 }, grants: ALL_GRANTS });
    const items = q.items || [];
    if (!items.length) return; // nothing new since last run
    const raw = items.map((e) => `${e.data.role === "user" ? "Owner" : "OS"}: ${String(e.data.text || "").slice(0, 300)}`);
    raw.push(...activityRing.slice(-20).map((a) => `[${a.kind}] ${String(a.text).slice(0, 160)}`));
    // The owner's app-style rules are theirs alone: the distiller never sees them and cannot write one.
    const current = withoutStyle(currentMemory(entities, ALL_GRANTS));
    try {
      const { ops } = await distillMemory({ current, raw, lang: storedLang() });
      const s = applyMemoryOps(entities, ALL_GRANTS, withoutStyleOps(ops));
      saveDistillCursor(items[items.length - 1].id); // advance even if ops empty (processed)
      if (s.added || s.updated || s.removed) {
        logActivity(
          "distill",
          tx("distill.done", {
            added: s.added,
            updated: s.updated ? tx("distill.updated", { n: s.updated }) : "",
            removed: s.removed ? tx("distill.removed", { n: s.removed }) : "",
          }),
        );
        broadcast({ type: "data-change", ops: [{ type: "note" }] });
      }
    } catch (e) {
      logActivity("distill", tx("distill.failed", { error: String((e && e.message) || e).slice(0, 100) }));
    }
  };

  const scheduler = createScheduler({ logActivity });
  scheduler.register("backup", 24 * 60 * 60 * 1000, runBackup);
  scheduler.register("nightly", 20 * 60 * 60 * 1000, runNightly, { hour: settings.num("PAI_NIGHTLY_HOUR") });
  scheduler.register("trash", 24 * 60 * 60 * 1000, async () => {
    // What each removed app kept elsewhere: its context pack, and the devices' copies of its storage.
    const r = await pruneTrash(db, {
      forget: (name) => {
        contextStore.remove(name);
        broadcast({ type: "storage-gone", name });
      },
    });
    if (r.apps) logActivity("delete", tx("trash.emptied", r));
    if (r.left) logActivity("delete", tx("trash.filesLeft", { n: r.left }));
  });
  scheduler.register("distill", 24 * 60 * 60 * 1000, runDistill, { hour: settings.num("PAI_DISTILL_HOUR") });
  // 60s tick so the schedule sweep (registered below, after its handlers exist) has minute granularity.
  // backup/nightly/distill stay gated by their own everyMs + hour, so the faster tick is harmless.
  // PAI_NO_JOBS=1: an instance on a copy of the data (tools/staging.mjs) runs none of them a second time.
  if (settings.raw("PAI_NO_JOBS") !== "1") scheduler.start(60 * 1000);
  // Service tier: if rootless podman is available, re-start enabled services on boot — re-opening
  // each one's data-API socket (so shared-data writes keep working after a VM reboot).
  // PAI_NO_SERVICES=1: a throwaway orchestrator (skin gate, widget-board check — a temp DB on the SAME
  // registry) must not resume the owner's services: doing so re-creates their containers bound to ITS
  // mediation sockets, which die with it and leave the real service cut off from data/net.
  if (settings.raw("PAI_NO_SERVICES") !== "1")
    podmanReady()
      .then((ok) => {
        if (ok) resumeAllServices().catch(() => {});
      })
      .catch(() => {});

  // The shell's layout (workspaces, widgets, settings) kept as entities: shell/layout.ts.
  const {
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
  } = createShellLayout({ db, entities, storedLang, syncLang, LAYOUT_TYPES, broadcast, tx });

  // The build flow: a request through the pipeline, the checks and bounded repairs after a publish, the background build with its ledger (cancel, amend), and the review: build/flow.ts.
  const {
    handleRequest,
    appsForContext,
    buildingList,
    verifyAndReport,
    startBuild,
    trackedRequest,
    importApp,
    installStarterApps,
    healApp,
    cancelBuild,
    amendBuild,
    awaitingForMaster,
    buildsForMaster,
    startReview,
  } = createBuildFlow({
    review: (id) => reviewUnderOwnersLook(id),
    db,
    entities,
    ctx,
    reviewStore,
    builder,
    useAgent,
    broadcast,
    notifyOwner,
    logActivity,
    sayDone,
    statusText,
    inflight,
    builds,
    pinAppWidget,
    tx,
  });

  // A design review pictures the app under the look the owner has applied, not the default one (the look in
  // use is the one the owner signed for — skins.ts).
  const reviewUnderOwnersLook = (id) => {
    const look = readActiveSkin();
    return reviewApp(db, id, { skinPath: look ? skinFile(look, "skin.js") : null });
  };
  // …and a NEW app's preview gets one inside its build, before the owner approves (pipeline.mjs designPass).
  // PAI_REVIEW_FIX_ROUNDS=0 turns it off.
  if (settings.num("PAI_REVIEW_FIX_ROUNDS") > 0) ctx.designReview = reviewUnderOwnersLook;
  // Skins: building a new look for the shell, repairing a broken one, which one is active, and deleting one:
  // skins/skins.ts.
  const {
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
  } = createSkins({
    broadcast,
    logActivity,
    sayDone,
    useAgent,
    tx,
  });

  // The entity data API for apps, the master's data edits, the owner's data browser and the app key-value store: data/app-data.ts.
  const {
    appGrants,
    handleExportEntity,
    handleDataEdit,
    orphanedTypes,
    handleDataDelete,
    handleDataCatalog,
    handleDataList,
    handleDataRestore,
    handleDataItem,
    handleAppKvGet,
    handleAppKvSet,
    handleOrganizeFiles,
    handleData,
  } = createAppData({ db, entities, broadcast, allowCommit, broadcastDataChange, logActivity, tx });

  // Design drafts (mock first, build after the owner's go-ahead): design/drafts.ts.
  const {
    handleDesignSave,
    handleDesignGet,
    handleDesignList,
    waitingDesigns,
    handleDesignDelete,
    handleDesignGenerate,
    handleDesignPromote,
  } = createDesignDrafts({ db, entities, broadcast, builds, startBuild, tx });

  // The ai / net / file capability handlers (caps, allowlist and daily caps enforced here): runtime/cap-handlers.ts.
  const { handleAiAsk, handleNetGet, handleNetPost, handleNetRequest, handleFileOp } = createCapHandlers({ db, tx, NET_FETCH });

  // ── The master's recurring tasks (tasks.mjs, docs/tasks.md): a stored instruction the owner approved, run
  // on its interval — look it up on the web, tell the owner only when it is worth telling.
  const TASK_RUN_USD = settings.num("PAI_TASK_RUN_USD"); // what one run costs, for the approval card's estimate
  const tasks = createTasks({
    file: paths.state("PAI_TASKS_FILE", "tasks.json"),
    research: (query) => researchWeb({ query, lang: storedLang() }),
    judge: (prompt) => complete({ prompt, maxTokens: 700, timeoutMs: 60000 }),
    langName: () => langName(storedLang()),
    newId: () => "t-" + entities.ulid().slice(0, 10).toLowerCase(),
    onEvent: ({ kind, task, title, body }) => {
      // Into the chat (kept, so it is there after a reload) and to the owner's devices as ONE notification —
      // not a second one through the chat path.
      const text =
        kind === "reminder"
          ? tx("remind.said", { text: title })
          : kind === "result"
            ? `**${task.title}** — ${title}${body ? "\n\n" + body : ""}`
            : kind === "paused"
              ? tx("task.paused", { name: task.title, error: body })
              : tx("task.ended", { name: task.title });
      try {
        entities.commit({ actor: "master", grants: ALL_GRANTS, ops: [{ kind: "create", type: "utterance", data: { role: "os", text } }] });
      } catch (e) {
        log.warn("server", "entities.commit failed", e);
      }
      broadcast({ type: "reply", text, noNotice: true });
      broadcast({ type: "tasks" });
      logActivity("task", kind === "result" ? `${task.title}: ${title}` : text);
      if (kind === "reminder") {
        // Its own switch, and on time: the owner chose that time, so quiet hours and the gap do not hold it.
        notifyOwner({
          source: "os:reminders",
          os: true,
          timed: true,
          tag: "task-" + task.id,
          perHour: 60,
          perDay: 300,
          title: tx("remind.push.title"),
          body: title,
        });
        return;
      }
      notifyOwner({
        source: "os:tasks",
        os: true,
        tag: "task-" + task.id,
        perHour: 30,
        perDay: 120,
        title: kind === "result" ? `${task.title}: ${title}` : task.title,
        body: kind === "result" ? body : text,
      });
    },
  });
  const decideTask = (id, approve) => {
    const r = tasks.decide(id, approve);
    if (r.ok) {
      logActivity("task", tx(approve ? "task.approved" : "task.refused", { name: r.task.title }));
      broadcast({ type: "tasks" });
      if (approve) tasks.sweep().catch(() => {});
    }
    return r;
  };
  const setTask = (id, action) => {
    const r = tasks.set(id, action);
    if (r.ok) {
      logActivity(
        "task",
        tx("task." + (action === "delete" ? "deleted" : action === "pause" ? "pausedBy" : "resumed"), { name: r.task.title }),
      );
      broadcast({ type: "tasks" });
      if (action === "resume") tasks.sweep().catch(() => {});
    }
    return r;
  };
  let taskSweeping = false;
  scheduler.register("tasks-sweep", 60 * 1000, async () => {
    if (taskSweeping) return;
    taskSweeping = true;
    try {
      await tasks.sweep();
    } finally {
      taskSweeping = false;
    }
  });
  // Reminders are told by their own job, so a slow web lookup of a task above never makes one late. Half the
  // tick as its interval: it runs on every tick (a job is skipped when the timer comes a few ms early).
  scheduler.register("reminders", 30 * 1000, () => tasks.remindDue());
  scheduler.register("notify-flush", 60 * 1000, () => flushHeld());

  // Owner uploads (single-shot and chunked) into the file store or an app's namespace: files/uploads.ts.
  const { handleUpload, storeOwnerFile, handleUploadToApp, handleUploadInit, handleUploadPart, handleUploadComplete, handleUploadAbort } =
    createUploads({
      db,
      entities,
      broadcast,
      logActivity,
      tx,
    });

  // The media capability (signed streaming URLs for an app's own large files): files/app-media.ts.
  const { mediaSecret, safeKey, handleAppMediaUrl, handleAppMedia } = createAppMedia({ db, tx });
  // Pictures that belong to an app, served to that app by name (docs/graphics.md): files/app-pictures.ts.
  const appPictures = createAppPictures({ mediaSecret, tx });
  // A build that passed gets the pictures its app asks for (build/pictures.ts).
  const pictureOrders = createPictureOrders({
    maker: pictures,
    appPictures,
    shrink: (png, frames, rows) => shrinkPicture(png, frames, undefined, rows),
    shapeError: () => tx("picture.shape"),
    alpha: (png) => pictureAlpha(png),
  });
  ctx.makePictures = pictureOrders.fulfil;
  // A picture the owner asks the assistant for, kept as one of their files (files/made-pictures.ts).
  const { makePicture } = createMadePictures({
    entities,
    maker: pictures,
    store: loadR2,
    put: r2put,
    getBytes: r2getBytes,
    broadcast,
    logActivity,
    tx,
  });

  // The external-bucket capability (an app reaching the owner's own cloud bucket through the OS): integrations/bucket.ts.
  const { BUCKETS_REGISTRY, bucketContext, handleBucketOp } = createBucketAccess({ db, ctx, tx });

  // Connectors (OS-mediated external services, HTTP and MCP): integrations/connectors.ts.
  const {
    MCP_REGISTRY,
    CONNECTORS_REGISTRY,
    listConnectors,
    proposeConnector,
    proposeConnectorTools,
    reportConnector,
    handleConnectorRegister,
    handleConnectorTools,
    handleConnectorRemove,
    handleConnectorOp,
    handleConnectorTry,
  } = createConnectors({ db, entities, ctx, broadcast, logActivity, tx });

  // Scheduled app runs: the background runner and the sweep that wakes apps whose interval has passed: runtime/schedule-sweep.ts.
  const { runner, sweepScheduled } = createScheduleSweep({
    db,
    entities,
    broadcast,
    notifyOwner,
    logActivity,
    scheduler,
    appGrants,
    handleAppKvSet,
    handleData,
    handleAiAsk,
    handleNetGet,
    handleNetPost,
    handleNetRequest,
    handleFileOp,
    handleBucketOp,
    handleConnectorOp,
    tx,
  });

  // Streaming from an external bucket through signed URLs, and bucket registration: integrations/bucket-media.ts.
  const { handleBucketMediaUrl, handleBucketMedia, handleBucketRegister } = createBucketMedia({
    ctx,
    logActivity,
    mediaSecret,
    safeKey,
    BUCKETS_REGISTRY,
    bucketContext,
    tx,
  });

  // What the master does with a stored file (read, edit, revert, process, import, export): files/ai-ops.ts.
  const { startFileRead, startFileEdit, startRevert, startFileProcess, startImport, startExport, startExportPdf } = createFileOps({
    entities,
    broadcast,
    logActivity,
    sayDone,
    tx,
  });

  // The three mediation sockets a service container gets (data, net, bucket): services/sockets.ts.
  const { openDataSocket, closeDataSocket, openNetSocket, closeNetSocket, openBucketSocket, closeBucketSocket } = createServiceSockets({
    logActivity,
    handleData,
    BUCKETS_REGISTRY,
    tx,
  });

  // The vault's owner-facing side and the service tier (launch, state, secrets, build, modify, config, catalog): services/services.ts.
  const {
    launchApprovedService,
    serviceState,
    vaultItems,
    offerSecrets,
    askSecrets,
    handleSecretSet,
    handleSecretDelete,
    serviceReport,
    resumeAllServices,
    startServiceBuild,
    startServiceModify,
    restartService,
    setServiceConfig,
    startCatalogService,
  } = createServices({
    db,
    entities,
    ctx,
    broadcast,
    logActivity,
    builds,
    BUCKETS_REGISTRY,
    MCP_REGISTRY,
    CONNECTORS_REGISTRY,
    reportConnector,
    openDataSocket,
    closeDataSocket,
    openNetSocket,
    closeNetSocket,
    openBucketSocket,
    closeBucketSocket,
    tx,
  });

  // Deleting an app and the full reset (both owner-signed): apps/admin.ts.
  const { handleDelete, handlePurge, handleTrashList, handleRestore, handlePurgeApp } = createAppAdmin({
    db,
    entities,
    storedLang,
    broadcast,
    logActivity,
    orphanedTypes,
    patchShell,
    removeWidgetsForApp,
    restoreWidgetsForApp,
    forget: contextStore.remove,
    pending: ctx.pending,
    builds,
    settleNotifs,
    sayDone,
    tx,
  });

  // Carrying out one validated action of the master's plan: master/dispatch.ts.
  // The built-in browser (issue #137): the owner's and the assistant's, each with its own profile
  // (browser/browser.ts), and the agent that drives the assistant's during a run the owner started (browser/agent.ts).
  const browser = createBrowser({ tx });
  const masterBrowser = createBrowser({ tx, profile: "master" });
  const browserAgent = createBrowserAgent({
    browser: masterBrowser,
    tx,
    lang: () => langName(langOf(entities)),
    broadcast,
    sayDone,
    logActivity,
    notifyOwner,
    saveFile: (bytes, name, mime) => storeOwnerFile(bytes, name, mime, "browse.saved.log"),
  });

  const { dispatchAction } = createDispatch({
    proposeBrowse: browserAgent.propose,
    db,
    entities,
    contextStore,
    pending: ctx.pending,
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
    drawIcon: pictureOrders.drawIcon,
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
    tx,
  });

  // One chat turn: gather what the master needs to know, ask it for a plan, carry the plan out: master/turn.ts.
  const { handleSay } = createMasterTurn({
    browserTasks: browserAgent.recent,
    db,
    entities,
    reviewStore,
    broadcast,
    notifyTiming,
    notifySources,
    allowResearch,
    activityRing,
    logActivity,
    appsForContext,
    awaitingForMaster,
    buildsForMaster,
    dispatchAction,
    waitingDesigns,
    tasks,
    BUCKETS_REGISTRY,
    listConnectors,
    serviceState,
    tx,
  });

  // The owner's signed approval of a pending build, service or capability change: approvals/approvals.ts.
  const { handleApproval } = createApprovals({
    db,
    ctx,
    broadcast,
    logActivity,
    verifyAndReport,
    pinAppWidget,
    launchApprovedService,
    serviceState,
    offerSecrets,
    serviceReport,
    settleNotifs,
    tx,
  });

  // The HTTP server: the service proxy and every route: http/routes.ts.
  const { server } = createHttpServer({
    db,
    entities,
    ctx,
    contextStore,
    builder,
    sseClients,
    broadcast,
    push,
    setPresence,
    notifyTiming,
    setNotifyTiming,
    notifySources,
    setNotifySource,
    notifState,
    markNotifsRead,
    notifyOwner,
    handleAppNotify,
    activityRing,
    logActivity,
    handleGetModels,
    handleSetModels,
    ...providerSetting,
    handlePictureUrl: appPictures.handlePictureUrl,
    handlePicture: appPictures.handlePicture,
    handleIconUrls: appPictures.handleIconUrls,
    handleGetPictures: pictures.handleGetPictures,
    handleSetPictures: pictures.handleSetPictures,
    handleGetPictureModels: pictures.handleGetPictureModels,
    handleSpeechState: speech.handleSpeechState,
    handleTranscribe: speech.handleTranscribe,
    runBackup,
    builds,
    runNightly,
    runDistill,
    shellState,
    handleShellCommit,
    patchShell,
    workspaceOp,
    buildingList: () => [...buildingList(), ...skinJobs()], // a skin build is building too (skins.ts)
    skinJobs,
    trackedRequest,
    importApp,
    healApp,
    cancelBuild,
    amendBuild,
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
    handleExportEntity,
    handleDataDelete,
    handleDataCatalog,
    handleDataList,
    handleDataRestore,
    handleDataItem,
    handleAppKvGet,
    handleAppKvSet,
    handleOrganizeFiles,
    handleData,
    handleDesignSave,
    handleDesignGet,
    handleDesignList,
    handleDesignDelete,
    handleDesignGenerate,
    handleDesignPromote,
    handleAiAsk,
    handleNetGet,
    handleNetPost,
    handleNetRequest,
    handleFileOp,
    TASK_RUN_USD,
    tasks,
    decideTask,
    setTask,
    handleUpload,
    handleUploadToApp,
    handleUploadInit,
    handleUploadPart,
    handleUploadComplete,
    handleUploadAbort,
    handleAppMediaUrl,
    handleAppMedia,
    handleBucketOp,
    listConnectors,
    handleConnectorRegister,
    handleConnectorTools,
    handleConnectorRemove,
    handleConnectorOp,
    handleConnectorTry,
    runner,
    handleBucketMediaUrl,
    handleBucketMedia,
    handleBucketRegister,
    startExport,
    serviceState,
    vaultItems,
    handleSecretSet,
    handleSecretDelete,
    restartService,
    handleDelete,
    handlePurge,
    handleTrashList,
    handleRestore,
    handlePurgeApp,
    handleSay,
    handleApproval,
    browser,
    masterBrowser,
    browserAgent,
    tx,
  });

  // A new install gets the apps that come with the code, once (apps/starter.ts): the shell made as a new install
  // says they are still to come ("pending"). When the attempt ends it is written down as done, so that an app
  // the owner deletes later never comes back at a start. An app that could not be installed (the machine was
  // not ready to build yet) is owed: the next start tries those again, and only those, up to STARTER_TRIES
  // starts in all. A start that was cut short tries again too.
  const STARTER_TRIES = 3;
  const starterApps = async (apps = STARTER_APPS, root = undefined) => {
    const mark = entities.shellSettings()?.data?.starter;
    const owed = mark === "pending" ? apps.map((a) => a.id) : Array.isArray(mark?.left) ? mark.left.map(String) : null;
    if (!owed) return [];
    const tries = (Number(mark?.tries) || 0) + 1;
    let out = [];
    let left = owed;
    try {
      out = await installStarterApps(
        apps.filter((a) => owed.includes(a.id)),
        root,
      );
      left = out.filter((r) => r.status !== "published" && r.status !== "exists").map((r) => r.id);
    } finally {
      patchShell({ starter: left.length && tries < STARTER_TRIES ? { left, tries } : "done" });
    }
    return out;
  };
  server.once("listening", () => {
    starterApps().catch((e) => log.warn("server", "the starter apps were not installed", e));
  });

  return { server, db, ctx, broadcast, entities, runner, sweepScheduled, tasks, flushHeld, runNightly, healApp, starterApps };
};
