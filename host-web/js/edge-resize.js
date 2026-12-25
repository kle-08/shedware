// Resizing a thing by its edges and corners (issues #62 and #63): one way for app windows, home tiles and the
// chat panel. What the thing does with a drag is its own (`onMove`); this module owns the handles and the
// gesture.
//
//   a mouse   the handles are thin strips along the edges and squares at the corners. Under the pointer they
//             light up and the cursor says which way they go; a press drags at once.
//   a finger  a press held in place on a handle (0.35 s) enters "resize mode": the thing's border lights up
//             and its handles grow to a size a finger can hold. The same touch then drags; so does a later
//             one. A tap anywhere else leaves the mode. A touch that moves before the hold is up is not a
//             resize, so a swipe that starts on an edge never resizes anything.
//
// For a skin: handles are `.edge-h[data-edge]` (n, e, s, w, ne, nw, se, sw) inside the thing; the thing has
// the class `resize-mode` while the mode is on and `resizing` while a drag runs; the handle being dragged has
// `active`.
import { el } from "./dom.js";

const HOLD_MS = 350;
const MOVE_PX = 8;
const CURSOR = {
  n: "ns-resize",
  s: "ns-resize",
  e: "ew-resize",
  w: "ew-resize",
  ne: "nesw-resize",
  sw: "nesw-resize",
  nw: "nwse-resize",
  se: "nwse-resize",
};

/** @type {(() => void) | null} leaves the resize mode that is on, if one is */
let leaveMode = null;

/**
 * @typedef {"n"|"e"|"s"|"w"|"ne"|"nw"|"se"|"sw"} Edge
 * @typedef {Object} EdgeResizeOptions
 * @property {Edge[]} edges the edges and corners that can be dragged
 * @property {() => boolean} [enabled] asked at every press (a maximised window, a phone: no)
 * @property {(edge: Edge) => boolean | void} [onStart] a drag begins; `false` refuses it
 * @property {(edge: Edge, dx: number, dy: number) => void} onMove the pointer is dx, dy from where the drag began
 * @property {(edge: Edge) => void} [onEnd] the drag ended
 */

/**
 * Give `host` handles on its edges. `host` must be positioned (the handles are placed against it).
 * @param {HTMLElement} host
 * @param {EdgeResizeOptions} opts
 * @returns {{handles: HTMLElement[], leave: () => void, remove: () => void}}
 */
export const edgeResize = (host, { edges, enabled = () => true, onStart, onMove, onEnd }) => {
  const leave = () => {
    host.classList.remove("resize-mode");
    document.removeEventListener("pointerdown", outside, true);
    if (leaveMode === leave) leaveMode = null;
  };
  const outside = (e) => {
    if (!(e.target instanceof Element) || !handles.includes(/** @type {any} */ (e.target.closest(".edge-h")))) leave();
  };
  const enter = () => {
    if (leaveMode && leaveMode !== leave) leaveMode(); // one thing at a time
    leaveMode = leave;
    host.classList.add("resize-mode");
    document.addEventListener("pointerdown", outside, true);
  };

  const drag = (handle, edge, x0, y0, pointerId) => {
    if (onStart?.(edge) === false) return;
    // Over everything, so an app's frame under the pointer does not swallow the movement.
    const shield = el("div", "drag-shield");
    shield.style.cursor = CURSOR[edge];
    document.body.append(shield);
    handle.classList.add("active");
    host.classList.add("resizing");
    const move = (ev) => {
      if (ev.pointerId !== pointerId) return;
      ev.preventDefault();
      onMove(edge, ev.clientX - x0, ev.clientY - y0);
    };
    const up = (ev) => {
      if (ev.pointerId !== pointerId) return;
      document.removeEventListener("pointermove", move, true);
      document.removeEventListener("pointerup", up, true);
      document.removeEventListener("pointercancel", up, true);
      shield.remove();
      handle.classList.remove("active");
      host.classList.remove("resizing");
      onEnd?.(edge);
    };
    document.addEventListener("pointermove", move, true);
    document.addEventListener("pointerup", up, true);
    document.addEventListener("pointercancel", up, true);
  };

  const press = (handle, edge, e) => {
    if (e.button > 0 || !enabled()) return;
    e.stopPropagation(); // the thing's own drag (a window's head, a tile) must not start too
    const byMouse = e.pointerType === "mouse";
    if (byMouse || host.classList.contains("resize-mode")) {
      e.preventDefault();
      return drag(handle, edge, e.clientX, e.clientY, e.pointerId);
    }
    // A finger: only a press held in place means "resize".
    let x = e.clientX,
      y = e.clientY;
    const cancel = () => {
      clearTimeout(timer);
      handle.removeEventListener("pointermove", track);
      handle.removeEventListener("pointerup", cancel);
      handle.removeEventListener("pointercancel", cancel);
    };
    const track = (ev) => {
      if (Math.hypot(ev.clientX - e.clientX, ev.clientY - e.clientY) > MOVE_PX) return cancel();
      x = ev.clientX;
      y = ev.clientY;
    };
    const timer = window.setTimeout(() => {
      cancel();
      enter();
      try {
        navigator.vibrate?.(12);
      } catch {
        /* no vibration on this device, or not allowed: nothing depends on it */
      }
      drag(handle, edge, x, y, e.pointerId);
    }, HOLD_MS);
    handle.addEventListener("pointermove", track);
    handle.addEventListener("pointerup", cancel);
    handle.addEventListener("pointercancel", cancel);
  };

  const handles = edges.map((edge) => {
    const h = el("div", "edge-h");
    h.dataset.edge = edge;
    h.addEventListener("pointerdown", (e) => press(h, edge, e));
    h.addEventListener("contextmenu", (e) => e.preventDefault()); // a long press on a phone must not open a menu
    host.append(h);
    return h;
  });

  return {
    handles,
    leave,
    remove: () => {
      leave();
      for (const h of handles) h.remove();
    },
  };
};

/**
 * A box resized by one of its edges: what a drag of (dx, dy) on `edge` makes of the box it started as. The
 * opposite edge stays where it is; the box keeps a least size and stays inside `bounds`.
 * @param {{left: number, top: number, width: number, height: number}} start
 * @param {Edge} edge
 * @param {number} dx
 * @param {number} dy
 * @param {{width: number, height: number, minWidth: number, minHeight: number}} bounds
 * @returns {{left: number, top: number, width: number, height: number}}
 */
export const resizedBox = (start, edge, dx, dy, bounds) => {
  const box = { ...start };
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
  if (edge.includes("e")) box.width = clamp(start.width + dx, bounds.minWidth, Math.max(bounds.minWidth, bounds.width - start.left));
  if (edge.includes("s")) box.height = clamp(start.height + dy, bounds.minHeight, Math.max(bounds.minHeight, bounds.height - start.top));
  if (edge.includes("w")) {
    const right = start.left + start.width;
    box.left = clamp(start.left + dx, 0, right - bounds.minWidth);
    box.width = right - box.left;
  }
  if (edge.includes("n")) {
    const bottom = start.top + start.height;
    box.top = clamp(start.top + dy, 0, bottom - bounds.minHeight);
    box.height = bottom - box.top;
  }
  return box;
};
