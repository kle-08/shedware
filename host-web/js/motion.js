// Movement in the OS and in its apps: the owner's choice (Settings → General), which by default follows what
// the system says. Three values in the shell's settings (`motion`):
//   "system"  — follow the browser's "reduce motion" (which follows the desktop or the phone)
//   "on"      — always move, whatever the system says (a desktop with its own effects switched off)
//   "reduced" — never, whatever the system says
// The shell's own movements are written under html[data-motion="on"]; apps are told through the theme they are
// handed (sdk.js), so an app that hides its animations behind `prefers-reduced-motion` follows the same choice.
import { S } from "./state.js";

const systemReduces = window.matchMedia("(prefers-reduced-motion: reduce)");

/** @returns {"system"|"on"|"reduced"} what the owner chose */
export const motionChoice = () => (S.shell && (S.shell.motion === "on" || S.shell.motion === "reduced") ? S.shell.motion : "system");

/** @returns {boolean} whether things move now */
export const motionOn = () => {
  const c = motionChoice();
  return c === "on" || (c === "system" && !systemReduces.matches);
};

/** Mark the page with what holds now; the shell's stylesheets key their movements off it. */
export const applyMotion = () => {
  document.documentElement.dataset.motion = motionOn() ? "on" : "off";
};

systemReduces.addEventListener("change", applyMotion);

const EASE = "cubic-bezier(.2,.8,.2,1)";

/**
 * Play a short movement on an element, when things move at all. Returns the animation, or null when nothing
 * was played (movement is off, or the browser has no Web Animations): the caller's state must never wait on it.
 * @param {Element} elx
 * @param {Keyframe[]} frames
 * @param {number} [ms]
 * @returns {Animation|null}
 */
export const move = (elx, frames, ms = 200) => {
  if (!motionOn() || !elx || typeof elx.animate !== "function") return null;
  try {
    return elx.animate(frames, { duration: ms, easing: EASE });
  } catch {
    return null;
  }
};

/**
 * The transform that makes an element, drawn at `at`, look as if it were at `from` (both client rects).
 * Origin top left. Used to move a window between where it was and where it is.
 * @param {DOMRect} from
 * @param {DOMRect} at
 * @returns {string}
 */
export const towards = (from, at) =>
  `translate(${from.left - at.left}px, ${from.top - at.top}px) scale(${from.width / Math.max(1, at.width)}, ${from.height / Math.max(1, at.height)})`;

/**
 * Say "this was pressed" on an element for a moment (the look answers: css/widgets.css). For a press the shell
 * does not see as its own :active — a tile whose surface is an app's frame tells the shell of the press.
 * @param {Element|null} elx
 * @param {number} [ms]
 */
export const pressed = (elx, ms = 180) => {
  if (!elx) return;
  elx.classList.add("pressed");
  const held = /** @type {any} */ (elx); // the timer is kept on the element itself
  clearTimeout(held._pressT);
  held._pressT = setTimeout(() => elx.classList.remove("pressed"), ms);
};

// A phone's browser shows :active on a tap only when the page listens to touches at all.
document.addEventListener("touchstart", () => {}, { passive: true });
