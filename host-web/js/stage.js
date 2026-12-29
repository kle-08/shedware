// The stage: one element per workspace, kept alive when the owner switches.
// Part of the shell presentation; split out of app.js verbatim (AUDIT.md Phase 6).
import { t } from "./i18n.js";
import { S } from "./state.js";
import { sizeBox, isWidgetSize, DEFAULT_APP_SIZE } from "./widget-sizes.mjs";
import { hAppNotify } from "./activity.js";
import { api, launchApp, verifyBundle } from "./api.js";
import { isGraphicsApp } from "./graphics/launch.js";
import {
  MEDIA_ORIGIN,
  hAiAsk,
  hBucketOp,
  hBucketUrl,
  hConnectorOp,
  hCopy,
  hDataCommit,
  hFetchContext,
  hFileOp,
  hFilePick,
  hLoadStorage,
  hLocate,
  hMediaUrl,
  hNetGet,
  hNetRequest,
  hOpenApp,
  hPictureUrl,
  hWriteStorage,
} from "./app-host.js";
import { findInstalled } from "./app-sheet.js";
import { activeWs } from "./app.js";
import { $, el } from "./dom.js";
import { pressed } from "./motion.js";
import { themeVars } from "./shell-state.js";
import { adoptWidgetBoards, applyTileBox, widgetApps, widgetPanelFor, widgetTick } from "./widgets.js";

// ---------- one stage element per workspace ----------
// Leaving a workspace HIDES its stage element (widget iframes stay in the document, so they keep running and
// never reload); coming back shows it again. Only the element with id "stage" is the live one — skins and
// CORE look the stage up by that id. A kept stage is dropped whenever anything it shows may have changed.
const stageCache = new Map(); // workspace id -> its hidden stage element

const dropStageCache = () => {
  for (const node of stageCache.values()) {
    for (const [container, h] of [...widgetApps])
      if (node.contains(container)) {
        try {
          h.destroy();
        } catch {
          /* best effort: a failure here must not stop what follows */
        }
        widgetApps.delete(container);
      }
    node.remove();
  }
  stageCache.clear();
  if (!widgetApps.size && S.widgetTicker) {
    clearInterval(S.widgetTicker);
    S.widgetTicker = null;
  }
};

/** Put the stage of the active workspace on screen: its kept element if there is one, else a fresh render. */
export const showActiveStage = async () => {
  const next = activeWs()?.id || null;
  const cur = /** @type {HTMLElement} */ (document.querySelector("#stage"));
  if (cur && S.stageWs === next) return; // already the one on screen
  if (!cur) {
    await S.skin.renderStage();
    return;
  }
  if (S.stageWs) {
    cur.removeAttribute("id");
    cur.style.setProperty("display", "none", "important");
    stageCache.set(S.stageWs, cur);
  }
  const kept = stageCache.get(next);
  if (kept) {
    stageCache.delete(next);
    if (!S.stageWs) cur.remove();
    kept.id = "stage";
    kept.style.removeProperty("display");
    S.stageWs = next;
    const nm = document.querySelector("#ws-name");
    if (nm) nm.textContent = activeWs()?.name || "";
    adoptWidgetBoards(); // re-observe + lay its board out for the width it has now
    return;
  }
  if (S.stageWs) {
    const live = el("main", "stage");
    live.id = "stage";
    cur.after(live);
  } // else: nothing drawn yet, draw into the empty one
  await S.skin.renderStage();
};

/** Redraw the active stage because what it shows changed; the other workspaces' kept stages are stale too. */
export const renderStageFresh = () => {
  dropStageCache();
  return S.skin.renderStage();
};

/** The stage element a workspace is drawn in, if it is drawn: the one on screen, or its kept one. */
const stageOf = (wsId) => (wsId === S.stageWs ? document.querySelector("#stage") : stageCache.get(wsId)) || null;

/**
 * An app was installed, or got a new version: start the tiles that show THAT app again, and no other tile.
 * The whole stage used to be drawn again for this, which started the app of every tile again: each one
 * blinked, lost what it showed and fetched its data anew, for an app it has nothing to do with (issue #212).
 * A stage where the app's tile cannot be found (a skin that draws its tiles another way) is drawn again whole,
 * as before.
 * @param {string} appId
 * @returns {number} how many tiles were started again
 */
export const remountTilesOf = (appId) => {
  let started = 0,
    missed = false;
  for (const ws of S.workspaces) {
    if (!(ws.panels || []).some((p) => p.source?.app === appId)) continue;
    const stage = stageOf(ws.id);
    if (!stage) continue; // not drawn yet: it is drawn from the installed apps when the owner goes there
    const tiles = [...stage.querySelectorAll("[data-wapp]")].filter((c) => /** @type {HTMLElement} */ (c).dataset.wapp === appId);
    if (!tiles.length) missed = true;
    for (const container of tiles) {
      if (container.classList.contains("w-expanded")) collapseExpandedWidget(container);
      const handle = widgetApps.get(container);
      widgetApps.delete(container);
      try {
        handle?.destroy();
      } catch {
        /* best effort: a failure here must not stop what follows */
      }
      for (const c of [...container.children]) if (!c.classList?.contains("wgrip") && !c.classList?.contains("edge-h")) c.remove();
      mountWidgetApp(container, appId);
      started++;
    }
  }
  if (missed) renderStageFresh();
  return started;
};

export const mountWidgetApp = async (container, appId) => {
  container.dataset.wapp = appId; // which app this tile shows: how the tile is found again (remountTilesOf)
  // A tile started again while its app was still loading: only the last start may stay in it.
  const turn = (container._wTurn = (container._wTurn || 0) + 1);
  const m = await findInstalled(appId);
  if (!m) {
    container.append(el("div", "w-sub", t("widget.noapp")));
    return;
  }
  // A graphics app opens as a window only: a tile is always on screen, and a WebGL scene there costs GPU all day.
  if (isGraphicsApp(m)) {
    container.append(el("div", "w-sub", t("widget.nographics")));
    return;
  }
  const baseUrl = new URL(`../apps/${appId}/`, import.meta.url);
  // Cache-bust by version so a rebuilt widget loads fresh past the SW's cache-first /apps/
  // (versions bump every build); without this, reload kept showing the stale old widget.
  const bust = m.version || "";
  const verdict = await verifyBundle(baseUrl, bust);
  if (!verdict.ok) {
    container.append(el("div", "w-sub", t("widget.badsig")));
    return;
  }
  // The tile is one of the FIXED sizes (widget-sizes.mjs): the size pinned on this panel, else the app's own
  // default, else the catalog default. The app is told its box and fills it — it never sizes the tile.
  const panel = widgetPanelFor(container, appId);
  const box = sizeBox(isWidgetSize(panel?.size) ? panel.size : isWidgetSize(m.widgetSize) ? m.widgetSize : DEFAULT_APP_SIZE);
  container.dataset.wsize = box.name;
  applyTileBox(container);
  // Until the app runs the tile says it is starting; if it cannot start, the tile says so and offers to try
  // again (it used to stay blank, or show two small words).
  const tile = container.closest(".w-tile") || container;
  tile.classList.add("w-loading");
  const cannot = () => {
    tile.classList.remove("w-loading");
    for (const c of [...container.children]) if (!c.classList?.contains("wgrip") && !c.classList?.contains("edge-h")) c.remove();
    const s = el("div", "w-state");
    const again = el("button", "", t("common.retry"));
    again.type = "button";
    again.onclick = () => {
      s.remove();
      mountWidgetApp(container, appId);
    };
    s.append(el("b", "", m.name?.[S.shell.lang] || m.name?.vi || appId), el("span", "", t("widget.error")), again);
    container.append(s);
  };
  try {
    const handle = await launchApp(
      m,
      baseUrl,
      {
        mount: container,
        widget: true,
        widgetSize: { name: box.name, w: box.w, h: box.h },
        theme: themeVars(),
        onLaunched: () => {
          tile.classList.remove("w-loading");
          for (const c of [...container.children])
            if (!["app-frame", "w-tap", "wgrip", "edge-h"].some((k) => c.classList?.contains(k))) c.remove();
          widgetTick();
        },
        // A widget app that traps/errors must NOT fail silently — report it so the OS can
        // self-heal (a buggy widget otherwise just shows nothing forever).
        onError: (msg, kind) => {
          if (kind === "app-error") api("/reports", { app_id: appId, version: m.version, error: msg, events: [] }).catch(() => {});
          else cannot(); // the app never started
        },
        onLog: () => {},
        onNotify: (msg) => hAppNotify(m, msg), // a widget's notification used to vanish
        onDataCommit: hDataCommit, // a widget's refused write is said too
        fetchEntities: async (manifest) => {
          const types = manifest.capabilities?.data?.read || [];
          const out = [];
          for (const t of types) {
            try {
              const r = await api("/data/query", { app_id: manifest.id, filter: { type: t } });
              if (r.ok) out.push(...r.items);
            } catch {
              /* the orchestrator is unreachable or refused: what is on screen stays as it is */
            }
          }
          return out;
        },
        onAiAsk: hAiAsk, // a widget tile gets the SAME host-mediated net/ai/files as a window
        onNetGet: hNetGet,
        onNetRequest: hNetRequest,
        onFileOp: hFileOp,
        onFilePick: hFilePick,
        onMediaUrl: hMediaUrl,
        onBucketOp: hBucketOp,
        onConnectorOp: hConnectorOp,
        onBucketUrl: hBucketUrl,
        onPictureUrl: hPictureUrl,
        fetchContext: hFetchContext,
        onCopy: hCopy,
        onOpenApp: hOpenApp,
        // A press on the tile's own surface (the app's frame tells the shell): the tile answers it.
        onPointerDown: () => pressed(container.closest(".w-tile") || container),
        onLocate: hLocate,
        loadStorage: hLoadStorage,
        writeStorage: hWriteStorage,
        mediaOrigin: MEDIA_ORIGIN,
      },
      bust,
    );
    // The tile was taken off the board while its app was loading (the board re-rendered, the widget was
    // removed): do not keep the app running in a tile nobody sees.
    if (!container.isConnected || container._wTurn !== turn) {
      handle.destroy();
      return;
    }
    /** @type {any} */ (handle).dataTypes = m.capabilities?.data?.read || []; // which data changes this tile is told about (data-refresh.js)
    widgetApps.set(container, handle);
    // A widget iframe swallows clicks + a sandboxed app can't expand itself → the SHELL adds a transparent
    // tap-catcher over the tile: tap ANYWHERE on the widget to expand it into a centered card (full detail
    // view), iOS-style. Added AFTER launch (onLaunched strips non-app-frame/non-w-tap children).
    // Tap-to-expand is OPT-IN per app: only if the manifest declares `expand` (a height). The tile grows
    // to that height in place, where the app's own @media reveals its detail view. Apps with nothing more
    // to show (e.g. a clock) omit `expand` → no tap-catcher, stay compact.
    if (m.expand) {
      const tap = el("div", "w-tap");
      tap.title = t("widget.expand");
      // Tap expands (collapse is driven by the backdrop / collapseExpandedWidget, since the tap-catcher
      // goes pointer-events:none while expanded so scroll reaches the app iframe).
      tap.onclick = () => {
        if (container.classList.contains("w-expanded")) return;
        container.classList.add("w-expanded");
        tap.title = t("widget.collapse");
        placeExpandedWidget(container, m.expand);
      };
      container.append(tap);
    }
    container.draggable = false; // reorder is the board's pointer drag on the grip, not an HTML5 drag of the tile
    if (!S.widgetTicker) S.widgetTicker = setInterval(widgetTick, 1000);
  } catch {
    cannot();
  }
};

// Expand a widget tile into a floating panel ANCHORED at the widget (grows from there), then auto-flipped
// + clamped to stay fully inside the stage area (never clips the screen edge, never overlaps the chat).
const placeExpandedWidget = (c, hWant = 460) => {
  // A transparent backdrop catches a tap-outside to close (iOS-style). Reorder-drag is already
  // suppressed while expanded (the grip's pointerdown bails on .w-expanded), so a drag inside the
  // expanded card scrolls the detail view instead of moving the tile.
  const bd = el("div", "w-backdrop");
  bd.onclick = () => collapseExpandedWidget(c);
  document.body.append(bd);
  c._wbd = bd;
  const r = c.getBoundingClientRect();
  const stageEl = document.querySelector("#windows") || document.querySelector("#stagewrap") || document.body;
  const s = stageEl.getBoundingClientRect(); // the window layer — the stage minus the floating chat panel (#may)
  const m = 12,
    W = 340;
  const h = Math.min(hWant, s.height - 2 * m, window.innerHeight - 2 * m);
  let left = Math.min(r.left, s.right - W - m); // prefer the widget's left, but keep W inside the stage (off the chat)
  left = Math.max(s.left + m, left);
  let top = r.top; // grow down from the widget…
  if (top + h > s.bottom - m) top = s.bottom - m - h; // …unless that clips the bottom → shift up to fit
  top = Math.max(s.top + m, top);
  for (const k of ["width", "height", "max-width", "max-height", "min-width", "min-height", "margin"]) c.style.removeProperty(k); // the board's forced tile box
  Object.assign(c.style, { position: "fixed", left: left + "px", top: top + "px", width: W + "px", height: h + "px", zIndex: "60" });
};

const collapseExpandedWidget = (c) => {
  c.classList.remove("w-expanded");
  if (c._wbd) {
    c._wbd.remove();
    c._wbd = null;
  }
  const tap = c.querySelector(".w-tap");
  if (tap) tap.title = t("widget.expand");
  for (const k of ["position", "left", "top", "width", "height", "zIndex"]) c.style[k] = "";
  applyTileBox(c);
};
