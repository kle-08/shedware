// Shell: an LLM-managed tiling workspace (docs/design/shell.md). Everything is data —
// workspaces/panels/theme/background are entities read from the orchestrator; the
// "Máy" panel is the one chat surface. Reuses the app sandbox, card/canvas
// renderers, bundle verification, and the device key.
// The PRESENTATION layer (S5). All infra + security + signing comes from the KERNEL via
// OS.* — the presentation never imports sandbox/verify/device/store directly. (renderers
// are pure view helpers, fine to import.) See docs/design/shell-self-update.md.
import { applyMotion, move } from "./motion.js";
import { renderDevices, revealPairingCode } from "./devices-ui.js";
import { OS } from "./kernel.js";
import { renderTree } from "./renderer.js";
import { drawScene } from "./canvas.js";
// The SKIN (regenerable look: chrome + rail + stage/home/widgets) is a separate module the
// master may rewrite (S5 Phase 3, tiers 0-2). This CORE owns everything functional and feeds
// the skin a `core` services object. The baseline skin is imported statically (the dev floor);
// a master-built skin version is loaded by URL at boot (loadSkin). `skin` is set in boot.
import { initSkin as baselineInitSkin } from "./skin.js";
import { missingDesigns, anySince } from "./reconcile.js";
import { I18N, t, applyI18n, getLang, setLang } from "./i18n.js";
import {
  sizeBox,
  boardCols,
  isWidgetSize,
  layoutPanels,
  isFree,
  resolveWant,
  CELL,
  GAP,
  DEFAULT_APP_SIZE,
  DEFAULT_LENS_SIZE,
} from "./widget-sizes.mjs";
import { S } from "./state.js";
import {
  PAGE_ID,
  closeActivity,
  closeNotifs,
  loadNotifs,
  markNotifsRead,
  pushActivity,
  renderActivity,
  renderAttention,
  renderNotifs,
  sayPresence,
  toggleActivity,
  toggleNotifs,
} from "./activity.js";
import { api, isBadSignature, openChatSettings, ORCH_URL, rePairDevice, showModelName } from "./api.js";
import { findInstalled } from "./app-sheet.js";
import { actionCard, browseCard, surfacePending } from "./cards.js";
import {
  afterActivityChange,
  afterDockChange,
  appReadyCard,
  applyMaySize,
  bubble,
  buildCardPhase,
  chatObserver,
  chatToEnd,
  clearBuildCard,
  clearDesignProgressCard,
  clearOsJobCard,
  syncChatButton,
  designCard,
  filterThread,
  handleResult,
  layoutChat,
  onSay,
  phaseLabel,
  pinChatEndAtBoot,
  reconcileBuildCard,
  renderResearch,
  setMayStatus,
  setupMayResize,
  setupScrollEnd,
  shownDock,
  showMayTab,
  syncDesignCards,
  sysLine,
  toggleMaySearch,
  updateActBadge,
} from "./chat.js";
import { applyPhoneClass, designWins, isPhone, openDesignPreview, renderDesignBar, toggleTile } from "./design-pane.js";
import { $, el, toast } from "./dom.js";
import { openBrowser } from "./browser-pane.js";
import { clearPending, closeFiles, renderFiles, setPending, toggleFiles, uploadToFolder } from "./files-ui.js";
import { appIconEl, closeLauncher, installedApps, nameOf, toggleLauncher } from "./launcher.js";
import { pushRefresh } from "./push-ui.js";
import { observeRail } from "./rail.js";
import { IC, askConfirm, iconBtn, lineIcon, openSettings, pill, smallBtn } from "./settings.js";
import { openApp } from "./share-dnd.js";
import { getShellState, pushThemeToApps, shellCommit, shellQuery } from "./shell-state.js";
import { browserRegion } from "./region.js";
import { browserLang } from "./lang.js";
import { mountWidgetApp, renderStageFresh, showActiveStage } from "./stage.js";
import { openAppById, renderTasks } from "./tasks-ui.js";
import { clearWidgetApps, layoutBoard, resolveWants, widgetApps, withBoard } from "./widgets.js";
import { appsForChange } from "./data-refresh.js";
import { appWins, isPaneId, renderCtxChip, restoreSession, syncWsWindows, sysCard } from "./windows.js";
import { checkModel, showModelStatus } from "./model-notice.js";
import { showWelcome } from "./welcome.js";
import { setupVoice, stopVoice, voiceWay } from "./voice.js";
import { setupChatButton } from "./chat-button.js";
import { setupKeyboard } from "./keyboard.js";
import { clearAppStorage } from "./store.js";
// ---------- purge (dev reset, triggered from the rail) ----------
const doPurge = async () => {
  if (!(await askConfirm({ title: t("purge.title"), body: t("purge.body"), ok: t("purge.ok"), danger: true }))) return;
  const run = () => OS.sign("purge:all").then((signature) => api("/purge", { signature }));
  try {
    let r = await run();
    if (isBadSignature(r)) {
      await rePairDevice(ORCH_URL);
      r = await run();
    }
    if (r.ok) {
      localStorage.removeItem("pai-session");
      location.reload();
    } else sysLine(t("purge.fail", { err: r.error || "" }), "error");
  } catch (e) {
    sysLine(t("purge.fail", { err: e }), "error");
  }
};
export const activeWs = () => S.workspaces.find((w) => w.name === S.shell.active) || S.workspaces[0];

// CORE-owned wallpaper-image layer — skin-independent. A fixed backmost div painted from an uploaded
// file; when active, a kernel-level CSS rule forces the skin's opaque surfaces transparent so the photo
// shows through under ANY skin (no skin rebuild needed). Turned on by shell.background === "image:<file_id>".
const ensureBgLayer = () => {
  let bg = document.getElementById("os-bg");
  if (!bg) {
    bg = document.createElement("div");
    bg.id = "os-bg";
    bg.setAttribute("aria-hidden", "true");
    document.body.insertBefore(bg, document.body.firstChild);
  }
  return bg;
};
const applyBgImage = () => {
  const bg = ensureBgLayer();
  const v = typeof S.shell.background === "string" ? S.shell.background.trim() : "";
  // "image:<id>" = one fixed wallpaper. "random:<id>,<id>,…" = pick a RANDOM one each time the shell
  // loads (a skin can't do this — CORE re-asserts the wallpaper after the skin, so rotation lives here).
  let id = null;
  const mi = v.match(/^image:(.+)$/);
  const mr = v.match(/^random:(.+)$/);
  if (mi) id = mi[1].trim();
  else if (mr) {
    const ids = mr[1]
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    if (ids.length) id = ids[Math.floor(Math.random() * ids.length)];
  }
  if (id) {
    bg.style.backgroundImage = `url("${ORCH_URL}/file/blob/${encodeURIComponent(id)}")`;
    $("#os")?.classList.add("has-bg-image");
  } else {
    bg.style.backgroundImage = "";
    $("#os")?.classList.remove("has-bg-image");
  }
  // Prewarm the WHOLE rotation into the SW cache (once) so every future random pick is instant — not just
  // the one shown now. Image() requests match the CSS background request the SW caches.
  if (mr && !S.bgPrewarmed) {
    S.bgPrewarmed = true;
    for (const wid of mr[1]
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean))
      new Image().src = `${ORCH_URL}/file/blob/${encodeURIComponent(wid)}`;
  }
};
// Everything about the shell EXCEPT where tiles sit on the board (panel.at / panel.want). Two states with the
// same key differ only in tile places — which needs the board re-laid out, not the stage rebuilt.
const shellKeyWithoutPlaces = (settings, wss) =>
  JSON.stringify([
    settings,
    (wss || []).map((w) => ({ ...w, panels: (w.panels || []).map(({ at: _a, want: _w, br: _b, ...rest }) => rest) })),
  ]);
const refreshShell = async () => {
  const before = shellKeyWithoutPlaces(S.shell, S.workspaces);
  const beforeNoActive = shellKeyWithoutPlaces({ ...S.shell, active: "" }, S.workspaces);
  try {
    const s = await getShellState();
    S.shell = { ...S.shell, ...s.settings };
    setLang(S.shell.lang);
    S.workspaces = s.workspaces || [];
  } catch {
    /* offline: keep current */
  }
  // Only tile places changed (a drag, or a move the master asked for): move the tiles. Do NOT re-render the
  // stage — that tears down and relaunches every widget app, and each relaunch refetches its data (a news
  // widget burned its API quota on tile drags).
  const onlyActiveChanged =
    beforeNoActive === shellKeyWithoutPlaces({ ...S.shell, active: "" }, S.workspaces) && S.stageWs !== (activeWs()?.id || null);
  const boards = [...document.querySelectorAll("#stage .w-board")];
  if (boards.length && before === shellKeyWithoutPlaces(S.shell, S.workspaces)) {
    for (const row of boards) {
      layoutBoard(row);
      resolveWants(row).catch(() => {});
    }
    return;
  }
  applyI18n(); // translate CORE chrome to shell.lang (runs on boot + every shell-change)
  S.skin.applyChrome();
  applyMotion();
  // The chat's place may be among what changed (saved in Settings together with a theme): the panel is laid
  // out again here too. Only the class changed before, so on another device the panel stayed where it was.
  if (S._placeMayHandle) afterDockChange();
  applyBgImage(); // re-assert AFTER the skin sets its wallpaper, so a photo bg wins under any skin
  pushThemeToApps(); // theme may have changed → recolor open app windows live (widgets re-mount below)
  S.skin.renderRail();
  // Only the workspace on screen changed (the assistant switched it): show its kept stage, relaunch nothing.
  if (onlyActiveChanged) await showActiveStage();
  else await renderStageFresh();
  syncWsWindows(); // the active workspace may have changed (the assistant switched it)
};
export const switchWs = (name) => {
  // The new workspace slides in from the side it stands on in the rail (below the old one: from the right),
  // so going there and back reads as moving between places.
  const order = S.workspaces.map((w) => w.name);
  const dir = order.indexOf(name) >= order.indexOf(S.shell.active) ? 1 : -1;
  if (name !== S.shell.active)
    move(
      $("#stagewrap"),
      [
        { opacity: 0, transform: `translateX(${dir * 28}px)` },
        { opacity: 1, transform: "none" },
      ],
      220,
    );
  S.shell.active = name;
  shellCommit([{ kind: "patch", id: shellId(), patch: { active: name } }]).catch(() => {});
  S.skin.renderRail();
  showActiveStage()
    .catch(() => {})
    .then(() => syncWsWindows()); // its kept stage if it has one: widgets do not relaunch
  syncWsWindows(); // each workspace shows its own windows
};
export const shellId = () => S._shellId;
// The first time the OS is opened it takes what the browser says (js/region.js): the language, when nobody
// chose one yet (the seed marks it "default"), and the owner's region. Once — after that both are the owner's,
// changed in Settings.
const adoptBrowserDefaults = async () => {
  const patch = {};
  if (S.shell.langFrom === "default") Object.assign(patch, { lang: browserLang(), langFrom: "browser" });
  if (!S.shell.region || typeof S.shell.region !== "object") patch.region = browserRegion();
  if (!Object.keys(patch).length || !shellId()) return;
  try {
    await shellCommit([{ kind: "patch", id: shellId(), patch }]);
    const langChanged = patch.lang && patch.lang !== S.shell.lang;
    Object.assign(S.shell, patch);
    setLang(S.shell.lang);
    if (langChanged) location.reload(); // the screen was drawn in the seed's language
  } catch {
    /* the orchestrator is unreachable or refused: try again next time */
  }
};

// The skin list (Settings → Configurations). Lists the dev baseline + every known/available skin, marks
// the active one, and previews+applies on tap — so the owner can ALWAYS change the shell or go back to the
// original, not only when a transient offer card happens to be sitting in the chat. A skin that is not in use
// can be deleted here, for every device (issue #95).
/** The skin list on screen, if any: drawn again when a skin is deleted (here or on another device). */
// The skin lists on screen (the picker, the one in the chat): drawn again when a skin is deleted or one is refused.
const skinListViews = new Map();
// The number of the last draw started on each list: an answer that comes back after a later draw began is dropped.
const skinListDraws = new WeakMap();
const redrawSkinLists = () => {
  for (const [grid, onPick] of [...skinListViews]) {
    if (grid.isConnected) renderSkinList(grid, onPick);
    else skinListViews.delete(grid);
  }
};
/**
 * The skins that come with the code, as rows of the list: `bundled` of GET /skins, each named in this language.
 * @param {unknown} list
 * @returns {Array<{id:string, label:string, bundled:true}>}
 */
const bundledLooks = (list) =>
  (Array.isArray(list) ? list : [])
    .filter((s) => s && typeof s.id === "string" && s.name)
    .map((s) => ({ id: s.id, label: String(s.name[getLang()] || s.name.en || s.id), bundled: true }));
export const renderSkinList = async (grid, onPick) => {
  skinListViews.set(grid, onPick);
  const draw = (skinListDraws.get(grid) || 0) + 1;
  skinListDraws.set(grid, draw);
  // A list already on screen keeps its rows until the answer is there: emptied first, the pane lost its
  // scroll position at every deletion.
  if (!grid.querySelector(".skin-card")) grid.replaceChildren(el("div", "set-empty", t("skins.loading")));
  let pend = [];
  // The skin the orchestrator holds as applied: undefined = not known (offline), null = none signed for yet.
  let applied;
  // The skin the orchestrator names as in use (the applied one, or the one last reported before skins were shared).
  let inUse = null;
  // The skins the orchestrator still stores: anything but a list = not known, and then nothing is hidden.
  let stored;
  // The skins that have a small picture of themselves (the gate takes one when a skin is built).
  let previews = [];
  // The skins that come with the code: listed after the built-in look, each under its name in the owner's language.
  let bundled = [];
  try {
    const r = await api("/skins");
    pend = (r && r.pending) || [];
    if (r && r.ok) {
      applied = r.applied || null;
      inUse = r.active || null;
      stored = r.stored;
      previews = Array.isArray(r.previews) ? r.previews : [];
      bundled = bundledLooks(r.bundled);
      // Known to this device from now on: the review and the boot look a skin up among the ones it knows, and
      // one it does not know is drawn as the built-in look.
      for (const s of bundled) registerSkinVersion(s.id, s.label);
    }
  } catch {
    /* the orchestrator is unreachable or refused: what is on screen stays as it is */
  }
  // A later draw of this list began meanwhile (a skin was deleted): its answer is the newer one, this one
  // could put a deleted skin back.
  if (skinListDraws.get(grid) !== draw) return;
  const active = activeSkinId();
  const seen = new Set();
  const items = [SKIN_BASELINE];
  for (const s of [...bundled, ...pend, ...skinVersions()]) {
    if (!s || !s.id || s.id === "baseline" || seen.has(s.id)) continue;
    seen.add(s.id);
    if (skinIsGone(s.id, stored)) continue; // deleted: only its stale offer is left
    items.push(s);
  }
  grid.replaceChildren();
  for (const s of items) {
    const isActive = s.id === active;
    const rendered = s.id === S._renderedSkinId; // actually showing on screen right now
    // A card: the picture first (people pick a look by its layout and theme, not by its name), then the name.
    const card = el("div", "skin-card" + (isActive ? " active" : ""));
    card.dataset.skin = s.id;
    const thumb = el("div", "skin-thumb");
    // The built-in look's picture comes with the shell (made the same way: docs/shell.md).
    if (s.id === "baseline" || previews.includes(s.id)) {
      const img = /** @type {HTMLImageElement} */ (el("img"));
      img.alt = "";
      img.loading = "lazy";
      img.src =
        s.id === "baseline"
          ? new URL("../icons/look-baseline.jpg", import.meta.url).href
          : `${ORCH_URL}/presentations/${encodeURIComponent(s.id)}/preview.jpg`;
      thumb.append(img);
    }
    const name = el("div", "skin-card-title", s.label || s.id);
    name.title = s.id === "baseline" ? t("skins.baseline.desc") : s.label || s.id; // the whole name, when it is cut
    const state = el("div", "skin-card-state");
    if (isActive) state.append(pill(t(rendered ? "skins.active" : "skins.unloaded"), rendered ? "ok" : "warn"));
    const side = el("div", "skin-card-side");
    card.append(thumb, name, state, side);
    // Active AND rendered AND the one every device follows → nothing to do. Active here but not the
    // orchestrator's applied skin (chosen before skins were shared, or after a revert on this device) → offer
    // to make it the one for every device. Active but NOT rendered (a transient load miss) → retry, not a dead
    // "in use". Otherwise "use".
    const everywhere = applied === undefined || (applied ? applied.id === s.id : s.id === "baseline");
    const settled = isActive && rendered && everywhere;
    const use = smallBtn(
      t(
        settled
          ? "skins.btn.active"
          : isActive && rendered
            ? "skins.btn.share"
            : isActive
              ? "skins.btn.retry"
              : s.id === "baseline"
                ? "skins.btn.baseline"
                : "skins.btn.use",
      ),
      settled ? "" : "primary",
    );
    use.disabled = settled;
    use.onclick = () => {
      onPick?.();
      if (s.id !== "baseline") {
        previewSkin(s.id, s.label);
        return;
      } // preview → owner-confirm apply → caches locally → sticks
      // The built-in skin is the floor: this device goes back to it at once, whatever the orchestrator
      // answers. It is also signed for, so the other devices follow; if that fails, they keep their skin and
      // this device does not take the shared one again until it changes.
      skinLsSet("skin.active", "baseline");
      if (applied) skinLsSet(SKIN_SYNCED, appliedStamp(applied));
      use.disabled = true;
      applySkinOnServer("baseline")
        .catch(() => {})
        .then(() => {
          // Inside a review only the frame would reload: the shell that owns the review does it instead.
          if (inSkinReview()) tellReviewHost("baseline", "baseline");
          else location.reload();
        });
    };
    side.append(use);
    // Delete: never the built-in skin, the skin this device runs or shows, or the one the orchestrator holds
    // as in use (it refuses those too). Not offered while the orchestrator cannot be asked.
    // (`stored` missing: an orchestrator from before skins could be deleted.)
    const kept = isActive || rendered || s.id === inUse || (applied && applied.id === s.id);
    if (s.id !== "baseline" && !s.bundled && !kept && applied !== undefined && Array.isArray(stored)) {
      const del = iconBtn(IC.trash, t("skins.delete"), "danger skin-del");
      del.onclick = () => deleteSkin(s.id, s.label || s.id, del);
      side.append(del);
    }
    grid.append(card);
  }
};
/**
 * The owner deletes a skin: the kernel's dialog asks and signs "delete-skin:<id>", the orchestrator deletes
 * it for every device, and this device forgets it.
 * @param {string} id
 * @param {string} name what the owner knows it as
 * @param {HTMLButtonElement} btn the button that was pressed
 */
const deleteSkin = async (id, name, btn) => {
  const sig = await OS.confirm(t("skins.del.title"), t("skins.del.body", { name }), `delete-skin:${id}`, true);
  if (!sig) return;
  btn.disabled = true;
  const send = async (signature) => api("/skin/delete", { id, signature });
  let r;
  try {
    r = await send(sig);
    if (isBadSignature(r)) {
      await rePairDevice(ORCH_URL);
      r = await send(await OS.sign(`delete-skin:${id}`));
    }
  } catch (e) {
    r = { ok: false, error: String((e && e.message) || e) };
  }
  if (r && r.ok) {
    toast(t("skins.deleted"), name);
    skinDeleted(id);
  } else {
    btn.disabled = false;
    toast(t("skins.del.fail"), String((r && r.error) || "").slice(0, 160));
    // What was refused may be news (the skin was applied on another device meanwhile): draw the list again.
    redrawSkinLists();
  }
};
// ---------- SSE ----------
export const subscribe = () => {
  OS.subscribe(async (d) => {
    if (d.type === "sse-open") {
      // (Re)connected. The FIRST open is boot (boot already loaded activity + pending). A LATER open is a
      // reconnect → events during the gap were lost (SSE has no replay) → re-sync so a build that finished
      // while disconnected still shows up (activity feed + any approval card).
      if (S.sseOpened) {
        try {
          S.activity = (await api("/activity")).items || [];
          renderActivity();
          afterActivityChange();
        } catch {
          /* the orchestrator is unreachable or refused: what is on screen stays as it is */
        }
        try {
          await surfacePending();
        } catch {
          /* best effort: a failure here must not stop what follows */
        }
        try {
          await loadNotifs();
        } catch {
          /* best effort: a failure here must not stop what follows */
        }
        try {
          await reconcileBuildCard();
        } catch {
          /* best effort: a failure here must not stop what follows */
        } // clear a build card orphaned by a build that finished during the gap
        try {
          await syncDesignCards();
        } catch {
          /* best effort: a failure here must not stop what follows */
        } // a design that finished during the gap: show its card now, not after a reload
        try {
          await offerWaitingSkin();
        } catch {
          /* best effort: a failure here must not stop what follows */
        } // a look that was built during the gap: its card to preview and approve
        try {
          renderStageFresh();
        } catch {
          /* best effort: a failure here must not stop what follows */
        } // reflect version/widget changes missed during the gap
        // Reload any OPEN app whose installed version changed while disconnected — else a modify that
        // published a new build (e.g. a toolbar/toggle change) shows the STALE old version. This was the
        // "sửa xong mà không thấy đổi" bug: the 'version' reload broadcast was lost in the SSE gap.
        for (const [id, w] of appWins) {
          if (isPaneId(id)) continue;
          try {
            const m = await findInstalled(id);
            if (m?.version && w.manifest?.version && m.version !== w.manifest.version) openApp(m, `${m.version}-${Date.now()}`);
          } catch {
            /* the orchestrator is unreachable or refused: what is on screen stays as it is */
          }
        }
      }
      S.sseOpened = true;
      return;
    }
    if (d.type === "reply") {
      if (d.text) {
        S.lastReply = d.text;
        if (document.hidden) {
          S.chatUnseen++;
          renderAttention();
        }
        S.progressLine = null; // a reply concludes the build — next build starts a fresh line
        if (Array.isArray(d.sources) && d.sources.length)
          renderResearch(d.text, d.sources, d.research_secs); // web-research answer: header + text + source cards
        else bubble("os", d.text); // the master's reply is an OS bubble (same as reload), not a system line
      }
    } else if (d.type === "progress") {
      // Drive the rich build card if one is open; otherwise fall back to the single collapsed line.
      if (S.buildCard && S.buildCard.wrap.isConnected) {
        buildCardPhase(d.phase, d.round, d.total);
      } else {
        const txt = "⚙️ " + (d.round != null ? t("prog.round", { round: d.round, total: d.total }) : "") + phaseLabel("prog", d.phase);
        if (S.progressLine && S.progressLine.isConnected) S.progressLine.querySelector(".b").textContent = txt;
        else S.progressLine = sysLine(txt, "muted");
      }
    } else if (d.type === "shell-change") {
      // A background-only change (e.g. a deleted wallpaper image dropped from the rotation) only needs the
      // wallpaper layer repainted — NOT a full refreshShell, which remounts the stage + widget iframes (the
      // visible flash). Any other change (layout/theme/workspace) still does the full refresh.
      const keys = Array.isArray(d.keys) ? d.keys : null;
      // dock + background are chrome-only → re-apply chrome/wallpaper WITHOUT renderStage (which remounts
      // widget iframes and looks like a page reload). Anything else (theme/workspace/panels) → full refresh.
      if (keys && keys.length && keys.every((k) => ["dock", "dockShown", "chat", "background"].includes(k))) {
        try {
          const s = await getShellState();
          S.shell = { ...S.shell, ...s.settings };
          setLang(S.shell.lang);
        } catch {
          /* the orchestrator is unreachable or refused: what is on screen stays as it is */
        }
        S.skin.applyChrome();
        applyMotion();
        afterDockChange();
        applyBgImage();
      } else {
        refreshShell();
      }
    } else if (d.type === "data-change") {
      // A file-only change (owner upload) doesn't appear on home widgets, so DON'T tear down + remount
      // the whole stage (that's the "shell reloads on every upload" flicker) — just refresh the files view.
      const fileOnly = Array.isArray(d.kinds) && d.kinds.length > 0 && d.kinds.every((k) => k === "file");
      // Only re-render the stage when the change actually FEEDS it: a declarative lens widget
      // (count/list) reading the changed entity type, or a shell/workspace structural change.
      // An app autosaving its own private data (e.g. Sổ tay memo on every keystroke) must NOT tear
      // down + remount the stage — that remounts the clock/weather iframes and flashes the shell.
      const ws = activeWs();
      let affectsStage = true;
      if (Array.isArray(d.ops)) {
        const lensTypes = new Set((ws?.panels || []).filter((p) => p.source && !p.source.app && p.source.type).map((p) => p.source.type));
        affectsStage = d.ops.some((o) => o.type === "workspace" || o.type === "shell" || lensTypes.has(o.type));
      }
      if (!fileOnly && affectsStage && (ws?.kind === "home" || ws?.panels?.length)) renderStageFresh();
      // A home tile that runs an app reads shared data too: hand it the fresh data, as a window gets it (the
      // tile stays mounted — no redraw of the stage). Only the tiles whose app reads a type that changed, so an
      // app saving on every keystroke does not make every tile query again. A stage that was just redrawn
      // mounts its tiles anew, with fresh data.
      else if (!fileOnly) for (const h of appsForChange(widgetApps.values(), d.ops)) h.refreshData?.();
      for (const w of appWins.values()) w.handle?.refreshData?.();
      if (!$("#files").hidden) renderFiles(); // a new upload lands as a `file` entity
    } else if (d.type === "design-update") {
      clearDesignProgressCard(); // the mock finished → drop the in-progress card
      // A draft was (re)generated. If its pane is open → update it live; else open the preview pane.
      const rec = designWins.get(d.id);
      const fresh = await api("/design/get", { id: d.id });
      if (!fresh || !fresh.ok) {
        /* draft gone */
      } else if (rec) {
        rec.draft = fresh;
        rec.handle.updatePreview({ screens: fresh.screens || [], transitions: fresh.transitions || {}, start: fresh.start });
        renderDesignBar(rec);
      } else openDesignPreview(fresh);
    } else if (d.type === "design-failed") {
      clearDesignProgressCard(); // the mock failed (the assistant's line says why): the "designing…" card goes
    } else if (d.type === "model-status") {
      showModelStatus(d.model); // a message could not be answered: no model is set up
    } else if (d.type === "browse") {
      browseCard(d.run); // the assistant's browser task moved on (a step, a hand-over, its end)
    } else if (d.type === "design-ready") {
      clearDesignProgressCard(); // the mock finished → replace the in-progress card with the real design card
      // New design finished → drop a persistent card in the chat (it also lives in history via its utterance).
      designCard(d.id, d.name);
    } else if (d.type === "activity") {
      if (d.item) pushActivity(d.item);
    } else if (d.type === "file-answer") {
      const v = d.result || {};
      if (v.ok) (sysLine(`📄 ${v.name}:`, "muted"), sysLine(v.text || t("common.empty.paren")));
      else sysLine(t("file.answer.fail", { name: v.name || "", err: v.error || "" }), "error");
    } else if (d.type === "file-changed") {
      if (!$("#files").hidden) renderFiles(); // an edit/revert bumped a file version
    } else if (d.type === "registry") {
      /* app list changes handled on demand */
    } else if (d.type === "storage-gone") {
      // An app deleted for good: this device's copy of its storage goes too (store.js). A name is [a-z0-9@-].
      if (typeof d.name === "string" && /^[a-z0-9-]{1,64}(@[a-z0-9]{1,32})?$/.test(d.name)) clearAppStorage(d.name).catch(() => {});
    } else if (d.type === "notification") {
      if (d.item) {
        S.notifs = [d.item, ...S.notifs.filter((n) => n.id !== d.item.id)].slice(0, 200);
        renderNotifs();
        toast(d.item.title, d.item.body);
      }
    } else if (d.type === "pair-request") {
      // Another device asks to be paired. The owner confirms on THIS one (a signature) before the code to
      // type on it is fetched and shown.
      const label = String(d.label || "?").slice(0, 40);
      const code = await revealPairingCode(t("dev.code.asked", { label }));
      if (code) OS.showPairingCode({ label, code });
    } else if (d.type === "devices") {
      document.getElementById("pair-show")?.remove(); // it was paired (or one was removed): the code is spent
      const pane = /** @type {HTMLElement} */ (document.querySelector('.settings-pane[data-pane="devices"]'));
      if (pane && !pane.hidden) renderDevices(pane);
    } else if (d.type === "tasks") {
      const pane = /** @type {HTMLElement} */ (document.querySelector('.settings-pane[data-pane="tasks"]'));
      if (pane && !pane.hidden) renderTasks(pane); // the list is on screen: a run just finished or a task changed
    } else if (d.type === "notifications") {
      await loadNotifs(); // read state changed on another device
    } else if (d.type === "job-result") {
      // A background build finished — show its outcome (approval card, publish
      // toast, "exists → open", or failure) exactly as a sync result would.
      if (d.result) await handleResult(d.result);
    } else if (d.type === "approval-gone") {
      // A later build of the same service replaced these requests: their cards can no longer be answered.
      for (const id of d.request_ids || []) document.querySelector(`[data-req="${CSS.escape(String(id))}"]`)?.remove();
    } else if (d.type === "version") {
      const m = await findInstalled(d.app);
      appReadyCard(d.app, m ? nameOf(m) : d.app); // "<app> đã sẵn sàng · Mở tile" (replaces the in-progress card)
      if (m && appWins.has(d.app)) openApp(m, `${d.version}-${Date.now()}`); // refresh an already-open window
      renderStageFresh(); // a widget panel may reference the just-installed app — mount it now
    } else if (d.type === "escalated") {
      clearBuildCard();
      sysLine(t("heal.escalated"), "error");
    } else if (d.type === "job" && d.app === "skin" && d.status === "done") {
      clearOsJobCard("@skin"); // the skin build is over, well or badly: its card goes, what follows says how
    } else if (d.type === "skin") {
      // A new SKIN version was built — register it and offer a preview (never auto-apply).
      clearOsJobCard("@skin");
      registerSkinVersion(d.id, d.label);
      skinOfferCard(d.id, d.label);
    } else if (d.type === "skin-applied") {
      // The owner applied a skin on one of their devices: this one follows.
      await adoptAppliedSkin({ id: d.id, ts: d.ts });
    } else if (d.type === "skin-deleted") {
      // The owner deleted a skin on one of their devices: it leaves this one's list too.
      if (typeof d.id === "string") skinDeleted(d.id);
    }
  });
};

// ---------- skin versioning (the regenerable look is a versioned artifact) ----------
// The active skin is a pointer (localStorage skin.active) into a registry (skin.versions);
// the dev-shipped baseline (skin.js) is the guaranteed floor. The pointer is this device's COPY of the skin
// the owner applied, which the orchestrator holds for every device (applySkinOnServer / adoptAppliedSkin);
// the copy is what lets a boot need no network. A master-built skin is loaded
// by URL (it registers globalThis.__PAI_SKIN). On load/build failure the core reverts the
// pointer to the baseline and reloads — the skin-level mirror of the kernel's Phase-2 recovery
// (the kernel still guards the CORE; this guards the SKIN). See docs/design/shell-self-update.md.
const SKIN_BASELINE = {
  id: "baseline",
  get label() {
    return t("skins.baseline");
  },
  url: "js/skin.js",
  status: "good",
  origin: "dev",
};
const skinLs = (k, d) => {
  try {
    const v = localStorage.getItem(k);
    return v == null ? d : JSON.parse(v);
  } catch {
    return d;
  }
};
const skinLsSet = (k, v) => {
  try {
    localStorage.setItem(k, JSON.stringify(v));
  } catch {
    /* storage is unavailable (private mode, quota): go on without it */
  }
};
const skinVersions = () => [SKIN_BASELINE, ...skinLs("skin.versions", []).filter((v) => v && v.id && v.id !== "baseline")];
const skinById = (id) => skinVersions().find((v) => v.id === id) || SKIN_BASELINE;
export const activeSkinId = () => skinLs("skin.active", "baseline");
// Preview: ?skin=<id> forces a skin version WITHOUT changing the active pointer or marking it good.
const previewSkinId = () => new URLSearchParams(location.search).get("skin");
// A skin is handed the active workspace as kind "home" whatever it was created as: every workspace is a full
// space (greeting, app icons, widget board) drawn by the skin's one home layout. getWorkspaces() keeps the real kind.
const coreServices = () => ({
  getShell: () => S.shell,
  getWorkspaces: () => S.workspaces,
  activeWs: () => {
    const w = activeWs();
    return w ? { ...w, kind: "home" } : w;
  },
  switchWs,
  doPurge,
  clearWidgetApps,
  mountWidgetApp,
  shellQuery,
  shellCommit,
  sysCard,
  listApps: installedApps,
  openApp: openAppById,
  appIconEl,
  t,
});
// The applied skin's SOURCE is cached locally (localStorage) the first time it loads, so every
// later boot runs it from cache — no orchestrator, no network needed. This is what makes an applied
// shell PERSIST: it survives orchestrator restarts, offline, and SW cache churn. Skin ids are unique
// per build, so a cached source is never stale.
const skinSrcKey = (id) => "skin.src." + id;
const cacheSkinSrc = async (v) => {
  try {
    const r = await fetch(v.url, { cache: "no-store" });
    if (!r.ok) return null;
    const src = await r.text();
    try {
      localStorage.setItem(skinSrcKey(v.id), src);
    } catch {
      /* storage is unavailable (private mode, quota): go on without it */
    }
    return src;
  } catch {
    return null;
  }
};
const loadSkinSrc = async (v) => {
  let src = null;
  try {
    src = localStorage.getItem(skinSrcKey(v.id));
  } catch {
    /* storage is unavailable (private mode, quota): go on without it */
  }
  if (src == null) src = await cacheSkinSrc(v); // not cached yet → fetch once + remember
  return src; // null = not cached AND fetch failed → transient
};
// Returns { fn } when the module loaded (fn may be null if it loaded but errored during eval),
// or { transient: true } when the source couldn't be fetched AND isn't cached — NOT the skin's
// fault, so it must not mark the skin failed or revert the pointer.
const loadSkinModule = async (v) => {
  if (v.id === "baseline") return { fn: baselineInitSkin };
  const src = await loadSkinSrc(v);
  if (src == null) return { transient: true };
  globalThis.__PAI_SKIN = null; // clear first so a prior/stale value can't masquerade as this load
  return await new Promise((res) => {
    // Load from a blob (same-origin blob: URL) — allowed by CSP (script-src blob:) and immune to
    // the http-orchestrator/https-shell mixed-content block that a cross-origin <script src> hits.
    const url = URL.createObjectURL(new Blob([src], { type: "text/javascript" }));
    const s = document.createElement("script");
    s.type = "module";
    s.src = url;
    s.onload = () => {
      URL.revokeObjectURL(url);
      res({ fn: globalThis.__PAI_SKIN || null });
    };
    s.onerror = () => {
      URL.revokeObjectURL(url);
      res({ fn: null });
    }; // ran from blob → error = real
    document.body.append(s);
  });
};
const buildSkin = (initFn) => {
  const s = initFn(coreServices());
  if (!s || typeof s.applyChrome !== "function" || typeof s.renderRail !== "function" || typeof s.renderStage !== "function")
    throw new Error("bad skin shape");
  s.applyChrome(); // probe: proves the skin executes without throwing before we commit to it
  return withBoard(s);
};
const revertSkin = () => {
  const n = (Number(sessionStorage.getItem("skin.attempts")) || 0) + 1;
  try {
    sessionStorage.setItem("skin.attempts", String(n));
  } catch {
    /* storage is unavailable (private mode, quota): go on without it */
  }
  skinLsSet("skin.active", "baseline");
  if (n <= 2) location.reload(); // else stop reloading; baseline loads inline below
};
const baselineOnly = () => {
  S._renderedSkinId = "baseline";
  S.skin = withBoard(baselineInitSkin(coreServices()));
  S.skin.applyChrome();
  applyMotion();
};
const loadSkin = async () => {
  const preview = previewSkinId();
  const v = preview ? skinById(preview) : skinById(activeSkinId());
  let r = { transient: true };
  try {
    r = await loadSkinModule(v);
  } catch {
    r = { transient: true };
  }
  if (r.fn) {
    try {
      S.skin = buildSkin(r.fn);
      S._renderedSkinId = v.id;
      if (!preview && v.id !== "baseline") {
        // a master skin just proved it loads + builds
        try {
          sessionStorage.setItem("skin.attempts", "0");
        } catch {
          /* storage is unavailable (private mode, quota): go on without it */
        }
        const list = skinLs("skin.versions", []);
        const hit = list.find((x) => x.id === v.id);
        if (hit && hit.status !== "good") {
          hit.status = "good";
          skinLsSet("skin.versions", list);
        }
      }
      return;
    } catch {
      /* loaded but buildSkin threw → REAL broken skin, fall through to revert */
    }
  } else if (r.transient && v.id !== "baseline" && !preview) {
    // The skin FILE couldn't be fetched (orchestrator restarting / offline / cache miss). The skin
    // itself is fine — do NOT mark it failed and do NOT revert the pointer. Show baseline for THIS
    // boot; the skin list in Settings shows it as "đã chọn (chưa tải) — Dùng lại", and a good load caches it.
    console.warn(`[skin] ${v.id} did not load (transient) — keeping the choice, showing the baseline skin for now.`);
    baselineOnly();
    return;
  }
  // REAL failure (loaded but errored, or null on load): baseline is the floor; a failed PREVIEW must
  // not disturb the real pointer. A failed ACTIVE master skin → record it (repair offer next boot),
  // mark it failed, revert the pointer + reload.
  if (v.id !== "baseline" && !preview) {
    skinLsSet("skin.failed", { id: v.id, label: v.label });
    const list = skinLs("skin.versions", []);
    const hit = list.find((x) => x.id === v.id);
    if (hit) {
      hit.status = "failed";
      skinLsSet("skin.versions", list);
    }
    revertSkin();
  }
  baselineOnly();
};

// A master-built skin arrived (SSE) → register it (so ?skin= preview + apply can find it).
const skinVersionUrl = (id) => `${ORCH_URL}/presentations/${encodeURIComponent(id)}/skin.js`;
const registerSkinVersion = (id, label) => {
  if (!id) return;
  const list = skinLs("skin.versions", []);
  if (list.some((v) => v.id === id)) return;
  list.push({ id, label: label || id, url: skinVersionUrl(id), status: "proposed", origin: "master" });
  skinLsSet("skin.versions", list);
};
// A deleted skin (issue #95). The orchestrator deletes it against the owner's signature. A device that is open
// is told by the event `skin-deleted` and forgets the skin: its place in the list and its stored source. One
// that was away learns it from `stored` in GET /skins, the skins the orchestrator still has, and leaves the
// others out of its list and its offers. It only hides them: an orchestrator started once on the wrong folder
// answers an empty `stored`, and a device that erased on that word would have lost its list for good.
const forgetSkin = (id) => {
  const list = skinLs("skin.versions", []);
  const kept = list.filter((v) => v && v.id !== id);
  if (kept.length !== list.length) skinLsSet("skin.versions", kept);
  try {
    localStorage.removeItem(skinSrcKey(id));
  } catch {
    /* storage is unavailable (private mode, quota): go on without it */
  }
  const failed = skinLs("skin.failed", null);
  if (failed && failed.id === id) skinLsSet("skin.failed", null);
};
/**
 * Whether a skin is to be left out of this device's list: the orchestrator no longer stores it. Never the skin
 * this device runs or shows: it boots from its own stored source, whatever the orchestrator has.
 * @param {string} id
 * @param {unknown} stored `stored` of GET /skins; anything but a list (an orchestrator that does not send it,
 *   a folder it could not read) says nothing, and no skin is gone
 */
const skinIsGone = (id, stored) => Array.isArray(stored) && !stored.includes(id) && id !== activeSkinId() && id !== S._renderedSkinId;
/** A skin was deleted, here or on another device: forget it, and take away what on screen still offers it. */
const skinDeleted = (id) => {
  // A device still running a deleted skin (it cannot be the applied one: the orchestrator keeps that) goes
  // back to the built-in skin; its next boot takes the applied one. The pointer is shared by every page of
  // this device (a second tab, a review frame), and one of them may have moved it already: a page that DRAWS
  // the deleted skin reloads whatever the pointer says, and only a pointer that names the skin is moved.
  const pointed = id !== "baseline" && id === activeSkinId();
  const shown = id !== "baseline" && !previewSkinId() && id === S._renderedSkinId;
  if (pointed) skinLsSet("skin.active", "baseline");
  forgetSkin(id);
  for (const turn of /** @type {NodeListOf<HTMLElement>} */ (document.querySelectorAll("#may-thread .turn.skin-offer")))
    if (turn.dataset.skin === id) turn.remove();
  if (S._review && S._review.id === id) closeSkinReview();
  if (shown || (pointed && !previewSkinId())) {
    location.reload();
    return;
  }
  redrawSkinLists();
};
// Persisted decision log (localStorage) so a skin offer stays actionable ACROSS reloads until the
// user decides, then leaves a read-only record. "Decided" = applied (it's the active skin) or
// dismissed (logged here). The pending list itself is durable server-side (pending-skins.json).
const skinDecisions = () => skinLs("skin.decisions", []);
const recordSkinDecision = (id, label, decision) => {
  const list = skinDecisions().filter((d) => d.id !== id);
  list.push({ id, label: label || id, decision, ts: Date.now() });
  while (list.length > 20) list.shift();
  skinLsSet("skin.decisions", list);
};
const skinDecided = (id) => id === activeSkinId() || skinDecisions().some((d) => d.id === id);
// One applied skin for every device (issue #55). The orchestrator holds it, written only with a device's
// signature over "apply-skin:<id>". `skin.synced` is the applied skin (id and time) this device last took or
// set: a device follows a CHANGE of the applied skin once, so a skin that breaks here and is reverted to the
// built-in one is not taken again on every boot.
const SKIN_SYNCED = "skin.synced";
const appliedStamp = (a) => `${a.id}@${a.ts}`;
/**
 * Make a skin (or "baseline") the applied one on the orchestrator.
 * @param {string} id
 * @param {string} [signature] from OS.confirm; without one the device signs with no dialog
 * @param {boolean} [quiet] never ask the owner anything (no pairing again when the signature is refused)
 * @returns {Promise<{ok: boolean, id?: string, ts?: string, error?: string}>}
 */
const applySkinOnServer = async (id, signature, quiet = false) => {
  const send = async (sig) => api("/skin/apply", { id, signature: sig });
  let r = await send(signature || (await OS.sign(`apply-skin:${id}`)));
  if (!quiet && isBadSignature(r)) {
    await rePairDevice(ORCH_URL);
    r = await send(await OS.sign(`apply-skin:${id}`));
  }
  if (r.ok) skinLsSet(SKIN_SYNCED, appliedStamp(r));
  return r;
};
/**
 * Follow the skin the owner applied on another device: store its source, move this device's pointer, reload.
 * No question is asked here: the owner already signed for this skin.
 * @param {{id: string, ts: string} | null | undefined} applied what the orchestrator holds
 * @param {string} [label]
 * @returns {Promise<boolean>} true when the page is reloading into that skin
 */
const adoptAppliedSkin = async (applied, label) => {
  if (!applied || typeof applied.id !== "string" || previewSkinId()) return false;
  const stamp = appliedStamp(applied);
  if (skinLs(SKIN_SYNCED, "") === stamp) return false;
  if (applied.id !== "baseline" && applied.id !== activeSkinId()) {
    registerSkinVersion(applied.id, label);
    if ((await cacheSkinSrc(skinById(applied.id))) == null) return false; // not reachable now: the next boot tries again
  }
  skinLsSet(SKIN_SYNCED, stamp);
  if (applied.id === activeSkinId()) return false;
  skinLsSet("skin.active", applied.id);
  try {
    sessionStorage.setItem("skin.attempts", "0");
  } catch {
    /* storage is unavailable (private mode, quota): go on without it */
  }
  if (applied.id !== "baseline") recordSkinDecision(applied.id, label, "applied");
  location.reload();
  return true;
};
/**
 * Offer the newest skin build, while the owner has not decided on it. The live event `skin` draws this card
 * when a build ends, but an event sent while the device was away is lost (a skin takes minutes to build, and a
 * phone that left the browser has its stream cut): the list of waiting skins is asked for at boot, when the
 * stream reconnects and when the page comes back on screen (issue #105).
 *
 * ONLY the latest build, and only while it is undecided. Not "the latest undecided one": that walked back
 * through the list, so deciding the newest dug up an older forgotten build on the next reload. Older builds
 * stay in the skin list in Settings. `latest` is the last build, deleted or not: when it was deleted, the
 * build before it is not "new".
 * @param {any} [answer] what GET /skins answered, when the caller already has it
 */
const offerWaitingSkin = async (answer) => {
  const r = answer || (await api("/skins"));
  if (!r || !r.ok) return;
  // newest-first; an offer of a skin the orchestrator no longer stores (deleted) is not one
  const pending = (r.pending || []).filter((s) => s && s.id && !skinIsGone(s.id, r.stored));
  for (const s of pending) registerSkinVersion(s.id, s.label); // so the skin list in Settings lists them
  const newest = pending[0];
  if (!newest || !(r.latest == null || newest.id === r.latest) || skinDecided(newest.id)) return;
  const shown = [.../** @type {NodeListOf<HTMLElement>} */ (document.querySelectorAll("#may-thread .turn.skin-offer"))];
  if (shown.some((turn) => turn.dataset.skin === newest.id)) return; // its card is already in the chat
  skinOfferCard(newest.id, newest.label);
};
/**
 * The skins there are, in the chat: a card with the same row of small pictures as the picker, which slides sideways.
 * The assistant asks for it (its `show_skins`); picking one opens the review, as from the picker. One at a time.
 */
export const showSkinChoices = (stay = false) => {
  for (const turn of document.querySelectorAll("#may-thread .turn.skin-choices")) turn.remove();
  const card = actionCard(t("skins.picker.title"), t("skins.chat.body"));
  card.closest(".turn")?.classList.add("skin-choices");
  const strip = el("div", "skins-grid skin-strip in-chat");
  card.append(strip);
  // The card was scrolled to while it held its words only: the row of pictures comes after, so the end is
  // found again, twice (the empty row, then the pictures).
  // `stay`: the chat is not moved (the welcome is read from its first word).
  if (stay) return renderSkinList(strip, null);
  chatToEnd();
  return renderSkinList(strip, null).then(chatToEnd);
};
const skinOfferCard = (id, label) => {
  for (const t of document.querySelectorAll("#may-thread .turn.skin-offer")) t.remove(); // only ONE offer at a time — a newer build supersedes the previous card (no pile-up)
  const card = actionCard(t("skin.offer.title"), t("skin.offer.body", { name: label || id }));
  const turn = card.closest(".turn");
  if (turn) {
    turn.classList.add("skin-offer");
    turn.dataset.skin = id;
  }
  const row = el("div", "a-btns");
  const view = el("button", "btn primary", t("skin.offer.view"));
  const no = el("button", "btn secondary", t("common.dismiss"));
  view.onclick = () => previewSkin(id, label);
  no.onclick = () => dismissSkinOffer(id, label);
  row.append(view, no);
  card.append(row);
};
// A skin failed to load (it was reverted to baseline) → offer to RE-APPLY it first (a load
// failure is often just transient — orchestrator restarting / cache miss), and only then to
// repair it (orchestrator runs the repair-agent; the fixed version comes back as a skin offer).
const skinFailedCard = (failed) => {
  const card = actionCard(t("skin.failed.title"), t("skin.failed.body", { name: failed.label || failed.id }));
  const row = el("div", "a-btns");
  const retry = el("button", "btn primary", t("skins.btn.retry"));
  const fix = el("button", "btn secondary", t("skin.failed.fix"));
  const no = el("button", "btn secondary", t("common.dismiss"));
  retry.onclick = () => previewSkin(failed.id, failed.label); // often a transient blip — just re-apply
  fix.onclick = async () => {
    fix.disabled = true;
    no.disabled = true;
    retry.disabled = true;
    sysLine(t("skin.fixing"), "muted");
    try {
      await api("/skin/repair", { id: failed.id });
    } catch (e) {
      sysLine(t("skin.fixfail", { err: e }), "error");
    }
  };
  no.onclick = () => card.closest(".turn")?.remove();
  row.append(retry, fix, no);
  card.append(row);
};
// The review frame is a whole shell in an iframe, so its own chat shows the same offer card and its own
// skin list. There is only ever ONE review, owned by the top shell: a shell running inside a review hands every
// "view this skin" / "drop this skin" to the shell that opened it instead of acting (or nesting) itself.
const inSkinReview = () => !!previewSkinId() && window.parent !== window;
const tellReviewHost = (op, id, label) => {
  try {
    window.parent.postMessage({ type: "pai-skin-review", op, id, label: label || id }, location.origin);
  } catch {
    /* best effort: a failure here must not stop what follows */
  }
};
const closeSkinReview = () => {
  if (S._review) {
    S._review.ov.remove();
    S._review = null;
  }
};
/** Drop a skin offer: record it, clear its card, and close the review if that is the skin being reviewed. */
const dismissSkinOffer = (id, label) => {
  recordSkinDecision(id, label, "dismissed");
  for (const t of /** @type {NodeListOf<HTMLElement>} */ (document.querySelectorAll("#may-thread .turn.skin-offer")))
    if (t.dataset.skin === id) t.remove();
  if (inSkinReview()) {
    tellReviewHost("dismiss", id, label);
    return;
  }
  sysLine(t("skin.dismissed", { name: label || id }), "muted");
  if (S._review && S._review.id === id) closeSkinReview();
};
window.addEventListener("message", (e) => {
  const d = e.data;
  if (!S._review || e.origin !== location.origin || e.source !== S._review.frame.contentWindow) return;
  if (!d || d.type !== "pai-skin-review" || typeof d.id !== "string") return;
  if (d.op === "open") previewSkin(d.id, typeof d.label === "string" ? d.label : d.id);
  else if (d.op === "dismiss") dismissSkinOffer(d.id, typeof d.label === "string" ? d.label : d.id);
  else if (d.op === "baseline") location.reload(); // the frame already moved the pointer to the original
});
// Preview a candidate skin in an isolated iframe shell (real apps + data, ?skin=) with an
// Apply/Cancel bar. Apply is a kernel-gated owner signature (OS.confirm); only then does the
// active pointer move. If the candidate were broken, Phase-3b-1 auto-revert still protects.
const previewSkin = (id, label) => {
  if (inSkinReview()) {
    if (id !== previewSkinId()) tellReviewHost("open", id, label);
    return;
  } // already the skin on screen → nothing to open
  if (S._review && S._review.id === id) return;
  closeSkinReview(); // viewing another skin replaces the review, it never stacks
  const ov = el("div", "skin-preview");
  ov.setAttribute("style", "position:fixed;inset:0;z-index:2147483600;display:flex;flex-direction:column;background:#070b12");
  const bar = el("div");
  bar.setAttribute(
    "style",
    "display:flex;align-items:center;gap:12px;padding:10px 14px;background:#0f1726;color:#eaf0f8;border-bottom:1px solid rgba(255,255,255,0.12);font:600 14px/1.4 system-ui,sans-serif",
  );
  bar.append(el("span", null, t("skin.preview", { name: label || id })));
  const btns = el("div", "a-btns");
  btns.style.marginLeft = "auto";
  const apply = el("button", "btn primary", t("common.apply"));
  const cancel = el("button", "btn secondary", t("common.cancel"));
  btns.append(cancel, apply);
  bar.append(btns);
  const frame = el("iframe");
  frame.setAttribute("style", "flex:1;border:0;width:100%");
  frame.src = `${location.pathname}?skin=${encodeURIComponent(id)}`;
  ov.append(bar, frame);
  document.body.append(ov);
  S._review = { id, ov, frame };
  cancel.onclick = closeSkinReview;
  apply.onclick = async () => {
    apply.disabled = true;
    apply.textContent = "…";
    const sig = await OS.confirm(t("skin.apply.title"), t("skin.apply.body", { name: label || id }), `apply-skin:${id}`);
    if (!sig) {
      apply.disabled = false;
      apply.textContent = t("common.apply");
      return;
    }
    // The orchestrator takes the signature and holds the skin as applied, for every device. Only then does
    // this device move its own pointer: a skin applied here alone is what made a phone ask again.
    let r;
    try {
      r = await applySkinOnServer(id, sig);
    } catch (e) {
      r = { ok: false, error: String((e && e.message) || e) };
    }
    if (!r.ok) {
      toast(t("skin.apply.fail"), String(r.error || "").slice(0, 160));
      apply.disabled = false;
      apply.textContent = t("common.apply");
      return;
    }
    skinLsSet("skin.active", id);
    try {
      sessionStorage.setItem("skin.attempts", "0");
    } catch {
      /* storage is unavailable (private mode, quota): go on without it */
    }
    await cacheSkinSrc(skinById(id)); // cache the source NOW so the very next boot loads it from local, not the network
    recordSkinDecision(id, label, "applied"); // leave a read-only record + stop the offer re-appearing
    closeSkinReview();
    location.reload(); // boot now loads the applied skin (3b-1 auto-revert guards the swap)
  };
};

export const boot = async () => {
  // Service worker is registered by the kernel (OS.boot), not here — the presentation owns
  // none of the infra. See docs/design/shell-self-update.md.
  // Load the active (or ?skin= preview) skin and wire it to this CORE's services; falls back
  // to the dev baseline on failure. A master-built skin gets the same `core` contract.
  await loadSkin();
  const tick = () => {
    const c = $("#clock");
    if (c) c.textContent = new Date().toLocaleTimeString(t("locale"), { hour: "2-digit", minute: "2-digit" });
  };
  tick();
  setInterval(tick, 20000);

  // The command input is kernel-owned — we place it in the skin's compose row and handle
  // what the typed text does (onSay). A regenerated skin can't drop/fake this surface.
  OS.mountCommandBar($("#cmd-mount"), {
    onSubmit: (text) => {
      stopVoice({ discard: true }); // a message sent while dictation runs: later words must not refill the box
      onSay(text);
    },
  });
  setupVoice().then(() => {
    // The chat button says it can be held to speak only on a device that can hear.
    const show = $("#may-show");
    if (show && voiceWay()) {
      show.dataset.i18nTitle = "may.show.voice";
      show.title = t("may.show.voice");
    }
  }); // the microphone button, in a browser that can recognise speech
  setupKeyboard(); // a phone's on-screen keyboard: the OS stays as tall as what can be seen (js/keyboard.js)
  setupChatButton(); // the round button that opens the chat: dragged, held to speak (js/chat-button.js)
  // Attach a file: 📎 button opens the picker; drag-drop onto the chat also works.
  $("#attach-btn").addEventListener("click", () => $("#attach-input").click());
  $("#attach-input").addEventListener("change", (e) => {
    setPending([...(e.target.files || [])]);
    e.target.value = "";
  });
  // Paste an image straight from the clipboard (e.g. a screenshot) → attach it like a picked file.
  $("#say-input").addEventListener("paste", (e) => {
    const imgs = [...(e.clipboardData?.items || [])]
      .filter((it) => it.kind === "file" && it.type.startsWith("image/"))
      .map((it) => it.getAsFile())
      .filter(Boolean);
    if (!imgs.length) return; // no image → let normal text paste through
    e.preventDefault();
    // Clipboard images usually arrive named "image.png" — stamp a unique name so repeated pastes don't collide.
    const named = imgs.map(
      (f, i) =>
        new File(
          [f],
          f.name && f.name !== "image.png"
            ? f.name
            : `paste-${Date.now()}${imgs.length > 1 ? "-" + i : ""}.${f.type.split("/")[1] || "png"}`,
          { type: f.type },
        ),
    );
    setPending([...S.pendingFiles, ...named]);
  });
  $("#attach-clear").addEventListener("click", clearPending);
  const may = $("#may");
  const stop = (e) => {
    e.preventDefault();
    e.stopPropagation();
  };
  may.addEventListener("dragover", (e) => {
    stop(e);
    may.classList.add("drop");
  });
  may.addEventListener("dragleave", (e) => {
    stop(e);
    may.classList.remove("drop");
  });
  may.addEventListener("drop", (e) => {
    stop(e);
    may.classList.remove("drop");
    setPending([...(e.dataTransfer?.files || [])]);
  });
  $("#tile-btn").addEventListener("click", toggleTile);
  $("#apps-btn").addEventListener("click", toggleLauncher);
  $("#files-btn").addEventListener("click", toggleFiles);
  $("#browser-btn")?.addEventListener("click", openBrowser);
  $("#settings-btn").addEventListener("click", () => openSettings()); // shown on a phone only, where the rail (and its Settings button) is hidden
  $("#activity-chip").addEventListener("click", toggleActivity);
  // Máy panel tabs + status + conversation search (chat-frame mockup).
  $("#tab-chat")?.addEventListener("click", () => showMayTab("chat"));
  $("#tab-act")?.addEventListener("click", () => showMayTab("act"));
  $("#may-search")?.addEventListener("click", toggleMaySearch);
  $("#may-search-input")?.addEventListener("input", (e) => filterThread(e.target.value));
  setMayStatus();
  updateActBadge();
  renderCtxChip();
  window.addEventListener("resize", () => {
    applyMaySize();
    layoutChat();
  });
  $("#launcher-close").addEventListener("click", closeLauncher);
  $("#launcher").addEventListener("click", (e) => {
    if (e.target.id === "launcher") closeLauncher();
  });
  $("#files-close").addEventListener("click", closeFiles);
  $("#files-upload").addEventListener("click", () => $("#files-upload-input").click());
  $("#files-upload-input").addEventListener("change", (e) => {
    const fs = [...(e.target.files || [])];
    e.target.value = "";
    uploadToFolder(fs);
  });
  $("#files").addEventListener("click", (e) => {
    if (e.target.id === "files") closeFiles();
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      closeLauncher();
      closeFiles();
      closeActivity();
      closeNotifs();
    }
  });
  document.addEventListener("click", (e) => {
    if (!(/** @type {Element} */ (e.target).closest(".activity-wrap"))) closeActivity();
    if (!(/** @type {Element} */ (e.target).closest(".notif-wrap"))) closeNotifs();
  });
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) {
      S.chatUnseen = 0;
      renderAttention();
      // Back on screen: a look built meanwhile gets its card even where the event stream never noticed it was cut.
      if (S.sseOpened) offerWaitingSkin().catch(() => {});
    }
    sayPresence();
  });
  addEventListener("pagehide", () => {
    try {
      navigator.sendBeacon(ORCH_URL + "/presence", new Blob([JSON.stringify({ id: PAGE_ID, visible: false })], { type: "text/plain" }));
    } catch {
      /* best effort: the browser may refuse this, and nothing depends on it */
    }
  });
  setInterval(() => {
    if (!document.hidden) sayPresence();
  }, 20000);
  sayPresence();
  $("#notif-ic")?.append(lineIcon(IC.bell));
  $("#notif-btn")?.addEventListener("click", toggleNotifs);
  $("#notif-readall")?.addEventListener("click", () => {
    S.notifFresh = new Set();
    markNotifsRead().then(renderNotifs);
  });
  loadNotifs();
  checkModel();
  $("#may-hide").addEventListener("click", () => {
    stopVoice({ discard: true, where: "box" }); // the stop control is hidden with the chat: nothing may go on listening behind it
    if (isPhone()) {
      document.getElementById("os").classList.remove("chat-open");
      syncChatButton();
      return;
    }
    // Put away, the panel remembers the place it was in, to come back to it.
    const dockShown = shownDock();
    S.shell = { ...S.shell, dock: "hidden", dockShown };
    S.skin.applyChrome();
    applyMotion();
    afterDockChange();
    if (S._shellId) shellCommit([{ kind: "patch", id: S._shellId, patch: { dock: "hidden", dockShown } }]).catch(() => {});
  });
  $("#may-show").addEventListener("click", () => {
    // The button is always on screen and is the way out as well as the way in (issue #103: with the chat
    // open it was hidden on a desktop, and on a phone it stayed and did nothing). Closing is what the chat's
    // own close button does.
    const os = document.getElementById("os");
    const open = isPhone() ? os.classList.contains("chat-open") : S.shell.dock !== "hidden";
    if (open) return $("#may-hide").click();
    if (isPhone()) {
      os.classList.add("chat-open");
      syncChatButton();
      chatToEnd();
      return;
    }
    const dock = shownDock(); // the place it was in when it was put away
    S.shell = { ...S.shell, dock };
    S.skin.applyChrome();
    applyMotion();
    afterDockChange();
    chatToEnd();
    if (S._shellId) shellCommit([{ kind: "patch", id: S._shellId, patch: { dock } }]).catch(() => {});
  });
  $("#may-settings").addEventListener("click", openChatSettings);
  showModelName();
  observeRail(); // CORE Settings button at the bottom of the rail, re-asserted across skin re-renders
  setupScrollEnd(); // "scroll to latest" button when the chat thread is scrolled up
  applyPhoneClass(); // narrow/touch → phone mode (window-manager off, full-screen apps, chat overlay)
  window.matchMedia("(max-width: 640px)").addEventListener("change", applyPhoneClass);

  // The presentation has booted: its chrome is on the page and its controls are wired. Tell the kernel NOW.
  // Everything below waits on the orchestrator (shell state, history, restoring apps, the skin list); the
  // signal used to come after all of it, so on a slow connection the kernel's 10-second health check
  // decided the interface had crashed, reverted it, and ended in safe mode (AUDIT.md B25). A slow or absent
  // network is not a broken interface.
  OS.ready();

  // (No pairing here: the kernel signed this page in before it loaded the presentation — the first device is
  // paired there, a later one types its code there. A second attempt from here did nothing for a paired
  // device, and from a headless check of the OS's own it announced "a new device wants to pair" to every
  // screen of the owner, over the app being checked.)
  subscribe();
  // Network-dependent boot: wrapped so being offline never looks like a presentation fault.
  try {
    await loadShellId();
    await refreshShell();
    await adoptBrowserDefaults();
    try {
      S.activity = (await api("/activity")).items || [];
      renderActivity();
      afterActivityChange();
    } catch {
      /* the orchestrator is unreachable or refused: what is on screen stays as it is */
    }
    await restoreSession();
    const had = await loadHistory();
    // An empty chat: on an install made with the welcome, the assistant speaks first (js/welcome.js).
    const welcome = !had && S.shell.welcome === true;
    if (welcome) showWelcome(() => showSkinChoices(true));
    else if (!had) sysLine(t("boot.ready"), "muted");
    if (!welcome) pinChatEndAtBoot(); // the welcome is read from its first word, not from its end
  } catch {
    sysLine(t("boot.offline"), "error");
  }
  // AFTER history (so the approval card lands at the BOTTOM, visible) and OUTSIDE the try (so a boot
  // hiccup above never skips it) — re-show any app/service awaiting the owner's signature.
  await surfacePending();
  setupMayResize(); // the chat panel is drag-resizable (remembers its size)
  afterDockChange(); // dock class + remembered size + the panel floating over the stage
  chatObserver?.observe($("#may"));
  // the message box grows (an attached file, the open app's chip) without the panel changing size
  if ($(".may-composer")) chatObserver?.observe($(".may-composer"));
  // Review/diagnose hook: open ANY installed app as a window by id (incl. widget-only apps that
  // are hidden from the launcher), with full handlers (net/ai mediated). Used by the headless
  // review harness so the OS can self-check functional bugs, not just visual/crash ones.
  /** @type {any} */ (window).__openAppById = (id, opts) => {
    S._reviewCap = opts && opts.capture ? [] : null;
    return openAppById(id, opts && opts.bust);
  };
  /** @type {any} */ (window).__reviewCapture = () => S._reviewCap;
  // A tapped notification opens its app: from the service worker when a page is already open, or as
  // ?open=<app id> when the tap had to open the OS.
  if ("serviceWorker" in navigator)
    navigator.serviceWorker.addEventListener("message", (e) => {
      if (e.data && e.data.type === "open-app" && e.data.app) openAppById(String(e.data.app));
    });
  const openParam = new URLSearchParams(location.search).get("open");
  if (openParam) {
    history.replaceState(null, "", location.pathname);
    openAppById(openParam);
  }
  pushRefresh();
  // A skin that broke last boot (reverted to baseline) → offer to repair it, once.
  const failedSkin = skinLs("skin.failed", null);
  if (failedSkin && failedSkin.id) {
    skinLsSet("skin.failed", null);
    skinFailedCard(failedSkin);
  }
  // Discover skins built while we were away (SSE `skin` missed during a minutes-long build /
  // connection drop) → register them so the skin list in Settings lists them, and drop a one-time "new skin
  // ready" notice. Restoring/changing/retrying a skin now all live in that list, not scattered cards.
  try {
    const r = await api("/skins");
    // newest-first; an offer of a skin the orchestrator no longer stores (deleted) is not one
    const pending = (r.ok ? r.pending || [] : []).filter((s) => s && s.id && !skinIsGone(s.id, r.stored));
    for (const s of pending) if (s.id) registerSkinVersion(s.id, s.label); // register all so the skin list in Settings lists them
    // The owner applied a skin on another device since this one last looked: take it, with no question.
    if (r.ok && r.applied && (await adoptAppliedSkin(r.applied, (pending.find((s) => s.id === r.applied.id) || {}).label))) return;
    // A skin applied on this device before skins were shared: the orchestrator holds no signed choice yet.
    // The owner approved this skin here and it is running, so this device signs for it and it becomes the one
    // for every device. Once: after it the orchestrator has a choice.
    const mine = activeSkinId();
    if (r.ok && !r.applied && !previewSkinId() && mine !== "baseline" && S._renderedSkinId === mine)
      applySkinOnServer(mine, undefined, true).catch(() => {});
    await offerWaitingSkin(r); // the latest build, while it is undecided
    // Decisions are tracked in localStorage (to filter resolved offers) but NOT re-printed every boot —
    // that stacked up and ate the chat. The dismiss action still shows a one-off line in the moment.
  } catch {
    /* storage is unavailable (private mode, quota): go on without it */
  }
};

// Restore the chat thread: the NEWEST utterances in chronological order (via /shell/history —
// NOT /shell/query, which returns the OLDEST 30 and froze the thread on the first turns).
const loadHistory = async () => {
  try {
    const r = await api("/shell/history");
    if (!r.ok || !r.items.length) return false;
    for (const e of r.items) {
      if (e.data.design_id)
        designCard(e.data.design_id, e.data.design_name, e.created_at); // persisted design card
      else if (Array.isArray(e.data.sources) && e.data.sources.length)
        renderResearch(e.data.text || "", e.data.sources, e.data.research_secs, e.created_at); // persisted research answer
      else
        bubble(
          e.data.role === "user" ? "user" : "os",
          e.data.text || "",
          e.created_at,
          (e.data.files || []).map((f) => ({
            name: f.name,
            mime: f.mime,
            src: f.id ? `${ORCH_URL}/file/blob/${encodeURIComponent(f.id)}` : null,
          })),
        );
    }
    return true;
  } catch {
    return false;
  }
};

// shell entity id (for patching settings) — fetch from a dedicated query
const loadShellId = async () => {
  try {
    const r = await shellQuery({ type: "shell", limit: 1 });
    if (r.ok && r.items[0]) S._shellId = r.items[0].id;
  } catch {
    /* the orchestrator is unreachable or refused: what is on screen stays as it is */
  }
};

boot();
