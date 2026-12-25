// Home widgets: an app mounted in a tile and fed clock ticks, and the widget board — fixed-size tiles on one grid whose layout the core owns.
// Part of the shell presentation; split out of app.js verbatim (AUDIT.md Phase 6).
import { t } from "./i18n.js";
import { S } from "./state.js";
import {
  sizeBox,
  boardCols,
  isWidgetSize,
  layoutPanels,
  isFree,
  nearestSize,
  resolveWant,
  CELL,
  GAP,
  DEFAULT_APP_SIZE,
  DEFAULT_LENS_SIZE,
} from "./widget-sizes.mjs";
import { activeWs } from "./app.js";
import { $, el } from "./dom.js";
import { edgeResize } from "./edge-resize.js";
import { move as play, pressed, towards } from "./motion.js";
import { shellCommit } from "./shell-state.js";
import { appWins } from "./windows.js";

// ---------- mini-app widgets (a view-app mounted in a panel, fed wall-clock ticks) ----------
// The second kind of widget: instead of a fixed shell-drawn lens, a panel can host a
// view-tier APP that draws itself freely. The app has no clock of its own (sealed WASI),
// so the TRUSTED shell feeds it the time every second via an on_event tick — that's how a
// master-built clock widget can show live seconds / AM-PM / analog hands.
export const widgetApps = new Map(); // container element -> app handle

// The 1s timer tick. ALL values ASCII/numeric (a localized weekday crashes apps that slice JSON by byte).
// `epoch` = ms since 1970 so a countdown/stopwatch app can compute elapsed = epoch - its stored start.
const timerTickEvent = () => {
  const d = new Date();
  const h24 = d.getHours();
  return {
    source: "timer",
    event: "tick",
    h24,
    h12: ((h24 + 11) % 12) + 1,
    minute: d.getMinutes(),
    second: d.getSeconds(),
    ampm: h24 < 12 ? "AM" : "PM",
    weekday: d.getDay(),
    day: d.getDate(),
    month: d.getMonth() + 1,
    year: d.getFullYear(),
    iso: d.toISOString(),
    epoch: d.getTime(),
  };
};

export const widgetTick = () => {
  const ev = timerTickEvent();
  for (const h of widgetApps.values()) {
    try {
      h.sendEvent(ev);
    } catch {
      /* best effort: a failure here must not stop what follows */
    }
  }
};

// Windowed view apps that OPT IN (manifest `tick = true`, e.g. a cooking-timer) also get the 1s tick, so a
// countdown/live counter updates every second without any JS of its own. Only opted-in open apps re-render.
const appTick = () => {
  const ev = timerTickEvent();
  for (const w of appWins.values())
    if (w.manifest?.tick) {
      try {
        w.handle?.sendEvent(ev);
      } catch {
        /* best effort: a failure here must not stop what follows */
      }
    }
};

export const ensureAppTicker = () => {
  const any = [...appWins.values()].some((w) => w.manifest?.tick);
  if (any && !S.appTicker) S.appTicker = setInterval(appTick, 1000);
  else if (!any && S.appTicker) {
    clearInterval(S.appTicker);
    S.appTicker = null;
  }
};

// Tear down the widget apps of the stage ON SCREEN (a skin calls this before it redraws that stage). Widget
// apps on the kept stages of other workspaces (stageCache) stay alive — that is what keeps a workspace switch
// from relaunching every widget.
export const clearWidgetApps = () => {
  const stage = document.querySelector("#stage");
  for (const [container, h] of [...widgetApps]) {
    if (container.isConnected && stage && !stage.contains(container)) continue; // lives on another workspace's stage
    try {
      h.destroy();
    } catch {
      /* best effort: a failure here must not stop what follows */
    }
    widgetApps.delete(container);
  }
  if (!widgetApps.size && S.widgetTicker) {
    clearInterval(S.widgetTicker);
    S.widgetTicker = null;
  }
};

// ---------- the widget board: fixed-size tiles at cells of one grid (CORE owns the layout, a skin owns the look) ----------
// Every home widget is a tile of a size from widget-sizes.mjs, sitting at a CELL of the board (panel.at =
// {c, r}); a tile stays where it was put. A skin renders its tiles into one row element (class "soft-row",
// each tile carrying data-pid); after each stage render CORE adopts that row as the board: it computes every
// tile's cell with layoutPanels (never overlapping; re-flowed when the board is narrower than the places
// saved, e.g. on a phone) and writes it as an explicit grid position. Drag a tile and the grid shows: free
// cells to drop on, the tile's footprint green where it can land and red where it cannot.
export const widgetPanelFor = (container, appId) => {
  const panels = activeWs()?.panels || [];
  const pid = container?.dataset?.pid;
  return (pid && panels.find((p) => p.id === pid)) || panels.find((p) => p.source?.app === appId) || null;
};

/** Size a tile that is NOT on a board (a work-space pane, a skin with its own layout): the nominal box, inline. */
export const applyTileBox = (tile) => {
  if (tile.classList.contains("w-expanded")) return;
  if (tile.classList.contains("w-tile")) {
    tile.style.width = "";
    tile.style.height = "";
    layoutBoard(tile.parentElement);
    return;
  }
  const b = sizeBox(tile.dataset.wsize);
  Object.assign(tile.style, { width: b.w + "px", height: b.h + "px", maxWidth: "100%" });
};

/** The board's geometry right now: column count, column width, and where its first cell starts on screen. */
const boardGeometry = (row) => {
  const cs = getComputedStyle(row);
  const padL = parseFloat(cs.paddingLeft || "0"),
    padT = parseFloat(cs.paddingTop || "0");
  const width = row.clientWidth - padL - parseFloat(cs.paddingRight || "0");
  if (!(width > 0)) return null;
  const { cols, fluid } = boardCols(width);
  const colW = fluid ? (width - (cols - 1) * GAP) / cols : CELL;
  const r = row.getBoundingClientRect();
  return { cols, fluid, colW, left: r.left + row.clientLeft + padL, top: r.top + row.clientTop + padT - row.scrollTop };
};

/** The panels of the active workspace that have a tile on this board, each with the size its tile shows. */
const boardPanels = (row) => {
  const tiles = new Map([...row.children].filter((t) => t.classList.contains("w-tile")).map((t) => [t.dataset.pid, t]));
  return (activeWs()?.panels || []).filter((p) => tiles.has(p.id)).map((p) => ({ ...p, size: tiles.get(p.id).dataset.wsize }));
};

// The board's layout is written INLINE with !important: a generated skin's stylesheet can out-rank any core
// selector (one shipped `#stage.home .home-desk > .widget-col > .soft-row { grid-template-columns: … !important }`
// and squeezed every tile), but nothing in a stylesheet beats an inline !important declaration.
export const force = (node, props) => {
  for (const [k, v] of Object.entries(props)) node.style.setProperty(k, v, "important");
};

const BOARD_BOX = {
  display: "grid",
  "grid-auto-rows": CELL + "px",
  "grid-auto-flow": "row",
  gap: GAP + "px",
  "justify-content": "start",
  "align-content": "start",
  "justify-items": "stretch",
  "align-items": "stretch",
  "max-width": "none",
  "min-width": "0",
  "box-sizing": "border-box",
  position: "relative",
  "flex-wrap": "nowrap",
  transform: "none",
  zoom: "1",
};

const TILE_BOX = {
  width: "auto",
  height: "auto",
  "min-width": "0",
  "min-height": "0",
  "max-width": "none",
  "max-height": "none",
  margin: "0",
  "box-sizing": "border-box",
  "justify-self": "stretch",
  "align-self": "stretch",
  zoom: "1",
};

/**
 * The board takes the width its place offers, less its own side margins. A skin may put a margin on the row
 * (it decides where the board sits); with a plain 100% the row then stood out of its box by that margin and
 * the stage scrolled sideways. A browser keeps the last of these it understands.
 */
const BOARD_WIDTHS = ["100%", "-moz-available", "-webkit-fill-available", "stretch"];

export const layoutBoard = (row) => {
  if (!row || !row.classList?.contains("w-board")) return null;
  force(row, BOARD_BOX); // before measuring: the skin's own row layout must not shape the geometry
  for (const width of BOARD_WIDTHS) force(row, { width });
  const g = boardGeometry(row);
  if (!g) return null;
  row.style.setProperty("--w-cols", String(g.cols));
  row.classList.toggle("w-fluid", g.fluid);
  force(row, { "grid-template-columns": g.fluid ? `repeat(${g.cols}, minmax(0, 1fr))` : `repeat(${g.cols}, ${CELL}px)` });
  const placed = layoutPanels(boardPanels(row), g.cols);
  const byId = new Map(placed.map((p) => [p.id, p]));
  for (const t of row.children) {
    const p = byId.get(t.dataset?.pid);
    if (!p || !t.classList.contains("w-tile")) continue;
    if (!t.classList.contains("w-expanded")) force(t, TILE_BOX);
    force(t, { "grid-column": `${p.c + 1} / span ${p.cols}`, "grid-row": `${p.r + 1} / span ${p.rows}` });
  }
  row._wPlaced = placed;
  row._wGeom = g;
  return placed;
};

const boardObserver =
  typeof ResizeObserver === "function"
    ? new ResizeObserver((entries) => {
        for (const e of entries) layoutBoard(e.target);
      })
    : null;

/**
 * Save where every tile on the board is now (so nothing shifts later), with `moves` applied on top, and
 * `sizes`: a new size name for a tile the owner resized.
 */
const pinBoard = async (row, moves = {}, sizes = {}) => {
  const ws = activeWs();
  const placed = row._wPlaced || layoutBoard(row);
  if (!ws || !placed) return;
  const at = new Map(placed.map((p) => [p.id, { c: p.c, r: p.r }]));
  for (const [id, cell] of Object.entries(moves)) at.set(id, cell);
  const next = (ws.panels || []).map((p) => {
    const { want: _w, br: _b, ...rest } = p;
    const sized = sizes[p.id] ? { ...rest, size: sizes[p.id] } : rest;
    return at.has(p.id) ? { ...sized, at: at.get(p.id) } : sized;
  });
  ws.panels = next; // so a re-render before the commit echoes back shows the new places
  layoutBoard(row);
  try {
    await shellCommit([{ kind: "patch", id: ws.id, patch: { panels: next } }]);
  } catch (e) {
    console.warn("[shell] a change to the shell's layout was not saved", e);
  }
};

// A move the master asked for arrives as a wish on the panel (panel.want = {to, of}); only here is the real
// board known, so turn each wish into a cell against the current layout and save it.
export const resolveWants = async (row) => {
  const wants = (activeWs()?.panels || []).filter((p) => p.want);
  const g = row._wGeom;
  if (!wants.length || !g || !row._wPlaced) return;
  const moves = {};
  let placed = row._wPlaced;
  for (const p of wants) {
    const cell = resolveWant(placed, p.id, p.want.to, p.want.of || null, g.cols);
    if (!cell) continue;
    moves[p.id] = cell;
    placed = placed.map((x) => (x.id === p.id ? { ...x, ...cell } : x));
  }
  await pinBoard(row, moves); // also clears the wishes that could not be resolved
};

// Drag a tile: while it is held the board shows its grid. The tile rides with the pointer; its footprint
// snaps to the cells under it — green where it can land (free cells; its own old place counts as free), red
// where another tile is. Releasing on green puts it there and nowhere else; no other tile moves. A tile is
// grabbed by its grip (at once), or — a shell lens tile, or the tap layer of an expandable app tile —
// anywhere on it once the pointer has moved a little (a plain tap still expands).
const enableBoardDrag = (row) => {
  if (row._wDrag) return;
  row._wDrag = true;
  row.addEventListener("pointerdown", (e) => {
    if (e.button > 0) return;
    const tile = e.target.closest?.(".w-tile");
    if (!tile || tile.parentElement !== row || tile.classList.contains("w-expanded")) return;
    const onGrip = !!e.target.closest(".wgrip");
    const isLens = !tile.classList.contains("soft-app");
    if (!onGrip && !isLens && !e.target.closest(".w-tap")) return; // inside an app's own surface: not ours
    pressed(tile);
    const src = e.target;
    const x0 = e.clientX,
      y0 = e.clientY;
    let dragging = false,
      cell = null,
      free = false,
      grid = null,
      foot = null,
      g = null,
      me = null,
      start = null;
    const begin = () => {
      const placed = layoutBoard(row);
      g = row._wGeom;
      me = placed?.find((p) => p.id === tile.dataset.pid);
      if (!g || !me) return false;
      dragging = true;
      try {
        src.setPointerCapture(e.pointerId);
      } catch {
        /* best effort: the browser may refuse this, and nothing depends on it */
      }
      start = tile.getBoundingClientRect();
      // The grid: every cell down to a few rows under the lowest tile, so there is always room to drop below.
      const rows = Math.max(0, ...placed.map((p) => p.r + p.rows)) + me.rows + 1;
      row.style.minHeight = rows * CELL + (rows - 1) * GAP + "px";
      grid = el("div", "w-cells");
      for (let r = 0; r < rows; r++)
        for (let c = 0; c < g.cols; c++) {
          const d = el("div", "w-cell" + (isFree(placed, { c, r, cols: 1, rows: 1 }, g.cols, me.id) ? "" : " taken"));
          Object.assign(d.style, {
            left: c * (g.colW + GAP) + "px",
            top: r * (CELL + GAP) + "px",
            width: g.colW + "px",
            height: CELL + "px",
          });
          grid.append(d);
        }
      foot = el("div", "w-foot");
      grid.append(foot);
      const br = row.getBoundingClientRect();
      Object.assign(grid.style, { left: g.left - br.left - row.clientLeft + "px", top: g.top - br.top - row.clientTop + "px" });
      row.append(grid);
      tile.classList.add("dragging");
      row.classList.add("reordering"); // shields the app iframes so the pointer keeps reaching the board
      return true;
    };
    const move = (ev) => {
      if (!dragging) {
        if (Math.hypot(ev.clientX - x0, ev.clientY - y0) < 6) return;
        if (!begin()) return;
      }
      ev.preventDefault();
      const dx = ev.clientX - x0,
        dy = ev.clientY - y0;
      tile.style.transform = `translate(${dx}px, ${dy}px)`; // the tile follows the hand
      // The cell its top-left corner is nearest to, kept on the board.
      const c = Math.max(0, Math.min(g.cols - me.cols, Math.round((start.left + dx - g.left) / (g.colW + GAP))));
      const r = Math.max(0, Math.round((start.top + dy - g.top) / (CELL + GAP)));
      cell = { c, r };
      free = isFree(row._wPlaced, { c, r, cols: me.cols, rows: me.rows }, g.cols, me.id);
      foot.className = "w-foot " + (free ? "ok" : "no");
      Object.assign(foot.style, {
        left: c * (g.colW + GAP) + "px",
        top: r * (CELL + GAP) + "px",
        width: me.cols * g.colW + (me.cols - 1) * GAP + "px",
        height: me.rows * CELL + (me.rows - 1) * GAP + "px",
        display: "block",
      });
    };
    const done = async (drop) => {
      window.removeEventListener("pointermove", move, true);
      window.removeEventListener("pointerup", up, true);
      window.removeEventListener("pointercancel", cancel, true);
      if (!dragging) return;
      grid?.remove();
      row.style.minHeight = "";
      const held = tile.getBoundingClientRect(); // where the hand let go of it
      tile.classList.remove("pressed");
      tile.style.transform = "";
      // Let go, the tile is seen settling: into its new place, or back to the one it came from.
      const settle = () => {
        const now = row.querySelector(`:scope > .w-tile[data-pid="${CSS.escape(String(tile.dataset.pid))}"]`) || tile;
        play(now, [{ transform: towards(held, now.getBoundingClientRect()) }, { transform: "none" }], 200);
      };
      tile.classList.remove("dragging");
      row.classList.remove("reordering");
      // The click that follows a drag must not expand the tile / press what is under the pointer.
      const eat = (ce) => {
        ce.stopPropagation();
        ce.preventDefault();
      };
      window.addEventListener("click", eat, true);
      setTimeout(() => window.removeEventListener("click", eat, true), 0);
      if (!drop || !cell || !free || (cell.c === me.c && cell.r === me.r)) return settle();
      await pinBoard(row, { [me.id]: cell });
      settle();
    };
    const up = () => done(true);
    const cancel = () => done(false);
    window.addEventListener("pointermove", move, true);
    window.addEventListener("pointerup", up, true);
    window.addEventListener("pointercancel", cancel, true);
    if (onGrip) {
      e.preventDefault();
      begin();
    }
  });
};

// Resize a tile by its right edge, its bottom edge or the corner between them (js/edge-resize.js). A tile is
// one of the fixed sizes and stays one: while the edge is dragged the board shows the footprint of the nearest
// size that has room where the tile is, and letting go gives the tile that size. Its place does not change
// and no other tile moves. The app in the tile is told its new box by being started again.
const enableTileResize = (row, tile) => {
  if (tile._wEdge) return;
  let placed = null,
    g = null,
    me = null,
    grid = null,
    foot = null,
    pick = "";
  tile._wEdge = edgeResize(tile, {
    edges: ["e", "s", "se"],
    enabled: () => tile.parentElement === row && !tile.classList.contains("w-expanded"),
    onStart: () => {
      placed = layoutBoard(row);
      g = row._wGeom;
      me = placed?.find((p) => p.id === tile.dataset.pid);
      if (!g || !me) return false;
      pick = tile.dataset.wsize;
      grid = el("div", "w-cells");
      foot = el("div", "w-foot ok");
      grid.append(foot);
      const br = row.getBoundingClientRect();
      Object.assign(grid.style, { left: g.left - br.left - row.clientLeft + "px", top: g.top - br.top - row.clientTop + "px" });
      row.append(grid);
    },
    onMove: (edge, dx, dy) => {
      const wantCols = me.cols + (edge.includes("e") ? dx / (g.colW + GAP) : 0);
      const wantRows = me.rows + (edge.includes("s") ? dy / (CELL + GAP) : 0);
      const fits = (_name, cols, rows) => isFree(placed, { c: me.c, r: me.r, cols, rows }, g.cols, me.id);
      pick = nearestSize(wantCols, wantRows, fits, tile.dataset.wsize);
      const b = sizeBox(pick);
      Object.assign(foot.style, {
        left: me.c * (g.colW + GAP) + "px",
        top: me.r * (CELL + GAP) + "px",
        width: b.cols * g.colW + (b.cols - 1) * GAP + "px",
        height: b.rows * CELL + (b.rows - 1) * GAP + "px",
        display: "block",
      });
      tile.dataset.wpick = pick;
    },
    onEnd: async () => {
      grid?.remove();
      delete tile.dataset.wpick;
      if (!me || !pick || pick === tile.dataset.wsize) return;
      tile.dataset.wsize = pick;
      await pinBoard(row, {}, { [me.id]: pick });
      // What is in the tile was drawn for the old box: draw the stage again, as after any change to a panel.
      await S.skin?.renderStage?.();
    },
  });
};

export const adoptWidgetBoards = () => {
  const stage = $("#stage");
  if (!stage) return;
  boardObserver?.disconnect();
  const byId = new Map((activeWs()?.panels || []).map((p) => [p.id, p]));
  for (const row of stage.querySelectorAll(".soft-row")) {
    row.classList.add("w-board");
    for (const t of row.children) {
      const panel = byId.get(t.dataset?.pid);
      if (!panel) continue;
      t.classList.add("w-tile");
      t.draggable = false; // moving is pointer-driven (works on touch); no HTML5 drag ghost
      t.dataset.wsize = isWidgetSize(panel.size)
        ? panel.size
        : isWidgetSize(t.dataset.wsize)
          ? t.dataset.wsize
          : panel.source?.app
            ? DEFAULT_APP_SIZE
            : DEFAULT_LENS_SIZE;
      if (!t.classList.contains("w-expanded")) {
        t.style.width = "";
        t.style.height = "";
      }
      if (!t.querySelector(":scope > .wgrip")) t.prepend(el("div", "wgrip", "⠿"));
      enableTileResize(row, t);
    }
    layoutBoard(row);
    enableBoardDrag(row);
    boardObserver?.observe(row);
    resolveWants(row).catch(() => {});
  }
};

/** Wrap a skin so CORE lays the widget board out after every stage render, whatever the skin drew. */
export const withBoard = (s) => ({
  ...s,
  renderStage: async (...a) => {
    const ws = activeWs()?.id || null;
    const r = await s.renderStage(...a);
    S.stageWs = ws;
    try {
      adoptWidgetBoards();
    } catch {
      /* best effort: a failure here must not stop what follows */
    }
    return r;
  },
});
