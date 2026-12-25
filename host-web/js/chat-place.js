// Where the chat panel is and how large (issue #62, "reshape from anywhere"): the rules, with no DOM, so they
// can be tested outside a browser. The panel is docked on the right, on the left or along the bottom, or it
// floats; and it has a size for each. Both are settings of the OS (the shell entity: `dock`, `chat`), so they
// follow the owner to another device, and three hands can write them: the owner by dragging (js/chat.js), the
// assistant by its tool (orchestrator/master/tools/appearance.ts), a skin by its look.

/** The places the panel can be shown in. "hidden" is not one: it is the panel put away, and `dockShown` keeps the place it returns to. */
export const DOCKS = ["right", "left", "bottom", "float"];
/** The least the panel may measure, and what it measures when nothing was chosen. */
export const CHAT_MIN = { width: 220, height: 140, floatWidth: 260, floatHeight: 260 };
export const CHAT_DEFAULT = { floatWidth: 360, floatHeight: 520 };
/** A docked panel never takes more than this share of the window. */
export const CHAT_MAX_SHARE = 0.7;
/** Dropped this close to an edge of the work area, a floating panel docks there. */
export const DOCK_SNAP_PX = 28;

const num = (v) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Math.round(Number(v)) : 0);
const unit = (v, fallback) => (Number.isFinite(Number(v)) ? Math.max(0, Math.min(1, Number(v))) : fallback);

/**
 * The place the panel is shown in: the setting when it names one, else the right.
 * @param {unknown} dock the shell's `dock` setting
 * @returns {"right"|"left"|"bottom"|"float"}
 */
export const dockOf = (dock) => (DOCKS.includes(/** @type {any} */ (dock)) ? /** @type {any} */ (dock) : "right");

/**
 * The stored sizes, tidied: whatever the setting holds (nothing, an older shape, a model's guess) comes out
 * as numbers that can be used.
 * @param {unknown} chat the shell's `chat` setting
 * @returns {{width: number, height: number, float: {x: number, y: number, w: number, h: number}}} 0 = not chosen
 */
export const chatBox = (chat) => {
  const c = chat && typeof chat === "object" ? /** @type {any} */ (chat) : {};
  const f = c.float && typeof c.float === "object" ? c.float : {};
  return { width: num(c.width), height: num(c.height), float: { x: unit(f.x, 1), y: unit(f.y, 1), w: num(f.w), h: num(f.h) } };
};

/**
 * The stored sizes with a change laid over them: a side the change does not name keeps what is stored. Used
 * where the change is made (the shell) and where it is kept (the orchestrator, shell/layout.ts), so a device
 * sends only the side it changed and cannot write back an older copy of the others.
 * @param {unknown} stored the `chat` setting as it is
 * @param {unknown} change the sides that change
 * @returns {Record<string, any>}
 */
export const mergeChat = (stored, change) => {
  const obj = (v) => (v && typeof v === "object" && !Array.isArray(v) ? /** @type {Record<string, any>} */ (v) : {});
  const s = obj(stored),
    c = obj(change);
  return { ...s, ...c, float: { ...obj(s.float), ...obj(c.float) } };
};

/**
 * The floating panel's box inside the work area. `x` and `y` are where it sits as a share of the room it has
 * (0 = against the left / top, 1 = against the right / bottom), so a place chosen on a wide screen is a place
 * on a narrow one too.
 * @param {{x: number, y: number, w: number, h: number}} float from chatBox
 * @param {{width: number, height: number}} area the work area
 * @param {number} [minHeight] the least height the panel's own content needs
 * @returns {{left: number, top: number, width: number, height: number}}
 */
export const floatRect = (float, area, minHeight = CHAT_MIN.floatHeight) => {
  const pad = 8;
  const width = Math.max(
    Math.min(CHAT_MIN.floatWidth, area.width - 2 * pad),
    Math.min(area.width - 2 * pad, float.w || CHAT_DEFAULT.floatWidth),
  );
  const least = Math.min(Math.max(CHAT_MIN.floatHeight, minHeight), area.height - 2 * pad);
  const height = Math.max(least, Math.min(area.height - 2 * pad, float.h || CHAT_DEFAULT.floatHeight));
  return {
    left: Math.round(pad + float.x * Math.max(0, area.width - width - 2 * pad)),
    top: Math.round(pad + float.y * Math.max(0, area.height - height - 2 * pad)),
    width: Math.round(width),
    height: Math.round(height),
  };
};

/**
 * What a floating box at this place is stored as: its size, and its place as shares of the room it has.
 * @param {{left: number, top: number, width: number, height: number}} rect
 * @param {{width: number, height: number}} area
 * @returns {{x: number, y: number, w: number, h: number}}
 */
export const floatOf = (rect, area) => {
  const pad = 8;
  const roomX = Math.max(1, area.width - rect.width - 2 * pad);
  const roomY = Math.max(1, area.height - rect.height - 2 * pad);
  const share = (v) => Math.round(Math.max(0, Math.min(1, v)) * 1000) / 1000;
  return { x: share((rect.left - pad) / roomX), y: share((rect.top - pad) / roomY), w: Math.round(rect.width), h: Math.round(rect.height) };
};

/**
 * Where a panel let go of at this pointer position goes: an edge it is close to, else it floats.
 * @param {number} x the pointer, from the left of the work area
 * @param {number} y from its top
 * @param {{width: number, height: number}} area
 * @returns {"left"|"right"|"bottom"|"float"}
 */
export const dockAt = (x, y, area) => {
  if (x <= DOCK_SNAP_PX) return "left";
  if (x >= area.width - DOCK_SNAP_PX) return "right";
  if (y >= area.height - DOCK_SNAP_PX) return "bottom";
  return "float";
};

/**
 * A docked panel's size, kept inside what the window allows.
 * @param {number} wanted
 * @param {number} least
 * @param {number} windowSide the window's width (for a column) or height (for a strip)
 * @returns {number}
 */
export const dockedSize = (wanted, least, windowSide) => {
  const most = Math.max(least, Math.round(windowSide * CHAT_MAX_SHARE));
  return Math.max(least, Math.min(most, Number.isFinite(wanted) ? Math.round(wanted) : most));
};
