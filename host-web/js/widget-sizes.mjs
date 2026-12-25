// The fixed widget sizes — ONE catalog shared by the shell (tile layout), the SDK env event, the build
// prompts, the master's tools and the fit check. A widget never sizes its own tile: the shell gives it a
// box from this list and the app fills it. Sizes are in grid cells (CELL px square, GAP px apart), so any
// mix of them packs on one grid without overlapping.

export const CELL = 80;
export const GAP = 12;

/** @typedef {{cols:number, rows:number, use:string}} WidgetSize */

/** @type {Record<string, WidgetSize>} */
export const WIDGET_SIZES = {
  chip: { cols: 2, rows: 1, use: "one value or the time, a single line" },
  small: { cols: 2, rows: 2, use: "one figure with a label, an icon and a number" },
  strip: { cols: 4, rows: 1, use: "one line of text or a row of 3-4 small values" },
  wide: { cols: 4, rows: 2, use: "a headline with a detail line, a figure plus 2-3 secondary values" },
  tall: { cols: 2, rows: 4, use: "a short vertical list (4-5 rows)" },
  large: { cols: 4, rows: 4, use: "a chart, a list of 5-6 rows, a small dashboard" },
  banner: { cols: 6, rows: 2, use: "several figures side by side, a horizontal timeline" },
  panel: { cols: 6, rows: 4, use: "a wide chart or a table" },
  poster: { cols: 4, rows: 6, use: "a long list or a feed (8-10 rows)" },
};

export const DEFAULT_APP_SIZE = "wide";
export const DEFAULT_LENS_SIZE = "chip";

/** @param {number} n cells @returns {number} px */
export const cellsPx = (n) => n * CELL + (n - 1) * GAP;

/** @param {unknown} name @returns {name is string} */
export const isWidgetSize = (name) => typeof name === "string" && Object.hasOwn(WIDGET_SIZES, name);

/**
 * @param {unknown} name
 * @param {string} [fallback]
 * @returns {string} a valid size name
 */
export const sizeName = (name, fallback = DEFAULT_APP_SIZE) => (isWidgetSize(name) ? name : fallback);

/**
 * Nominal pixel box of a size (what the tile measures on any board at least 4 cells wide).
 * @param {unknown} name
 * @returns {{name:string, cols:number, rows:number, w:number, h:number}}
 */
export const sizeBox = (name) => {
  const n = sizeName(name);
  const { cols, rows } = WIDGET_SIZES[n];
  return { name: n, cols, rows, w: cellsPx(cols), h: cellsPx(rows) };
};

/**
 * How a board of a given width lays its cells out. Wide enough for 4 cells → exact CELL-px columns, as many
 * as fit; narrower (a phone, a slim side column) → 4 or 2 equal fluid columns. Rows are always CELL px.
 * @param {number} width board content width in px
 * @returns {{cols:number, fluid:boolean}}
 */
export const boardCols = (width) => {
  const fit = Math.floor((width + GAP) / (CELL + GAP));
  if (fit >= 4) return { cols: fit, fluid: false };
  return { cols: width >= 300 ? 4 : 2, fluid: true };
};

/** The narrowest a tile of this size gets on a small screen (4 fluid columns on a ~320px board). */
export const narrowBox = (name) => {
  const b = sizeBox(name);
  const cols = Math.min(b.cols, 4);
  const cell = (320 - 3 * GAP) / 4;
  return { ...b, cols, w: Math.round(cols * cell + (cols - 1) * GAP) };
};

/**
 * The size a tile takes when its edge is dragged to about `wantCols` by `wantRows` cells: the nearest of the
 * fixed sizes that fits there. A tile has no size of its own between them: the app in it was made for one.
 * @param {number} wantCols
 * @param {number} wantRows
 * @param {(name: string, cols: number, rows: number) => boolean} fits whether a size has room where the tile is
 * @param {string} current the size it has now, kept when nothing else fits and on a tie
 * @returns {string} a size name
 */
export const nearestSize = (wantCols, wantRows, fits, current) => {
  let best = null;
  for (const name of Object.keys(WIDGET_SIZES)) {
    const { cols, rows } = WIDGET_SIZES[name];
    if (name !== current && !fits(name, cols, rows)) continue;
    const d = Math.abs(cols - wantCols) + Math.abs(rows - wantRows);
    if (!best || d < best.d || (d === best.d && name === current)) best = { name, d };
  }
  return best ? best.name : current;
};

/** One line per size for a model prompt: `name WxH px — use`. */
export const sizeCatalogText = () =>
  Object.keys(WIDGET_SIZES)
    .map((n) => {
      const b = sizeBox(n);
      return `${n} ${b.w}x${b.h}px — ${WIDGET_SIZES[n].use}`;
    })
    .join("\n");

// ── placement ──
// A tile sits at a CELL of the board: panel.at = {c, r} (0-based column, row). Nothing flows: a tile placed
// by the owner stays where it was put, whatever happens to the others. A panel with no `at` yet (just
// added), or whose `at` does not fit this board (a phone has fewer columns) or is already taken, is
// auto-placed in the first free spot, reading order. `layoutPanels` is the one function that turns panels
// into positions — the shell draws from it, drag-drop tests free cells against it, and a move the master
// asks for ("below the clock") is resolved against it.

/** @typedef {{id:string, c:number, r:number, cols:number, rows:number, auto:boolean}} Placed */

const overlaps = (a, b) => a.c < b.c + b.cols && b.c < a.c + a.cols && a.r < b.r + b.rows && b.r < a.r + a.rows;

/**
 * Is the box free on this board (inside the columns, on no other tile)?
 * @param {Placed[]} placed
 * @param {{c:number, r:number, cols:number, rows:number}} box
 * @param {number} boardColsN
 * @param {string} [ignoreId] a tile to ignore (the one being moved)
 */
export const isFree = (placed, box, boardColsN, ignoreId) =>
  Number.isInteger(box.c) &&
  Number.isInteger(box.r) &&
  box.c >= 0 &&
  box.r >= 0 &&
  box.c + box.cols <= boardColsN &&
  !placed.some((p) => p.id !== ignoreId && overlaps(p, box));

/**
 * Positions for every panel on a board `boardColsN` columns wide. Never overlaps, never leaves the board.
 * @param {Array<{id:string, at?:{c:number, r:number}, size?:string}>} panels
 * @param {number} boardColsN
 * @param {(panel:any)=>string} [sizeOf] the size name of a panel (default: panel.size, else the app default)
 * @returns {Placed[]} in the order of `panels`
 */
export const layoutPanels = (panels, boardColsN, sizeOf = (p) => p.size) => {
  const dims = (p) => {
    const b = sizeBox(sizeOf(p));
    return { cols: Math.min(b.cols, boardColsN), rows: b.rows };
  };
  const placed = [];
  const out = new Map();
  // 1. Tiles the owner placed, where they fit and nothing placed before them sits there.
  for (const p of panels) {
    const d = dims(p);
    const box = { c: p.at?.c, r: p.at?.r, ...d };
    if (p.at && isFree(placed, box, boardColsN)) {
      const pl = { id: p.id, ...box, auto: false };
      placed.push(pl);
      out.set(p.id, pl);
    }
  }
  // 2. The rest: first free spot. Ones that HAD a place keep their relative order (row, then column), so a
  //    desktop arrangement reads top-to-bottom on a narrow screen; never-placed ones follow in panel order.
  const rest = panels.filter((p) => !out.has(p.id));
  const key = (p) => (p.at && Number.isFinite(p.at.r) && Number.isFinite(p.at.c) ? [0, p.at.r, p.at.c] : [1, 0, 0]);
  const ordered = rest
    .map((p, i) => ({ p, i, k: key(p) }))
    .sort((a, b) => a.k[0] - b.k[0] || a.k[1] - b.k[1] || a.k[2] - b.k[2] || a.i - b.i);
  for (const { p } of ordered) {
    const d = dims(p);
    let spot = null;
    for (let r = 0; !spot; r++)
      for (let c = 0; c + d.cols <= boardColsN; c++)
        if (isFree(placed, { c, r, ...d }, boardColsN)) {
          spot = { c, r };
          break;
        }
    const pl = { id: p.id, ...spot, ...d, auto: true };
    placed.push(pl);
    out.set(p.id, pl);
  }
  return panels.map((p) => out.get(p.id));
};

/** @typedef {"above"|"below"|"left_of"|"right_of"|"first"|"last"} Want */

/**
 * The free cell closest to (c0, r0) for a box — the cell itself when it is free. `side` keeps the search on
 * one side of the wanted row when the wish had a direction: "down" never goes above r0 ("below X" must not
 * end up at the top of the board because that happened to be the closest hole), "up" never goes under it.
 * @param {Placed[]} placed
 * @param {{cols:number, rows:number}} box
 * @param {number} c0
 * @param {number} r0
 * @param {number} boardColsN
 * @param {string} [ignoreId]
 * @param {"down"|"up"} [side]
 * @returns {{c:number, r:number}}
 */
export const nearestFree = (placed, box, c0, r0, boardColsN, ignoreId, side) => {
  let best = null;
  const maxR = Math.max(0, ...placed.map((p) => p.r + p.rows)) + box.rows + 1;
  for (let r = 0; r <= Math.max(maxR, r0 + 1); r++)
    for (let c = 0; c + box.cols <= boardColsN; c++) {
      if (!isFree(placed, { c, r, cols: box.cols, rows: box.rows }, boardColsN, ignoreId)) continue;
      if ((side === "down" && r < r0) || (side === "up" && r > r0)) continue;
      const d = Math.abs(r - r0) * 2 + Math.abs(c - c0); // a row away counts double: stay on the wanted row first
      if (!best || d < best.d) best = { c, r, d };
    }
  return best ? { c: best.c, r: best.r } : { c: 0, r: maxR };
};

/**
 * Where a tile should go for a move expressed against another tile ("below the clock") or the board
 * ("first"/"last"). Returns the cell wanted when it is free, else the free cell nearest to it.
 * @param {Placed[]} placed the current layout
 * @param {string} movedId
 * @param {Want} want
 * @param {string|null} targetId the other tile (not needed for first/last)
 * @param {number} boardColsN
 * @returns {{c:number, r:number}|null} null when the move makes no sense (unknown ids)
 */
export const resolveWant = (placed, movedId, want, targetId, boardColsN) => {
  const m = placed.find((p) => p.id === movedId);
  if (!m) return null;
  const box = { cols: m.cols, rows: m.rows };
  const others = placed.filter((p) => p.id !== movedId);
  if (want === "first") return nearestFree(others, box, 0, 0, boardColsN);
  if (want === "last") return nearestFree(others, box, 0, Math.max(0, ...others.map((p) => p.r + p.rows)), boardColsN, undefined, "down");
  const t = others.find((p) => p.id === targetId);
  if (!t) return null;
  const wish =
    want === "below"
      ? [t.c, t.r + t.rows]
      : want === "above"
        ? [t.c, t.r - m.rows]
        : want === "right_of"
          ? [t.c + t.cols, t.r]
          : [t.c - m.cols, t.r];
  // No room above the top row → the nearest free spot from the top, whichever side.
  const side = want === "below" ? "down" : want === "above" && wish[1] >= 0 ? "up" : undefined;
  return nearestFree(others, box, Math.max(0, Math.min(wish[0], boardColsN - box.cols)), Math.max(0, wish[1]), boardColsN, undefined, side);
};
