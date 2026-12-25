// The on-screen keyboard of a phone or a tablet (issue #102). A browser there does not make the page smaller
// when the keyboard opens: it keeps the page at its full height and scrolls it up until the focused field is
// in view, and iOS Safari does not always scroll it back when the keyboard closes. The OS was a fixed
// `100vh`, so after a message was typed its top bar (and the bar of a full-screen app, with its close button)
// stayed off the top of the screen until the phone was turned.
//
// Two things are done here:
//   - the OS is made as tall as what can be seen (`--app-h` on the root, read by css/base.css and
//     css/phone.css), so with the keyboard open nothing is under it and the browser has no reason to scroll;
//   - a page that was scrolled anyway is put back at the top: at once when the OS fits what can be seen, and
//     otherwise as soon as no field is being typed in.

/** The least the visible height falls short of the window for a keyboard to be the reason. */
const KEYBOARD_MIN_PX = 80;

/**
 * The height the OS takes, from what the browser says can be seen.
 * @param {{height: number, scale?: number}} seen the visual viewport
 * @param {number} windowHeight the window's own height
 * @returns {number|null} pixels, or null: leave the OS at the height of the window (nothing is hidden, or the
 *   page is zoomed with two fingers, where "what can be seen" is a part of the page and not a smaller screen)
 */
export const appHeight = (seen, windowHeight) => {
  if (!seen || !Number.isFinite(seen.height) || seen.height <= 0) return null;
  if (Math.abs((seen.scale || 1) - 1) > 0.01) return null;
  return windowHeight - seen.height >= KEYBOARD_MIN_PX ? Math.round(seen.height) : null;
};

const typing = () => {
  const a = document.activeElement;
  return (
    !!a && (a.tagName === "INPUT" || a.tagName === "TEXTAREA" || a.tagName === "IFRAME" || /** @type {HTMLElement} */ (a).isContentEditable)
  );
};

/**
 * Size the OS to what can be seen and put a scrolled page back at the top.
 * @param {{height: number, scale?: number, offsetTop?: number}|null} seen the visual viewport, or null where the browser has none
 * @returns {number|null} the height set, or null
 */
export const fitToKeyboard = (seen) => {
  const root = document.documentElement;
  const h = appHeight(seen, window.innerHeight);
  if (h) root.style.setProperty("--app-h", h + "px");
  else root.style.removeProperty("--app-h");
  // Scrolled by the browser to show a field. Once the OS fits what can be seen the field is in view at the
  // top position too; where it does not (no visual viewport), the page is left alone while a field is in use.
  const scrolled = window.scrollY > 0 || root.scrollTop > 0 || document.body.scrollTop > 0;
  if (scrolled && (h || !typing())) {
    window.scrollTo(0, 0);
    root.scrollTop = 0;
    document.body.scrollTop = 0;
  }
  return h;
};

/** Follow the keyboard from now on. Only on a touch device: a desktop window has no keyboard over it. */
export const setupKeyboard = () => {
  if (!window.matchMedia("(pointer: coarse)").matches) return;
  const vv = window.visualViewport || null;
  let queued = 0;
  const fit = () => {
    cancelAnimationFrame(queued);
    queued = requestAnimationFrame(() => fitToKeyboard(vv));
  };
  if (vv) {
    vv.addEventListener("resize", fit);
    vv.addEventListener("scroll", fit);
  }
  window.addEventListener("scroll", fit, { passive: true });
  window.addEventListener("orientationchange", fit);
  // The keyboard closes a moment after the field loses focus, and Safari settles its scroll after that.
  document.addEventListener("focusout", () => {
    fit();
    setTimeout(fit, 120);
    setTimeout(fit, 400);
  });
  document.addEventListener("focusin", () => setTimeout(fit, 300));
  fit();
};
