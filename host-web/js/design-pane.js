// The design gate: a draft previewed as a pane on the workspace before anything is built.
// Part of the shell presentation; split out of app.js verbatim (AUDIT.md Phase 6).
import { t } from "./i18n.js";
import { glyph } from "./icons.js";
import { S } from "./state.js";
import { api, launchPreview } from "./api.js";
import { MEDIA_ORIGIN, hMediaUrl } from "./app-host.js";
import { activeWs } from "./app.js";
import { layoutChat } from "./chat.js";
import { $, el, toast } from "./dom.js";
import { edgeResize, resizedBox } from "./edge-resize.js";
import { move, towards } from "./motion.js";
import { IC, lineIcon, pill, smallBtn } from "./settings.js";
import { themeVars } from "./shell-state.js";
import { appWins, closeWin, focusWin, saveSession, sysCard, winsHere, wsDragHooks } from "./windows.js";

// ---------- Design-spec gate: preview a draft as a pane on the workspace ----------
// A draft (static preview screens + transition map) renders with NO WASM via launchPreview. The user
// walks the flow + gives feedback in chat; the agent updates the draft → the pane re-renders live. On
// "OK" it's promoted to a real build over the same app id.
export const designWins = new Map(); // draftId -> { handle, bar, draft }

export const openDesignPreview = async (draft) => {
  const paneId = "__design__" + draft.id;
  const existing = appWins.get(paneId);
  if (existing) closeWin(existing); // reopen fresh with the latest draft
  const panel = el("section", "pane app-pane design-pane");
  const head = el("div", "pane-head");
  head.append(el("span", "grip", "⠿"), el("span", "ttl", draft.name || t("dsg.name")), el("span", "tag", t("dsg.tag")));
  const maxBtn = el("button", "icon-btn max-btn");
  maxBtn.append(glyph("maximize"), glyph("restore"));
  maxBtn.title = t("win.maxonly");
  const close = el("button", "icon-btn");
  close.append(glyph("close"));
  close.title = t("common.close");
  const ctrl = el("span", "pane-ctrl");
  ctrl.append(maxBtn, close);
  head.append(ctrl);
  const body = el("div", "pane-body design-body");
  const bar = el("div", "design-bar");
  const stage = el("div", "design-stage");
  const canvas = el("div", "design-canvas"); // the mock sits framed on a canvas, so it reads as a drawing, not a running app
  const foot = el("div", "design-foot");
  stage.append(canvas);
  body.append(bar, stage, foot);
  panel.append(head, body);
  $("#windows").append(panel);
  const win = { id: paneId, manifest: { id: paneId }, handle: null, body, panel, recent: [], ws: activeWs()?.id };
  appWins.set(paneId, win);
  const w = setupAppWindow(panel, head, winsHere().length - 1, wsDragHooks(win));
  win.setGeom = w.setGeom;
  win.state = w.getState;
  maxBtn.onclick = w.toggleMax;
  close.onclick = () => {
    closeWin(win);
    designWins.delete(draft.id);
  };
  panel.addEventListener("pointerdown", () => focusWin(win), true);
  focusWin(win);
  if (S.tileMode) relayout();
  const handle = await launchPreview(
    { id: paneId, capabilities: {} },
    { screens: draft.screens || [], transitions: draft.transitions || {}, start: draft.start },
    {
      mount: canvas,
      theme: themeVars(),
      mediaOrigin: MEDIA_ORIGIN,
      onMediaUrl: hMediaUrl,
      onPointerDown: () => S.focusedId !== paneId && focusWin(win),
      onError: (m) => body.prepend(sysCard(t("dsg.err"), String(m), "error")),
    },
  );
  win.handle = handle;
  const rec = { handle, bar, foot, draft };
  designWins.set(draft.id, rec);
  renderDesignBar(rec);
};

/** Draw the pane's two strips around the mock: screens + state + the build button above, guidance below. */
export const renderDesignBar = (rec) => {
  const { bar, foot, draft, handle } = rec;
  const list = draft.screens || [];
  const built = draft.status === "promoted"; // a build was started from this draft (not: it succeeded)
  const onApp = !!draft.basedOn; // drawn on top of an installed app: only some screens are new
  const isChanged = (id) => onApp && (draft.changed || []).includes(id);
  const tabs = el("div", "design-tabs");
  tabs.setAttribute("role", "tablist");
  const count = el("span", "design-count");
  const show = (i) => {
    [...tabs.children].forEach((x, k) => {
      x.classList.toggle("active", k === i);
      x.setAttribute("aria-selected", String(k === i));
    });
    count.textContent = list.length > 1 ? `${i + 1} / ${list.length}` : "";
    tabs.children[i]?.scrollIntoView({ block: "nearest", inline: "nearest" });
  };
  list.forEach((s, i) => {
    const b = el("button", "design-tab", s.label || s.id);
    b.type = "button";
    b.setAttribute("role", "tab");
    if (isChanged(s.id)) {
      b.classList.add("changed");
      b.title = t("dsg.changed");
    }
    b.onclick = () => {
      handle.gotoScreen(s.id);
      show(i);
    };
    tabs.append(b);
  });
  const status = pill(t(built ? "dsg.sent" : "dsg.draft"), built ? "ok" : "idle");
  status.classList.add("design-status");
  const kind = built ? "again" : draft.targetAppId ? "update" : "new";
  const go = smallBtn(t("dsg.build." + kind), "primary design-build");
  go.dataset.act = "build-design";
  go.dataset.kind = kind;
  go.onclick = () => promoteDesign(draft.id, go);
  const end = el("div", "design-bar-end");
  end.append(status, go);
  bar.replaceChildren(tabs, end);

  const asked = (draft.ownerChanges || []).filter(Boolean);
  const note = el("div", "design-note");
  note.append(
    lineIcon(IC.chat),
    el(
      "span",
      "",
      asked.length
        ? `${t("dsg.note.with")} ${asked.join("; ")}`
        : built
          ? t("dsg.note.sent")
          : onApp
            ? t("dsg.note.onapp")
            : t("dsg.note.draft"),
    ),
  );
  note.title = note.textContent;
  foot.replaceChildren(note, count);
  show(
    Math.max(
      0,
      list.findIndex((s) => s.id === draft.start),
    ),
  );
};

const promoteDesign = async (id, btn) => {
  const label = btn ? btn.textContent : "";
  if (btn) {
    btn.disabled = true;
    btn.textContent = t("dsg.sending");
  }
  try {
    const r = await api("/design/promote", { id });
    if (!r || !r.ok) throw new Error((r && r.error) || t("dsg.fail"));
    // The build now runs in the background (its card arrives in chat). The draft's new state comes back as a
    // design-update, which redraws this bar; the toast is the immediate confirmation.
    toast(t("dsg.toast"), t("dsg.toast.body"));
  } catch (e) {
    toast(t("dsg.fail"), String((e && e.message) || e));
    if (btn) {
      btn.disabled = false;
      btn.textContent = label;
    }
  }
};

// Phone mode (narrow/touch): below this width the desktop window-manager is OFF and the layout goes
// full-screen / home-first (apps fill the screen, chat is an overlay). CSS keys off `.phone` on #os; JS
// guards key off isPhone(). One codebase — see docs/design/phone-mode.md.
export const isPhone = () => window.matchMedia("(max-width: 640px)").matches;

export const applyPhoneClass = () => {
  const os = document.getElementById("os");
  if (os) os.classList.toggle("phone", isPhone());
  layoutChat();
};

// Make the app pane a draggable + resizable window. A transparent shield during
// drag/resize keeps the app iframe from swallowing the mouse events.
export const setupAppWindow = (panel, head, index = 0, hooks = {}) => {
  const stage = $("#windows");
  const sr = stage.getBoundingClientRect();
  const w = Math.min(780, Math.max(320, sr.width - 24));
  const h = Math.min(660, Math.max(240, sr.height - 24));
  const off = (index % 6) * 30; // cascade so a new window doesn't hide the last
  const geom = {
    left: Math.max(8, Math.min(sr.width - w - 8, (sr.width - w) / 2 + off)),
    top: Math.max(8, (sr.height - h) / 2 - 30 + off),
    width: w,
    height: h,
  };
  const apply = () => {
    panel.style.left = geom.left + "px";
    panel.style.top = geom.top + "px";
    panel.style.width = geom.width + "px";
    panel.style.height = geom.height + "px";
  };
  apply();
  const drag = (e, cursor, onMove, track = false) => {
    if (S.tileMode || panel.classList.contains("maximized") || isPhone()) return; // grid-managed when tiled; no window-drag on phone (apps are full-screen)

    e.preventDefault();
    const shield = el("div", "drag-shield");
    shield.style.cursor = cursor;
    document.body.append(shield);
    const sx = e.clientX,
      sy = e.clientY;
    const start = { ...geom };
    const rect = stage.getBoundingClientRect();
    const move = (ev) => {
      onMove(ev.clientX - sx, ev.clientY - sy, start, rect);
      apply();
      if (track) hooks.onDrag?.(ev.clientX, ev.clientY);
    };
    const up = (ev) => {
      document.removeEventListener("pointermove", move);
      document.removeEventListener("pointerup", up);
      shield.remove();
      // Dropped on a workspace in the rail → the window goes there, back at the place it was dragged from.
      if (track && hooks.onDrop?.(ev.clientX, ev.clientY)) {
        Object.assign(geom, start);
        apply();
      }
      saveSession();
    };
    document.addEventListener("pointermove", move);
    document.addEventListener("pointerup", up);
  };
  head.addEventListener("pointerdown", (e) => {
    if (e.target.closest("button")) return; // let the control buttons work
    drag(
      e,
      "move",
      (dx, dy, s, rect) => {
        geom.left = Math.max(0, Math.min(rect.width - 60, s.left + dx));
        geom.top = Math.max(0, Math.min(rect.height - 40, s.top + dy));
      },
      true,
    );
  });
  // The mark in the lower right corner says the window can be resized; the handles that do it are on every
  // edge and corner (js/edge-resize.js).
  panel.append(el("div", "pane-resize"));
  let from = null,
    room = null;
  edgeResize(panel, {
    edges: ["n", "e", "s", "w", "ne", "nw", "se", "sw"],
    enabled: () => !S.tileMode && !panel.classList.contains("maximized") && !isPhone(), // as for moving it
    onStart: () => {
      from = { ...geom };
      room = stage.getBoundingClientRect();
    },
    onMove: (edge, dx, dy) => {
      Object.assign(geom, resizedBox(from, edge, dx, dy, { width: room.width, height: room.height, minWidth: 300, minHeight: 220 }));
      apply();
    },
    onEnd: () => saveSession(),
  });
  return {
    toggleMax: () => {
      // The window is seen growing from where it was (or shrinking back to it): drawn at its new place, it
      // starts looking as it did at the old one.
      const from = panel.getBoundingClientRect();
      panel.classList.toggle("maximized");
      if (!panel.classList.contains("maximized")) apply();
      panel.style.transformOrigin = "0 0";
      move(panel, [{ transform: towards(from, panel.getBoundingClientRect()) }, { transform: "none" }], 200);
      saveSession();
    },
    setGeom: (g) => {
      Object.assign(geom, g);
      apply();
    },
    getState: () => ({
      left: geom.left,
      top: geom.top,
      width: geom.width,
      height: geom.height,
      maximized: panel.classList.contains("maximized"),
    }),
  };
};

// Auto-tiling: arrange all open windows into a grid that fills the stage. Rows
// pack left-to-right; the last row stretches to fill. Re-run on open/close/resize.
export const relayout = () => {
  const layer = $("#windows");
  layer.classList.toggle("tiled", S.tileMode);
  const wins = winsHere().filter((w) => !w.minimized); // this workspace's windows; minimized apps are hidden → no tile slot
  if (!S.tileMode || !wins.length) return;
  const r = layer.getBoundingClientRect();
  const pad = 8,
    gap = 8;
  const n = wins.length;
  const cols = Math.ceil(Math.sqrt(n));
  const rows = Math.ceil(n / cols);
  const ch = (r.height - pad * 2 - gap * (rows - 1)) / rows;
  wins.forEach((win, i) => {
    const row = Math.floor(i / cols);
    const inRow = Math.min(cols, n - row * cols);
    const col = i - row * cols;
    const cw = (r.width - pad * 2 - gap * (inRow - 1)) / inRow;
    win.panel.classList.remove("maximized");
    win.setGeom && win.setGeom({ left: pad + col * (cw + gap), top: pad + row * (ch + gap), width: cw, height: ch });
  });
};

export const toggleTile = () => {
  S.tileMode = !S.tileMode;
  $("#tile-btn").classList.toggle("on", S.tileMode);
  relayout();
  saveSession();
};
