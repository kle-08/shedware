// Runs INSIDE the sandboxed app iframe (blob-imported). It provides the
// pai:os host imports to the WASM app and bridges them to the shell via
// postMessage. Storage is held in memory here (the opaque-origin iframe cannot
// persist) and mirrored to the shell, which owns IndexedDB. Only granted
// capabilities are provided; importing an ungranted interface fails to
// instantiate — the same guarantee host-test enforces natively.

// The protocol's name until 2026-12-13. An app built before then imports its interfaces under it.
const LEGACY_NS = "khoa:os";
const TREE_MAX = 262144;
const VALUE_MAX = 65536;
const TOTAL_MAX = 5242880;
let widgetBox = null; // {name,w,h} — the fixed tile this widget was given (widget-sizes.mjs)
let widgetMode = false; // when mounted as a compact widget tile, clip overflow (no scrollbars)
// Probe mode: during a headless review/repair run the shell asks the app to also post the
// rendered text (the view lives in this opaque-origin iframe, so the shell can't read it
// otherwise). Off in normal use — zero overhead/behaviour change; see docs/design/self-check.md.
let captureMode = false;
let hostPost = null;

// ---------- view tier (freestyle UI) renderer + sanitizer ----------
// Trust-critical: the app (WASM) emits a view document as a node tree; we
// CONSTRUCT DOM from an allowlist (never innerHTML, never set on* handlers), so
// the app stays declarative — it cannot run JS. The iframe sandbox + CSP
// (default-src 'none') is the hard network/escape boundary; this keeps the app
// from escalating to script. See docs/view-layer.md section 3.

const SVG_NS = "http://www.w3.org/2000/svg";
const VIEW_TAGS = new Set([
  "div",
  "section",
  "header",
  "footer",
  "main",
  "nav",
  "aside",
  "article",
  "figure",
  "figcaption",
  "ul",
  "ol",
  "li",
  "p",
  "span",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "small",
  "strong",
  "b",
  "em",
  "i",
  "u",
  "s",
  "code",
  "pre",
  "blockquote",
  "hr",
  "br",
  "label",
  "table",
  "thead",
  "tbody",
  "tfoot",
  "tr",
  "th",
  "td",
  "caption",
  "button",
  "input",
  "textarea",
  "select",
  "option",
  "img",
  "video",
  "audio",
  "svg",
  "g",
  "path",
  "circle",
  "ellipse",
  "rect",
  "line",
  "polyline",
  "polygon",
  "text",
]);
const SVG_TAGS = new Set(["svg", "g", "path", "circle", "ellipse", "rect", "line", "polyline", "polygon", "text"]);
const GLOBAL_ATTRS = new Set(["class", "id", "title", "role", "hidden", "dir", "lang", "tabindex"]);
const INPUT_ATTRS = new Set([
  "type",
  "name",
  "value",
  "placeholder",
  "checked",
  "disabled",
  "readonly",
  "min",
  "max",
  "step",
  "maxlength",
  "inputmode",
  "autocomplete",
  "rows",
  "cols",
]);
const OPTION_ATTRS = new Set(["value", "selected"]);
const IMG_ATTRS = new Set(["alt", "width", "height"]);
const VIDEO_ATTRS = new Set(["controls", "autoplay", "loop", "muted", "playsinline", "poster", "preload", "width", "height"]);
const AUDIO_ATTRS = new Set(["controls", "autoplay", "loop", "muted", "preload"]);
const SVG_ATTRS = new Set([
  "viewbox",
  "d",
  "cx",
  "cy",
  "r",
  "rx",
  "ry",
  "x",
  "y",
  "x1",
  "y1",
  "x2",
  "y2",
  "width",
  "height",
  "points",
  "fill",
  "stroke",
  "stroke-width",
  "stroke-linecap",
  "stroke-linejoin",
  "transform",
  "opacity",
  "text-anchor",
  "font-size",
]);
const INPUT_TYPES = new Set(["text", "number", "password", "email", "search", "tel", "url", "checkbox", "radio"]);
const VIEW_EVENTS = new Set(["click", "change", "submit", "input"]);
const NODE_MAX = 5000;
const DEPTH_MAX = 64;
const COPY_MAX = 100000; // chars one tap may put on the clipboard
const OPEN_ITEM_MAX = 2000; // chars of the item a tile may ask its app to open at (room for a small JSON record)
const IMG_MAX = 400; // per-render cap (abuse guard, paired with NODE_MAX); lazy-loading means only on-screen imgs actually fetch

const attrAllowed = (tag, name) => {
  if (name.startsWith("on")) return false;
  if (GLOBAL_ATTRS.has(name)) return true;
  if (name.startsWith("aria-") || name.startsWith("data-")) return true;
  if (tag === "input" || tag === "textarea" || tag === "select") return INPUT_ATTRS.has(name);
  if (tag === "option") return OPTION_ATTRS.has(name);
  if (tag === "img") return IMG_ATTRS.has(name);
  if (tag === "video") return VIDEO_ATTRS.has(name);
  if (tag === "audio") return AUDIO_ATTRS.has(name);
  if (SVG_TAGS.has(tag)) return SVG_ATTRS.has(name);
  return false;
};

// CSS scrub. The iframe CSP (default-src 'none') is the real network block; this
// is defense-in-depth: drop comments, fetching at-rules, non-data url(), and the
// dead-but-infamous IE/old-FF script vectors.
const scrubCss = (raw) => {
  let s = String(raw).replace(/\/\*[\s\S]*?\*\//g, "");
  s = s.replace(/@(import|charset|namespace|document)\b[^;{]*;?/gi, "");
  s = s.replace(/url\(\s*(['"]?)([^)]*)\1\s*\)/gi, (m, _q, inner) => (/^\s*data:/i.test(inner) ? m : "none"));
  s = s
    .replace(/expression\s*\(/gi, "none(")
    .replace(/-moz-binding/gi, "none")
    .replace(/behavior\s*:/gi, "none:");
  return s;
};

/** Between a media key and the number of its repeat in one render (see buildViewNode). */
const MEDIA_NTH = "\u0000#";

/** Build a DOM node from an allowlisted view node. Returns null to drop it. */
const buildViewNode = (node, fire, inSvg, counters) => {
  if (!node || typeof node !== "object") return null;
  const tag = typeof node.t === "string" ? node.t.toLowerCase() : "";
  if (!VIEW_TAGS.has(tag)) return null;
  if (++counters.nodes > NODE_MAX || counters.depth > DEPTH_MAX) throw new Error("view too complex");
  const isSvg = inSvg || tag === "svg";
  // Media-element REUSE: keep the SAME <img>/<video> element across renders, keyed by media-key. Every
  // render rebuilds the DOM, so a fresh element would refetch its src — and playing a video evicts the
  // thumbnails from the browser cache, so the rebuilt grid reloads every tile. Reparenting a live element
  // (vs. recreating it) keeps the decoded image / buffered video → zero refetch on navigate-back.
  // A player-slot node (`a.player` on a <video>/<audio>) is the cap-managed element: the `player` cap
  // drives its src/play itself, so we DON'T auto-src it from a media-key. We still want it to PERSIST
  // across re-renders (so switching tracks keeps one buffering element + its event listeners) — reuse it
  // like a media element, keyed by "player:<slot>" in the same reuse map.
  const playerSlot = (tag === "video" || tag === "audio") && node.a && typeof node.a.player === "string" ? node.a.player : null;
  // One of the app's own pictures (docs/graphics.md): {"t":"img","a":{"picture":"<name>"}}. Kept across
  // redraws like a media element, so a sprite sheet is not fetched or decoded again at every redraw.
  const picture = tag === "img" && node.a && typeof node.a.picture === "string" ? "picture:" + node.a.picture : null;
  const mk = playerSlot
    ? "player:" + playerSlot
    : picture
      ? picture
      : (tag === "img" || tag === "video") && node.a
        ? node.a["media-key"] || node.a.mediaKey || null
        : null;
  let e,
    reusedMedia = false;
  // The same picture may be on screen several times (three enemies of one kind, a hero in the team and in the
  // fight). One kept element per key was MOVED to the last place that named it, leaving the others empty; so
  // the second, third… use of a key in one render keeps an element of its own.
  let slot = mk;
  if (mk && counters.mediaSeen) {
    const nth = counters.mediaSeen.get(mk) || 0;
    counters.mediaSeen.set(mk, nth + 1);
    if (nth) slot = mk + MEDIA_NTH + nth;
  }
  if (slot && counters.mediaEls && counters.mediaEls.has(slot)) {
    e = counters.mediaEls.get(slot);
    reusedMedia = true;
    for (const a of [...e.attributes]) if (a.name !== "src") e.removeAttribute(a.name); // reset, but keep src → no refetch
    if (e._viewClear) {
      e._viewClear();
      e._viewClear = null;
    } // drop last render's listeners
  } else {
    e = isSvg ? document.createElementNS(SVG_NS, node.t) : document.createElement(tag);
    if (slot && counters.mediaEls) counters.mediaEls.set(slot, e);
  }
  if (typeof node.k === "string") e._vk = node.k; // the node's key: how a movement is found again after a redraw (keepMovements)
  if (typeof node.c === "string") e.setAttribute("class", node.c);
  if (typeof node.s === "string") e.style.cssText = scrubCss(node.s);
  else if (reusedMedia) e.style.cssText = "";
  if (playerSlot) {
    // Cap-managed element: register it so the `player` import + event forwarding can find the CURRENT
    // element for this slot. Do NOT set src here (the app drives it via player::play) and don't pause it
    // on reuse (the app owns play/pause). Listeners are (re)attached by the registrar, cleaned via _viewClear.
    if (counters.onPlayerSlot) counters.onPlayerSlot(e, playerSlot, reusedMedia);
  } else if (tag === "img" || tag === "video") {
    // A media-key (app's private namespace) or a bucket-key (owner-registered external bucket) is resolved
    // by the shell to an OS-minted URL (the app never gets a raw URL/bytes, only references a key); bucket-key
    // keys are namespaced "bucket:" in the media map so the two resolvers don't collide. Images may still
    // use a data: URI directly. (`mk` is computed above for media-element reuse; `bk` is bucket-only.)
    const bk = node.a && (node.a["bucket-key"] || node.a.bucketKey);
    if (picture) {
      // The shell minted the address; a name the app does not have gets no src (an empty box, not a broken link).
      const url = counters.media && counters.media[picture];
      if (url && e.getAttribute("src") !== url) e.setAttribute("src", url);
      e.setAttribute("draggable", "false");
    } else if (typeof bk === "string" && counters.media && counters.media["bucket:" + bk]) {
      if (e.getAttribute("src") !== counters.media["bucket:" + bk]) e.setAttribute("src", counters.media["bucket:" + bk]);
    } else if (mk && counters.media && counters.media[mk]) {
      if (e.getAttribute("src") !== counters.media[mk]) e.setAttribute("src", counters.media[mk]); // same URL → leave loaded
    } else if (tag === "img") {
      // Honor an explicit src: a data: URI, OR an http(s) URL. The latter is how an app shows an OS-minted
      // media URL it was HANDED (e.g. an image dropped in from another app via cross-app drag — the shell
      // mints a bearer URL on the OS media origin). This is safe: the iframe's CSP img-src is locked to
      // `data: <MEDIA_ORIGIN>`, so the browser blocks any other origin regardless of what the app sets here.
      const src = node.a && node.a.src;
      const s = typeof src === "string" ? src.trim() : "";
      if ((/^data:/i.test(s) || /^https?:\/\//i.test(s)) && ++counters.imgs <= IMG_MAX) {
        // Defer off-screen fetches: a long/infinite list (e.g. a poster grid that grows on "load more")
        // only fetches images as they scroll into view, so a high node count ≠ a storm of simultaneous
        // network requests. This is what lets IMG_MAX be generous instead of a hard poster ceiling.
        e.setAttribute("loading", "lazy");
        e.setAttribute("decoding", "async");
        e.setAttribute("src", s);
      }
    }
    // A reused <video> keeps playing when moved back to a thumbnail (no controls) — pause it so it
    // doesn't keep running (and sounding) off-screen; a controls/autoplay context is left untouched.
    if (reusedMedia && tag === "video" && !(node.a && (node.a.controls || node.a.autoplay))) {
      try {
        e.pause();
      } catch {
        /* best effort: the browser may refuse this, and nothing depends on it */
      }
    }
  }
  if (node.a && typeof node.a === "object") {
    for (const [k0, v] of Object.entries(node.a)) {
      if (typeof v !== "string") continue;
      const k = k0.toLowerCase();
      if (k === "src") continue; // handled above (img only; data: or http on the CSP-gated OS media origin)
      if (!attrAllowed(tag, k)) continue;
      if (k === "type" && tag === "input" && !INPUT_TYPES.has(v)) continue;
      e.setAttribute(k0, v);
    }
  }
  const bound = [];
  // In-app copy (docs/view-layer.md section 4): the app cannot touch the clipboard, so a "copy" control is
  // DECLARED — `copy` carries the text, `copy-from` names an input whose CURRENT value is the text — and the
  // OS does the copying on the owner's tap. Bound BEFORE the node's own action: that action may re-render
  // synchronously, and `copy-from` must read the input as it was when the owner tapped.
  const copyText = node.a && typeof node.a.copy === "string" ? node.a.copy : null;
  const copyFrom = node.a && typeof node.a["copy-from"] === "string" ? node.a["copy-from"] : null;
  if ((copyText != null || copyFrom) && counters.onCopy) {
    const ch = (evt) => {
      evt.stopPropagation && evt.stopPropagation(); // innermost wins, same as actions (a copy button inside a clickable card)
      counters.onCopy(e, copyText, copyFrom);
    };
    e._viewTied = true; // this listener names the element itself: it cannot be handed to another one (keepField)
    e.addEventListener("click", ch);
    // Probe runs only: lets the interactive probe tell a backed copy button from one that does nothing.
    if (captureMode) e.setAttribute("data-pai-copy", "1");
    bound.push(["click", ch]);
  }
  // Open the app from its home tile (docs/view-layer.md section 4): a tile cannot open a window, so the node
  // DECLARES it — `open-app` holds the item to open at ("" = just open the app) — and the shell opens this
  // app's own window on the owner's tap. Bound only in a tile (a window has nothing to open).
  const openItem = node.a && typeof node.a["open-app"] === "string" ? node.a["open-app"] : null;
  if (openItem != null && counters.onOpen) {
    const oh = (evt) => {
      evt.stopPropagation && evt.stopPropagation(); // innermost wins: a headline inside a tile that opens the app
      counters.onOpen(openItem);
    };
    e.addEventListener("click", oh);
    if (captureMode) e.setAttribute("data-pai-open", "1");
    bound.push(["click", oh]);
  }
  if (node.x && typeof node.x === "object") {
    for (const [ev, action] of Object.entries(node.x)) {
      if (!VIEW_EVENTS.has(ev) || typeof action !== "string") continue;
      const h = (evt) => {
        if (ev === "change") onLeavingField();
        if (ev !== "input" && ev !== "change") {
          evt.preventDefault && evt.preventDefault();
          // Only the INNERMOST clickable's action fires. Without this, a click bubbles to EVERY ancestor
          // handler on the DOM path — so tapping a modal button / click-outside scrim that sits inside a
          // clickable card ALSO fired the card's action (e.g. play:<key>), reopening/corrupting the modal.
          // Declarative views expect innermost-wins; this kills the whole class of overlay/menu/modal bugs.
          evt.stopPropagation && evt.stopPropagation();
        }
        fire(action, node.k);
      };
      e.addEventListener(ev, h);
      // Probe runs only: tag clickables so the interactive probe (e2e/explore.mjs) can find + press each one.
      if (captureMode && ev === "click") e.setAttribute("data-pai-act", action);
      bound.push([ev, h]);
    }
  }
  // Cross-app drag source (docs/share): a node with a `drag` attr (a payload JSON string) can be grabbed and
  // dragged to another app window. The gesture is recognized here; the SHELL does the cross-window tracking
  // (an app iframe can't see the pointer once it leaves its own frame). pointer-capture keeps move/up coming
  // to this element even over sibling iframes; we forward iframe-local coords, the shell converts to global.
  if (node.a && typeof node.a.drag === "string" && counters.onDragStart) {
    const payloadStr = node.a.drag;
    e.style.touchAction = "none"; // we own the gesture; don't let the browser scroll/zoom on it
    // CRITICAL: an <img> (and <a>) is natively draggable — the browser's own drag hijacks the pointer the
    // moment you move, so our pointermove stops and drag-start never fires. Disable native drag + kill any
    // dragstart so OUR synthetic, cross-window drag owns the gesture.
    e.setAttribute("draggable", "false");
    e.style.webkitUserDrag = "none";
    const dh = (ev) => counters.onDragStart(ev, e, payloadStr);
    const ds = (ev) => ev.preventDefault();
    e._viewTied = true; // as for a copy control
    e.addEventListener("pointerdown", dh);
    e.addEventListener("dragstart", ds);
    bound.push(["pointerdown", dh], ["dragstart", ds]);
  }
  e._viewBound = bound; // what a redraw that keeps this element takes off it again (keepField)
  // Reusable media elements persist across renders — record their listeners so the next render can
  // remove them before rebinding (non-media elements are recreated each render, so can't accumulate).
  if (bound.length && mk)
    e._viewClear = () => {
      for (const [ev, h] of bound) e.removeEventListener(ev, h);
    };
  if (Array.isArray(node.ch)) {
    counters.depth++;
    for (const c of node.ch) {
      const ce = buildViewNode(c, fire, isSvg, counters);
      if (ce) e.append(ce);
    }
    counters.depth--;
  } else if (typeof node.txt === "string") {
    e.append(document.createTextNode(node.txt));
  }
  return e;
};

// Expose the OS theme to the app as CSS variables so its view can match the OS and
// follow theme changes live (no re-render needed — the var cascade updates instantly).
// Values come from the trusted shell; sanitised to colours as defence-in-depth.
const THEME_DEFAULTS = { bg: "#0c1322", surface: "#141c2b", fg: "#e8eef7", accent: "#4c9aff", line: "#2a3650", muted: "#9fb0c8" };
const safeColor = (c) => (typeof c === "string" && (/^#[0-9a-f]{3,8}$/i.test(c) || /^rgba?\([\d.,%\s/]+\)$/i.test(c)) ? c : null);
// The owner's choice about movement (the shell's motion.js), handed over with the theme: "system" leaves an
// app's CSS as it is; "on" and "reduced" decide for it. An app hides its animations behind
// `prefers-reduced-motion`; that condition is rewritten into one that always or never holds, so the app
// follows the owner's choice and not the browser's. "reduced" also stops what an app does not hide itself.
let motionMode = "system";
let rawViewCss = "";
const ALWAYS = "(min-width:0px)",
  NEVER = "(max-width:0px)";
const motionCss = (css) => {
  if (motionMode === "system") return css;
  const reduced = motionMode === "reduced";
  return (
    css
      .replace(/\(\s*prefers-reduced-motion\s*:\s*(reduce|no-preference)\s*\)/gi, (_m, v) =>
        (v.toLowerCase() === "reduce") === reduced ? ALWAYS : NEVER,
      )
      .replace(/\(\s*prefers-reduced-motion\s*\)/gi, reduced ? ALWAYS : NEVER) +
    (reduced
      ? "*,*::before,*::after{animation-duration:.01ms!important;animation-delay:0s!important;animation-iteration-count:1!important;transition-duration:.01ms!important}"
      : "")
  );
};
const applyTheme = (theme) => {
  const t = theme || {};
  const motion = t.motion === "on" || t.motion === "reduced" ? t.motion : "system";
  if (motion !== motionMode) {
    motionMode = motion;
    const tag = document.getElementById("view-css");
    if (tag && rawViewCss) tag.textContent = motionCss(rawViewCss);
  }
  let elx = document.getElementById("os-theme");
  if (!elx) {
    elx = document.createElement("style");
    elx.id = "os-theme";
    (document.head || document.documentElement).append(elx);
  }
  elx.textContent =
    ":root{" +
    Object.keys(THEME_DEFAULTS)
      .map((k) => `--${k}:${safeColor(t[k]) || THEME_DEFAULTS[k]}`)
      .join(";") +
    "}";
};

/** Collect media-key references in a node tree (for pre-resolving their OS URLs before render). */
const collectMediaKeys = (node, out) => {
  if (!node || typeof node !== "object") return;
  const mk = node.a && (node.a["media-key"] || node.a.mediaKey);
  if (typeof mk === "string") out.push(mk);
  // bucket-key references the owner-registered external bucket; tag with a "bucket:" prefix so the
  // shell routes it to the bucket streaming resolver (not the private media one).
  const bk = node.a && (node.a["bucket-key"] || node.a.bucketKey);
  if (typeof bk === "string") out.push("bucket:" + bk);
  // One of the app's own pictures, by name: the shell asks the OS for its address.
  if (node.t === "img" && node.a && typeof node.a.picture === "string") out.push("picture:" + node.a.picture);
  if (Array.isArray(node.ch)) for (const c of node.ch) collectMediaKeys(c, out);
};

/** Render a parsed view document into the iframe body; preserve input focus. `mediaMap` maps a
 *  media-key → the OS media URL the shell minted (img/video src are set from it). */
// ── Design system ────────────────────────────────────────────────────────────────────────────────
// Auto-applied base in EVERY app iframe (before the app's own CSS, which can override). Gives apps
// premium, consistent BONES — a real type scale, spacing rhythm, elevation, motion, and polished
// components (buttons/cards/inputs/sheets/empty+loading states) — so they don't start from a blank
// div and default to the generic "dark + purple-gradient" look. Builds on the OS theme vars
// (--bg/--surface/--fg/--muted/--line/--accent). Deliberately restrained: solid accent (NOT gradient),
// quiet neutrals, soft elevation. Apps theme via --accent and compose their own layout on top.
const DS_CSS = `
:root{
  --ds-s1:4px; --ds-s2:8px; --ds-s3:12px; --ds-s4:16px; --ds-s5:24px; --ds-s6:32px; --ds-s7:48px;
  --ds-r1:8px; --ds-r2:12px; --ds-r3:18px; --ds-r-pill:999px;
  --ds-fs-xs:.72rem; --ds-fs-sm:.82rem; --ds-fs-md:.95rem; --ds-fs-lg:1.25rem; --ds-fs-xl:1.8rem; --ds-fs-hero:2.6rem;
  --ds-dur:.18s; --ds-ease:cubic-bezier(.22,1,.36,1);
  --ds-surface2:color-mix(in srgb, var(--surface,#1e1e22) 80%, var(--fg,#fff) 8%);
  --ds-elev:0 1px 2px rgba(0,0,0,.18), 0 8px 24px rgba(0,0,0,.22);
  --ds-ring:color-mix(in srgb, var(--accent,#5b8dee) 55%, transparent);
}
*{box-sizing:border-box}
body{ font-family:system-ui,-apple-system,"Segoe UI",Roboto,sans-serif; color:var(--fg,#e8e8e8); background:var(--bg,#121214);
  font-size:var(--ds-fs-md); line-height:1.5; -webkit-font-smoothing:antialiased; }
/* Slim theme-aware scrollbars inside the app frame (an app's own CSS can still override).
   Chrome 121+ uses the STANDARD scrollbar-width/color and IGNORES ::-webkit-scrollbar, so the standard
   props must carry a SOLID (not transparent-mixed) thumb or it vanishes on a dark bg. ::-webkit is kept
   for Safari / older engines. */
*{scrollbar-width:thin;scrollbar-color:color-mix(in srgb, var(--fg,#e8e8e8) 42%, var(--bg,#121214)) transparent}
::-webkit-scrollbar{width:9px;height:9px}
::-webkit-scrollbar-track{background:transparent}
::-webkit-scrollbar-thumb{background:color-mix(in srgb, var(--fg,#e8e8e8) 42%, var(--bg,#121214));border-radius:8px}
::-webkit-scrollbar-thumb:hover{background:color-mix(in srgb, var(--fg,#e8e8e8) 60%, var(--bg,#121214))}
h1,h2,h3{ margin:0; line-height:1.2; letter-spacing:-.01em; font-weight:700; }
h1{font-size:var(--ds-fs-xl)} h2{font-size:var(--ds-fs-lg)} h3{font-size:var(--ds-fs-md)}
p{margin:0}
/* Buttons — solid accent primary, quiet ghost; real press/hover/focus feedback */
button,.ds-btn{ font:inherit; font-weight:600; cursor:pointer; border:1px solid transparent; border-radius:var(--ds-r2);
  padding:10px 16px; background:var(--ds-surface2); color:var(--fg,#e8e8e8); transition:transform var(--ds-dur) var(--ds-ease),filter var(--ds-dur),background var(--ds-dur); }
button:hover,.ds-btn:hover{ filter:brightness(1.08) }
button:active,.ds-btn:active{ transform:scale(.97) }
button:focus-visible,.ds-btn:focus-visible,input:focus-visible,select:focus-visible,textarea:focus-visible{ outline:2px solid var(--ds-ring); outline-offset:2px }
.ds-btn-primary{ background:var(--accent,#5b8dee); color:#07111f; border-color:transparent }
.ds-btn-ghost{ background:transparent; border-color:var(--line,#333); color:var(--muted,#aaa) }
.ds-btn-danger{ background:transparent; border-color:var(--error,#e5484d); color:var(--error,#e5484d) }
/* Inputs */
input,select,textarea{ font:inherit; color:var(--fg,#e8e8e8); background:var(--bg,#121214); border:1px solid var(--line,#333);
  border-radius:var(--ds-r1); padding:10px 12px; width:100%; transition:border-color var(--ds-dur) }
input:focus,textarea:focus,select:focus{ border-color:var(--accent,#5b8dee) }
/* iOS Safari zooms the whole page when a focused field has text under 16px; an app's own rule can still set a size. */
@media (pointer:coarse){ input,select,textarea{ font-size:max(16px,1em) } }
::placeholder{ color:var(--muted,#888); opacity:.8 }
/* Card / list row / chip */
.ds-card{ background:var(--surface,#1e1e22); border:1px solid var(--line,#333); border-radius:var(--ds-r3); padding:var(--ds-s4);
  box-shadow:var(--ds-elev); transition:transform var(--ds-dur) var(--ds-ease),border-color var(--ds-dur) }
.ds-row{ display:flex; align-items:center; gap:var(--ds-s3); padding:var(--ds-s3) var(--ds-s4); border-radius:var(--ds-r2); transition:background var(--ds-dur) }
.ds-row:hover{ background:var(--ds-surface2) }
.ds-chip{ display:inline-flex; align-items:center; gap:6px; font-size:var(--ds-fs-xs); font-weight:600; color:var(--muted,#aaa);
  background:var(--ds-surface2); border:1px solid var(--line,#333); border-radius:var(--ds-r-pill); padding:4px 10px }
/* Empty state — centered, generous, with icon + copy + CTA slot */
.ds-empty{ display:flex; flex-direction:column; align-items:center; justify-content:center; text-align:center; gap:var(--ds-s3);
  padding:var(--ds-s7) var(--ds-s5); color:var(--muted,#aaa); max-width:420px; margin:0 auto }
.ds-empty h2,.ds-empty h3{ color:var(--fg,#e8e8e8) }
.ds-empty-ic{ width:64px; height:64px; display:grid; place-items:center; border-radius:var(--ds-r3); background:var(--ds-surface2); color:var(--accent,#5b8dee); margin-bottom:var(--ds-s2) }
/* Loading skeleton (shimmer) */
.ds-skel{ background:var(--ds-surface2); border-radius:var(--ds-r1); position:relative; overflow:hidden; min-height:14px }
.ds-skel::after{ content:""; position:absolute; inset:0; background:linear-gradient(90deg,transparent,color-mix(in srgb,var(--fg,#fff) 8%,transparent),transparent); transform:translateX(-100%) }
/* Modal / bottom sheet + overlay */
.ds-overlay{ position:fixed; inset:0; background:rgba(0,0,0,.5); display:grid; place-items:end center; z-index:50 }
.ds-sheet{ width:100%; max-width:560px; background:var(--surface,#1e1e22); border:1px solid var(--line,#333); border-bottom:0;
  border-radius:var(--ds-r3) var(--ds-r3) 0 0; padding:var(--ds-s5); box-shadow:var(--ds-elev); max-height:88vh; overflow:auto }
.ds-modal{ background:var(--surface,#1e1e22); border:1px solid var(--line,#333); border-radius:var(--ds-r3); padding:var(--ds-s5); width:min(440px,92vw); box-shadow:var(--ds-elev) }
.ds-overlay.center{ place-items:center }
/* Navigation + editorial patterns (to reach publishable, App-Store-level structure) */
.ds-eyebrow{ font-size:var(--ds-fs-xs); font-weight:700; letter-spacing:.08em; text-transform:uppercase; color:var(--muted,#888) }
.ds-section{ display:flex; flex-direction:column; gap:var(--ds-s4); padding:var(--ds-s5) }
/* Top tabs (e.g. Items | Outfits): underline-active */
.ds-tabs{ display:flex; gap:var(--ds-s5); border-bottom:1px solid var(--line,#333) }
.ds-tab{ background:none; border:0; padding:var(--ds-s3) 0; color:var(--muted,#888); font-weight:600; cursor:pointer; border-bottom:2px solid transparent; margin-bottom:-1px; border-radius:0 }
.ds-tab.active{ color:var(--fg,#fff); border-bottom-color:var(--fg,#fff) }
/* Segmented / filter chips row (e.g. Casual · Work · Dinner): horizontal scroll */
.ds-seg{ display:flex; gap:var(--ds-s2); overflow-x:auto; padding:var(--ds-s2) 0; scrollbar-width:none }
.ds-seg::-webkit-scrollbar{ display:none }
.ds-seg-item{ flex:none; background:transparent; border:0; color:var(--muted,#888); font-weight:600; padding:6px 12px; border-radius:var(--ds-r-pill); cursor:pointer; white-space:nowrap }
.ds-seg-item.active{ color:var(--fg,#fff); background:var(--ds-surface2) }
/* Bottom tab bar + center FAB (the hallmark of a polished mobile app) */
.ds-tabbar{ position:sticky; bottom:0; display:flex; align-items:center; justify-content:space-around; gap:var(--ds-s2);
  padding:var(--ds-s2) var(--ds-s3) calc(var(--ds-s2) + env(safe-area-inset-bottom,0)); background:var(--surface,#1e1e22);
  border-top:1px solid var(--line,#333); backdrop-filter:saturate(1.2) blur(8px) }
.ds-tabbar-item{ flex:1; background:none; border:0; display:flex; flex-direction:column; align-items:center; gap:3px; color:var(--muted,#888);
  font-size:var(--ds-fs-xs); font-weight:600; cursor:pointer; padding:6px 0; border-radius:var(--ds-r1) }
.ds-tabbar-item.active{ color:var(--fg,#fff) }
.ds-tabbar-item svg{ width:22px; height:22px }
.ds-fab{ width:56px; height:56px; border-radius:50%; background:var(--accent,#5b8dee); color:#07111f; border:0; display:grid; place-items:center;
  font-size:1.6rem; box-shadow:var(--ds-elev); cursor:pointer; flex:none }
.ds-fab.float{ position:fixed; right:var(--ds-s5); bottom:calc(var(--ds-s6) + env(safe-area-inset-bottom,0)); z-index:20 }
/* Calendar month grid */
.ds-cal{ display:grid; grid-template-columns:repeat(7,1fr); gap:var(--ds-s1); }
.ds-cal-dow{ text-align:center; font-size:var(--ds-fs-xs); color:var(--muted,#888); padding:var(--ds-s1) }
.ds-cal-day{ aspect-ratio:1; display:grid; place-items:center; border-radius:var(--ds-r1); background:var(--ds-surface2); cursor:pointer; font-variant-numeric:tabular-nums; transition:background var(--ds-dur) }
.ds-cal-day.today{ background:var(--fg,#fff); color:var(--bg,#121) }
.ds-cal-day.muted{ background:transparent; color:var(--muted,#555) }
/* Photo thumbnails (user-uploaded; stock can't be fetched) — show them BIG, they ARE the design */
.ds-photo{ width:100%; aspect-ratio:1; object-fit:cover; border-radius:var(--ds-r2); background:var(--ds-surface2); display:block }
.ds-grid{ display:grid; grid-template-columns:repeat(auto-fill,minmax(150px,1fr)); gap:var(--ds-s3) }
@media (prefers-reduced-motion: no-preference){
  .ds-sheet{ animation:ds-up var(--ds-dur) var(--ds-ease) }
  .ds-overlay{ animation:ds-fade var(--ds-dur) ease }
  .ds-modal{ animation:ds-pop var(--ds-dur) var(--ds-ease) }
  .ds-skel::after{ animation:ds-shimmer 1.3s infinite }
}
@keyframes ds-up{ from{ transform:translateY(14px); opacity:.6 } }
@keyframes ds-fade{ from{ opacity:0 } }
@keyframes ds-pop{ from{ transform:scale(.96); opacity:.6 } }
@keyframes ds-shimmer{ to{ transform:translateX(100%) } }
`;

// A redraw replaces the whole page of the app, and the browser starts every CSS animation again on the new
// nodes. An app that redraws every second (a game counting resources) restarted a sprite's loop every second,
// and replayed a finished "slide in" at every redraw (measured: every animation back at 0 after one press —
// docs/graphics.md). So a movement goes on across a redraw:
//  - on a node with a key (`k`), an animation of the same name continues from the time it had, finished or
//    not. An app that wants it to play again gives the node another key;
//  - a LOOP on a node with no key takes its place in the loop from the page's clock, so it does not jump.
//  - a node with NO key is taken for the same node when it sits at the same place in the page with the same
//    tag, class, inline style and own text. An app that redraws every second without keys (most do) had its
//    "fade in" replayed every second: the owner saw the screen flicker without end after a battle. A changed
//    style or text at that place (a new damage number, a bar with new from/to values) is a new node: it plays.
const placeOf = (el) => {
  const path = [];
  for (let n = el; n && n !== document.body && path.length < 40; n = n.parentElement) {
    let i = 0;
    for (let p = n.previousElementSibling; p; p = p.previousElementSibling) i++;
    path.push(i);
  }
  let own = "";
  for (const c of el.childNodes) if (c.nodeType === 3) own += c.nodeValue;
  return ["@", path.join("."), el.tagName, el.getAttribute("class") || "", el.getAttribute("style") || "", own.slice(0, 60)].join("\u0001");
};
const movementId = (a) => {
  const el = a.effect && a.effect.target;
  if (!el || !a.animationName || !el.getAttribute) return null;
  return (typeof el._vk === "string" ? "k\u0001" + el._vk : placeOf(el)) + "\n" + (a.effect.pseudoElement || "") + "\n" + a.animationName;
};
/** The time each CSS animation has reached, before the page is rebuilt. */
const takeMovements = () => {
  const times = new Map();
  try {
    for (const a of document.getAnimations()) {
      const id = movementId(a);
      if (id && a.currentTime != null) times.set(id, a.currentTime);
    }
  } catch {
    /* no Web Animations here: movements start again, as before */
  }
  return times;
};
// A movement that plays once and has ENDED is no longer among the page's animations, so its time cannot be
// taken before a rebuild: the rebuilt node played it again. An app that redraws every second had its screen's
// "fade in" (0.25 s) replayed every second: the screen flashed without end (AUDIT.md B77). So the movements of
// the last render are remembered, each with the shape of what its node holds (the tags and classes of its
// children): the same movement on the same node holding the same kind of things has been played, and is put
// at its end. A node that holds other things (another screen in the same container) plays it.
let lastMovements = new Set();
const holds = (el) => {
  let s = "";
  for (let c = el.firstElementChild, n = 0; c && n < 24; c = c.nextElementSibling, n++)
    s += c.tagName + "." + (c.getAttribute("class") || "") + ",";
  return s;
};
/**
 * After the rebuild: put each animation back where it was (reading the animations makes the browser start them).
 * @param {Map<string, number>} times
 * @param {any[]} [stayed] the elements a redraw kept (keepField). A movement of theirs that has ended is not
 *   among the page's animations and is not started again, so it would be forgotten here, and played again at the
 *   next rebuild (a sheet sliding up again after a letter was typed in it): it is remembered from the element.
 */
const keepMovements = (times, stayed = []) => {
  const now = new Set();
  try {
    for (const anim of document.getAnimations()) {
      const a = /** @type {any} */ (anim); // a CSS animation has `animationName`, and its effect a `target`
      if (!a.animationName) continue; // a transition, or one made by script: not ours to move
      const id = movementId(a);
      const played = id ? id + "\n" + holds(a.effect.target) : null;
      if (played) {
        now.add(played);
        (a.effect.target._viewMoves ||= new Set()).add((a.effect.pseudoElement || "") + "\n" + a.animationName);
      }
      const endless = a.effect && a.effect.getComputedTiming().iterations === Infinity;
      if (id && times.has(id)) a.currentTime = times.get(id);
      else if (endless) a.startTime = 0;
      else if (played && lastMovements.has(played)) a.finish();
    }
    for (const el of stayed)
      for (const move of [...(el._viewMoves || [])]) {
        // Only one it still has: a movement the app took away (a class removed) starts anew when it comes back.
        const [pseudo, name] = move.split("\n");
        const names = getComputedStyle(el, pseudo || null).animationName.split(",");
        if (!names.some((n) => n.trim() === name)) el._viewMoves.delete(move);
        else now.add((typeof el._vk === "string" ? "k\u0001" + el._vk : placeOf(el)) + "\n" + move + "\n" + holds(el));
      }
    lastMovements = now;
  } catch {
    /* best effort: a movement that starts again is the old behaviour, not a failure */
  }
};

// ── How far things are scrolled, across a redraw ──
// A redraw rebuilds the whole page, and a rebuilt box starts at its top. An app that redraws every second (a
// game counting resources) threw the owner back to the top of the list every second: he could not reach its
// end (AUDIT.md B80). So before the rebuild every scrolled box is noted, and after it the box at the same
// place is put back where it was — when it still holds the same KIND of things. Another screen drawn in the
// same container (the app's own tabs) holds other things, and starts at its top as it should; a list that
// only grew a row holds the same kinds, and stays where the owner was reading.
const kindsIn = (el) => {
  const kinds = new Set();
  let n = 0;
  for (let c = el.firstElementChild; c && n < 40; c = c.nextElementSibling, n++) {
    kinds.add(c.tagName + "." + (c.getAttribute("class") || ""));
    let m = 0;
    for (let g = c.firstElementChild; g && m < 12; g = g.nextElementSibling, m++)
      kinds.add(">" + g.tagName + "." + (g.getAttribute("class") || ""));
  }
  return [...kinds].sort().join(",");
};
const spotOf = (el) => {
  if (typeof el._vk === "string") return "k\u0001" + el._vk;
  const path = [];
  for (let n = el; n && n !== document.body && path.length < 40; n = n.parentElement) {
    let i = 0;
    for (let p = n.previousElementSibling; p; p = p.previousElementSibling) i++;
    path.push(i);
  }
  return "@" + path.join(".") + "\u0001" + el.tagName + "\u0001" + (el.getAttribute("class") || "");
};
const takeScrolls = () => {
  const page = document.scrollingElement;
  const out = { page: page ? [page.scrollLeft, page.scrollTop] : null, boxes: new Map() };
  for (const el of document.body.querySelectorAll("*"))
    if (el.scrollTop || el.scrollLeft) out.boxes.set(spotOf(el), { x: el.scrollLeft, y: el.scrollTop, kinds: kindsIn(el) });
  return out;
};
const keepScrolls = (was) => {
  if (was.boxes.size)
    for (const el of document.body.querySelectorAll("*")) {
      const s = was.boxes.get(spotOf(el));
      if (!s || s.kinds !== kindsIn(el)) continue;
      el.scrollLeft = s.x;
      el.scrollTop = s.y;
    }
  const page = document.scrollingElement;
  if (page && was.page && (was.page[0] || was.page[1]) && was.pageKinds === kindsIn(document.body.firstElementChild || document.body)) {
    page.scrollLeft = was.page[0];
    page.scrollTop = was.page[1];
  }
};

// ── The field that has the keys, across a redraw ──
// A redraw rebuilds the whole page. An app that listens to each keystroke (a search box, an editor with a
// preview) redraws at each one, so the field being typed in was replaced by a new one at every letter. An input
// method that composes a word (Vietnamese Telex, a phone keyboard) had its composition cut off each time: what it
// held was committed, and its next step put the whole word in again ("ttitietiê…" for "tiếng"); a click put what
// it still held into the field that got the focus; and one that replays keys was reset at every letter, since the
// field lost the focus (issue #204). So the field that has the keys STAYS: the same element, with its ancestors,
// while everything around them is replaced by the new tree, and each of them takes the new node's attributes and
// listeners. That needs the new tree to have the field at the same place (the same tags and keys from the root
// down); when it does not, the page is rebuilt as before, but not in the middle of a composition: that redraw
// waits for its end.
// What the field holds stays the app's to say, as when it was rebuilt: a tree that names another text than the
// field shows is written into it (an app that empties the field after a submit, one that formats what is typed),
// with the caret left where it was. Only not in the middle of a composition: then it is written at its end.
const TEXT_FIELD_TYPES = new Set(["", "text", "search", "email", "url", "tel", "password", "number"]);
/** The text field or text area that has the keys and a name, or null. */
const fieldWithKeys = () => {
  const a = /** @type {any} */ (document.activeElement);
  if (!a || !a.getAttribute || !a.getAttribute("name") || !document.body.contains(a)) return null;
  if (a.tagName === "TEXTAREA") return a;
  return a.tagName === "INPUT" && TEXT_FIELD_TYPES.has(String(a.getAttribute("type") || "").toLowerCase()) ? a : null;
};
/** The nodes from the tree's root down to the first field of this tag and name, or null: also when one on the way
 *  is not a node the page takes, or has a listener tied to its own element (a copy control, something to drag). */
const nodesDownTo = (node, tag, name, path = []) => {
  if (!node || typeof node !== "object" || typeof node.t !== "string" || path.length > DEPTH_MAX) return null;
  const t = node.t.toLowerCase();
  if (!VIEW_TAGS.has(t)) return null;
  const here = [...path, node];
  const a = node.a && typeof node.a === "object" ? node.a : {};
  if (typeof a.copy === "string" || typeof a["copy-from"] === "string" || typeof a.drag === "string") return null;
  if (t === tag && a.name === name) return here;
  for (const c of Array.isArray(node.ch) ? node.ch : []) {
    const found = nodesDownTo(c, tag, name, here);
    if (found) return found;
  }
  return null;
};
/** From `root` down to `el`, or null when `el` is not under it. */
const downTo = (root, el) => {
  const out = [];
  for (let n = el; n; n = n.parentElement) {
    out.unshift(n);
    if (n === root) return out;
  }
  return null;
};
/** Can the field stay through a redraw to this tree: is it there at the same place, under the same tags and keys? */
const fieldStays = (doc, oldRoot, field) => {
  const nodes = nodesDownTo(doc && doc.root, field.tagName.toLowerCase(), field.getAttribute("name"));
  const olds = downTo(oldRoot, field);
  if (!nodes || !olds || nodes.length !== olds.length) return false;
  return nodes.every((n, i) => {
    const old = /** @type {any} */ (olds[i]);
    // Another key is another node (how an app plays a movement again): not the same element.
    return n.t.toLowerCase() === old.tagName.toLowerCase() && (typeof n.k === "string" ? n.k : undefined) === old._vk && !old._viewTied;
  });
};
/** Is a composition under way (an input method is in the middle of a word)? Only while a field has the keys. */
let composing = false;
/** The redraw that waits for the composition's end, when the field could not be kept: how to make it (renderParsedDoc). */
let heldRedraw = null;
/** What the app's tree said the field holds while a composition was under way: written at its end. */
let heldValue = null;
/** renderView's answer when it did not draw: the redraw waits for the end of a composition. */
const HELD = "held";
/** Write the app's text into the kept field, the caret left where it was (at the end when the text is shorter). */
const writeField = (field, text) => {
  let at = null;
  try {
    at = field.selectionStart;
  } catch {
    /* a field with no caret to read (a number field): it goes to the end */
  }
  field.value = text;
  if (at != null)
    try {
      field.setSelectionRange(Math.min(at, text.length), Math.min(at, text.length));
    } catch {
      /* best effort: the browser may refuse this, and nothing depends on it */
    }
};
/** A composition is over: what waited for its end is written and drawn. */
const afterComposition = () => {
  if (composing) return; // the next word has begun: what waits goes on waiting
  const value = heldValue;
  heldValue = null;
  if (value && document.body.contains(value.field) && value.text !== value.field.value) writeField(value.field, value.text);
  const redraw = heldRedraw;
  heldRedraw = null;
  if (redraw) redraw();
};
/** Told when a `change` goes to the app: the owner is leaving a field (renderParsedDoc holds redraws meanwhile). */
let onLeavingField = () => {};
if (typeof document !== "undefined") {
  document.addEventListener("compositionstart", () => (composing = true), true);
  document.addEventListener(
    "compositionend",
    () => {
      composing = false;
      // After the field's own last event of the composition, which tells the app the finished word.
      setTimeout(afterComposition, 0);
    },
    true,
  );
  // The owner is done with the field (Enter, or it lost the keys) while a keyboard still held its word open, as a
  // phone keyboard's Enter key may: nothing waits for an end that may not come. What the app says now is written
  // (an app that empties the field on Enter), which ends the composition as a rebuild did.
  document.addEventListener(
    "change",
    () => {
      if (!composing) return;
      composing = false;
      afterComposition();
    },
    true,
  );
}
/** The kept element becomes the new node: its attributes, its listeners, its key. */
const takeOver = (old, nu) => {
  for (const a of [...old.attributes]) if (!nu.hasAttribute(a.name)) old.removeAttribute(a.name);
  for (const a of [...nu.attributes]) if (old.getAttribute(a.name) !== a.value) old.setAttribute(a.name, a.value);
  for (const [ev, h] of old._viewBound || []) old.removeEventListener(ev, h);
  for (const [ev, h] of nu._viewBound || []) {
    nu.removeEventListener(ev, h);
    old.addEventListener(ev, h);
  }
  old._viewBound = nu._viewBound || [];
  if (typeof nu._vk === "string") old._vk = nu._vk;
  else delete old._vk;
};
/**
 * Put the new tree on the page while the field that has the keys, and its ancestors, stay where they are.
 * @param {Element} oldRoot the page's tree
 * @param {Element} newRoot the tree just built, not on the page
 * @param {any} field the field that has the keys
 * @returns {Element[] | false} the elements that stayed, or false when it was not done (the caller rebuilds the page)
 */
const keepField = (oldRoot, newRoot, field) => {
  const name = field.getAttribute("name");
  const twin = /** @type {any} */ (
    [newRoot, ...newRoot.querySelectorAll(field.tagName.toLowerCase())].find(
      (el) => el.tagName === field.tagName && el.getAttribute("name") === name,
    )
  );
  const olds = downTo(oldRoot, field);
  const news = twin && downTo(newRoot, twin);
  if (!olds || !news || olds.length !== news.length) return false;
  for (let i = 0; i < olds.length; i++)
    if (olds[i].tagName !== news[i].tagName || olds[i].namespaceURI !== news[i].namespaceURI || news[i]._viewTied || olds[i]._viewTied)
      return false;
  const want = twin.value; // what the app's tree says the field holds
  for (let i = 0; i < olds.length - 1; i++) {
    const old = olds[i],
      nu = news[i],
      oldChild = olds[i + 1],
      newChild = news[i + 1];
    takeOver(old, nu);
    for (const c of [...old.childNodes]) if (c !== oldChild) c.remove();
    let first = true;
    for (const c of [...nu.childNodes]) {
      if (c === newChild) first = false;
      else if (first) old.insertBefore(c, oldChild);
      else old.append(c);
    }
  }
  takeOver(field, twin);
  field.defaultValue = want;
  if (want !== field.value && composing) heldValue = { field, text: want };
  else {
    heldValue = null; // an older text that waited is not written over this one
    if (want !== field.value) writeField(field, want);
  }
  return olds;
};

const renderView = (doc, fire, mediaMap = {}, mediaEls = null, onPlayerSlot = null, onDragStart = null, onCopy = null, onOpen = null) => {
  // The field that has the keys, when the new tree has it at the same place: it is kept (keepField). When it has
  // not, in the middle of a composition, this redraw waits for the composition's end (the caller keeps it: HELD).
  const field = fieldWithKeys();
  if (!field) composing = false; // a composition is only ever in the field that has the keys
  const oldRoot = document.body.firstElementChild;
  const keep = !!field && !!oldRoot && document.body.childNodes.length === 1 && fieldStays(doc, oldRoot, field);
  if (field && !keep && composing) return HELD;
  heldRedraw = null;
  const active = document.activeElement;
  const movements = takeMovements();
  const scrolls = takeScrolls();
  scrolls.pageKinds = kindsIn(document.body.firstElementChild || document.body);
  const focusName = active && active.getAttribute ? active.getAttribute("name") : null;
  const selStart = active && "selectionStart" in active ? active.selectionStart : null;
  // A control with no name that has the focus (a button the owner tabbed to): found again by its place.
  const focusSpot =
    !focusName && active && active !== document.body && active.tagName && document.body.contains(active)
      ? { tag: active.tagName, spot: spotOf(active) }
      : null;
  let styleTag = document.getElementById("view-css");
  if (!styleTag) {
    styleTag = document.createElement("style");
    styleTag.id = "view-css";
    document.head.append(styleTag);
  }
  // Baseline so an app that uses min-height:100% actually fills the window (the
  // app's own CSS follows and can override).
  // Both a window and a widget tile give the body a REAL box (the shell sizes the tile from a fixed list —
  // widget-sizes.mjs), so height:100% works the same in both. A widget clips instead of scrolling.
  rawViewCss =
    (widgetMode ? "html,body{height:100%;margin:0;overflow:hidden}" : "html,body{height:100%;margin:0}") +
    DS_CSS +
    (widgetMode ? "html,body{background:transparent}" : "") +
    (typeof doc.style === "string" ? scrubCss(doc.style) : "");
  const viewCss = motionCss(rawViewCss);
  if (styleTag.textContent !== viewCss) styleTag.textContent = viewCss;
  const tree = buildViewNode(doc.root, fire, false, {
    nodes: 0,
    depth: 1,
    imgs: 0,
    media: mediaMap,
    mediaEls,
    mediaSeen: new Map(),
    onPlayerSlot,
    onDragStart,
    onCopy,
    onOpen,
  });
  const kept = keep && tree && keepField(oldRoot, tree, field);
  if (!kept) {
    document.body.replaceChildren(tree || document.createTextNode(""));
    composing = false; // the field it was in is gone
    heldValue = null;
  }
  keepMovements(movements, kept || []);
  keepScrolls(scrolls);
  if (!kept && focusName) {
    const next = /** @type {any} */ (
      document.body.querySelector(`[name="${window.CSS && CSS.escape ? CSS.escape(focusName) : focusName}"]`)
    );
    if (next) {
      next.focus();
      if (selStart != null && "setSelectionRange" in next) {
        try {
          next.setSelectionRange(selStart, selStart);
        } catch {
          /* best effort: the browser may refuse this, and nothing depends on it */
        }
      }
    }
  } else if (!kept && focusSpot) {
    // The focus fell on the page with the rebuilt control (a Tab from a field to a button, then the redraw for
    // the field's `change`): it goes to the control at the same place.
    for (const el of /** @type {NodeListOf<any>} */ (document.body.querySelectorAll(focusSpot.tag)))
      if (spotOf(el) === focusSpot.spot) {
        el.focus({ preventScroll: true });
        break;
      }
  }
  // Probe: surface what the user actually sees so the shell's review/repair loop can tell
  // a working render from an error/blank state (and feed it back to the builder agent).
  if (captureMode && hostPost) {
    try {
      hostPost({ type: "view-text", text: (document.body.innerText || "").replace(/\s+/g, " ").trim().slice(0, 2000) });
    } catch {
      /* best effort: a failure here must not stop what follows */
    }
  }
};

// Serialize the CURRENTLY rendered view into a self-contained HTML document (same CSS as the preview) for
// export → PDF. WYSIWYG: it's exactly what the user sees, so the PDF matches the preview and flows naturally
// across pages — no LLM re-authoring, no forced one-page cramming. cloneNode doesn't copy LIVE input values,
// so reflect them onto the clone (a note's typed text, a checked box) before serializing. Media <img> keep
// their OS URLs here; the shell inlines them to data URIs (it can fetch cross-origin; the PDF chrome can't).
const serializeViewToHtml = () => {
  // Export the DOCUMENT, not the whole app UI. An app that supports export wraps its printable content in an
  // element marked `data-export` (toolbars/buttons stay OUTSIDE it) → we serialize only that. Apps without the
  // marker fall back to the full body (captures chrome too — the marker is how you get a clean PDF).
  const marked = document.querySelector("[data-export]");
  const root = marked || document.body;
  const clone = /** @type {HTMLElement} */ (root.cloneNode(true));
  const orig = /** @type {any[]} */ ([...root.querySelectorAll("input,textarea,select")]);
  const cl = /** @type {any[]} */ ([...clone.querySelectorAll("input,textarea,select")]);
  for (let i = 0; i < orig.length && i < cl.length; i++) {
    const o = orig[i],
      c = cl[i];
    if (o.tagName === "TEXTAREA") c.textContent = o.value;
    else if (o.tagName === "SELECT") {
      if (c.options[o.selectedIndex]) c.options[o.selectedIndex].setAttribute("selected", "");
    } else if (o.type === "checkbox" || o.type === "radio") {
      if (o.checked) c.setAttribute("checked", "");
      else c.removeAttribute("checked");
    } else c.setAttribute("value", o.value);
  }
  const css = document.getElementById("view-css")?.textContent || "";
  const content = marked ? clone.outerHTML : clone.innerHTML;
  // Print-mode overrides, appended AFTER the view CSS so they win:
  // - WHITE page: DS_CSS paints body with the OS DARK --bg → it shows as a black block wherever content
  //   doesn't cover the page. Force white (document elements keep their own backgrounds).
  // - NO shadows: drop the screen-only "paper floating on a desk" box-shadow — a document is flat.
  // - centre the marked region (on screen the pane centred it; the pane isn't exported).
  // NOTE: page MARGINS can't be set here — the PDF engine (chrome --print-to-pdf) ignores @page{margin}.
  // Also kill ANIMATIONS: an entrance animation (e.g. `@keyframes {from{opacity:0}}`) can be captured by the
  // PDF chrome at frame 0 → opacity:0 → a BLANK page. Disabling animations renders every element at its base
  // (visible) state. (This is why Form Builder's animated .page exported all-white.)
  const base =
    "html,body{background:#fff !important;color:#1a1a1a;margin:0;padding:0;height:auto;min-height:0}*{box-shadow:none !important;animation:none !important}";
  const printReset = marked ? `${base}[data-export]{border-radius:0 !important;margin:0 auto !important}` : base;
  return `<!doctype html><html><head><meta charset="utf-8"><style>${css}\n${printReset}</style></head><body>${content}</body></html>`;
};

/**
 * @param {any} d the "load" message from the shell (sandbox.js): the app's code and manifest, its storage and
 *   entities, and how it is shown (widget, size, theme, language, preview)
 * @param {(msg:Object, transfer?:Transferable[])=>void} post
 * @returns {Promise<(msg:Object)=>void>} handler for later shell messages
 */
export async function start(d, post) {
  widgetMode = !!d.widget;
  captureMode = !!d.capture;
  hostPost = post;
  // A press anywhere in the app: the shell is told, so it can bring this app's window to the front. A press
  // inside a frame never reaches the page around it, so only the title bar did that (AUDIT.md B79). Capture
  // phase and nothing stopped: the app handles the same press as before.
  document.addEventListener("pointerdown", () => post({ type: "pointer-down" }), true);
  // The shell's language arrives in the load payload (sandbox.js): this frame cannot import the shell's
  // tables, so its two shell-facing messages are kept here.
  const en = d.lang === "en";
  const MSG = {
    needGesture: { vi: "cần thao tác người dùng để chọn tệp", en: "choosing a file needs a user gesture" },
    capDenied: {
      vi: 'App cần quyền "{cap}" nhưng manifest không cấp — bị chặn.',
      en: 'The app needs the "{cap}" permission but its manifest does not grant it — blocked.',
    },
  };
  const say = (key) => (en ? MSG[key].en : MSG[key].vi);
  applyTheme(d.theme); // OS palette → CSS vars the app's view can use
  widgetBox = d.widgetSize && typeof d.widgetSize === "object" ? d.widgetSize : null;
  const caps = d.manifest.capabilities || {};
  let appRef = null; // set after instantiate; used by view actions
  let dataSnap = Array.isArray(d.entities) ? d.entities.slice() : [];

  // PREVIEW mode (design-spec gate): render a set of static screens (view-tree + CSS) with NO WASM.
  // A click on a view control switches screens via a declarative transition map {action -> screenId}.
  // `d.preview` = { screens:[{id, doc}], transitions:{action:screenId}, start:screenId }.
  const previewMode = !!d.preview;
  let pvScreens = previewMode ? d.preview.screens || [] : [];
  let pvTrans = previewMode ? d.preview.transitions || {} : {};
  let pvCur = previewMode ? d.preview.start || (pvScreens[0] && pvScreens[0].id) || null : null;

  // Gather named-control values and deliver a view action to the app. The app
  // never registers a listener — it declares an action id, we route it.
  const fireViewAction = (action, key) => {
    if (previewMode) {
      // No WASM to notify — a click just navigates to the mapped screen (if any).
      const to = pvTrans[action];
      if (to && pvScreens.some((s) => s.id === to)) {
        pvCur = to;
        renderPreviewScreen();
      }
      return;
    }
    const values = {};
    for (const inp of /** @type {NodeListOf<any>} */ (document.querySelectorAll("[name]"))) {
      const n = inp.getAttribute("name");
      if (!n) continue;
      values[n] = inp.type === "checkbox" || inp.type === "radio" ? inp.checked : inp.value;
    }
    // Reserved action "export:<entityType>[:<format>]" — the platform renders that entity to a document
    // (PDF/md) in the user's files. Apps can't produce documents themselves; this is the bridge. It's
    // STILL delivered to the app too, so the app can commit the latest edits before the render reads them.
    if (typeof action === "string" && action.startsWith("export:")) {
      // export:<entityType>:<fmt>[:<filename>] — the optional 4th part lets the app name the saved file
      // (e.g. "bieu-mau") so it isn't named after the APP. Filename may itself contain ":" → join the rest.
      const parts = action.split(":");
      const etype = parts[1],
        format = (parts[2] || "pdf").toLowerCase(),
        fname = parts.slice(3).join(":").trim() || null;
      // Capture the CURRENTLY rendered view as self-contained HTML → the shell renders it to PDF verbatim
      // (WYSIWYG = the preview the user sees), no LLM re-authoring. Media is inlined shell-side. On any
      // serialize error, fall back to the entity (etype) path so export still works.
      try {
        post({ type: "export-doc", etype: etype || null, format, fname, html: serializeViewToHtml() });
      } catch {
        post({ type: "export-doc", etype: etype || null, format, fname });
      }
    }
    try {
      appRef && appRef.onEvent(JSON.stringify({ source: "view", action, key: key ?? null, values }));
    } catch (err) {
      post({ type: "app-error", message: String((err && err.message) || err) });
    }
  };
  const mem = new Map();
  let total = 0;
  for (const k of Object.keys(d.storage || {})) {
    const u = d.storage[k];
    mem.set(k, u);
    total += u.length;
  }

  // Dirty-flag dedup: if the app re-presents the SAME serialized tree/doc/scene, skip the
  // render/postMessage entirely (idle clocks, paused games, tick-fed widgets re-emit identical
  // output). Set only after validation passes so an oversized payload always re-reports.
  let lastTree, lastDoc, lastScene;

  // Media URLs: the app references a private media key; the shell mints a short-lived OS URL for it
  // (the app never gets the URL/bytes). Cache per key; resolve async before render.
  const mediaUrlCache = new Map();
  const mediaElCache = new Map(); // media-key → the live <img>/<video> element, reused across renders
  const mediaPending = new Map();
  let mediaReqN = 0;
  const resolveMediaUrl = (key) => {
    if (mediaUrlCache.has(key)) return Promise.resolve(mediaUrlCache.get(key));
    const id = "mu-" + ++mediaReqN;
    // A "bucket:<key>" reference is an external-bucket media node → ask the shell for a streaming URL on
    // the OS media origin (Range passthrough). A plain key is the app's private media (same as before).
    const isBucket = key.startsWith("bucket:");
    return new Promise((res) => {
      mediaPending.set(id, (url) => {
        if (url) mediaUrlCache.set(key, url);
        res(url || null);
      });
      if (isBucket) post({ type: "bucket-url", id, key: key.slice("bucket:".length) });
      else if (key.startsWith("picture:")) post({ type: "picture-url", id, name: key.slice("picture:".length) });
      else post({ type: "media-url", id, key });
    });
  };

  // ── player cap: app-controlled media playback (docs/design/player.md) ──────────────────────────────────────
  // The app emits a player-slot node {t:"video"|"audio", a:{player:"<slot>"}}; sdk.js (in-iframe) drives
  // the element directly — SYNCHRONOUS control, events forwarded via app.onEvent({source:"player",…}),
  // like the timer tick. Only the BYTES path (key → minted OS media URL) touches the parent (reused from
  // the media-key/bucket-key resolver). `player` is off unless the app has the cap.
  const playerSlots = new Map(); // slot id → the live managed <video>/<audio> element (persists across renders)
  let activeSlot = null; // the slot player::* operates on (the last-registered / sole slot)
  let playerKey = null; // the media key currently loaded into the active element
  let playerRate = 1; // the speed the app asked for (player::set-rate): kept for every later element and play
  // Both rates are set: load() (every play(key)) puts playbackRate back to defaultPlaybackRate.
  // Written once per element and speed: a speed the owner picks in the browser's own menu is left alone.
  const applyRate = (el) => {
    if (el._rate === playerRate) return;
    el._rate = playerRate;
    el.defaultPlaybackRate = playerRate;
    el.playbackRate = playerRate;
    el.preservesPitch = true;
  };
  // Attach playback listeners ONCE per element; forward to the app. Coalesce timeupdate to ~4/sec so the
  // app isn't re-rendered on every native fire. Listeners are torn down via the element's _viewClear hook.
  const attachPlayerEvents = (el, slot) => {
    const emit = (event, extra) => {
      if (!caps.player || !appRef) return;
      const payload = { source: "player", event, key: playerSlots.get(slot) === el ? playerKey : null, rate: playerRate, ...extra };
      try {
        appRef.onEvent(JSON.stringify(payload));
      } catch (err) {
        post({ type: "app-error", message: String((err && err.message) || err) });
      }
    };
    const timeState = () => ({
      position: Number(el.currentTime) || 0,
      duration: Number.isFinite(el.duration) ? el.duration : 0,
      paused: !!el.paused,
    });
    let lastTU = 0;
    const handlers = {
      loadedmetadata: () => emit("loadedmetadata", timeState()),
      timeupdate: () => {
        const now = Date.now();
        if (now - lastTU < 240) return;
        lastTU = now;
        emit("timeupdate", timeState());
      },
      playing: () => emit("playing", timeState()),
      pause: () => emit("paused", timeState()),
      ended: () => emit("ended", {}),
      error: () => emit("error", { error: (el.error && `media error ${el.error.code}`) || "media error" }),
    };
    for (const [ev, h] of Object.entries(handlers)) el.addEventListener(ev, h);
    // Player listeners live for the ELEMENT'S LIFETIME, not per-render. Do NOT register their teardown in
    // `_viewClear`: buildViewNode calls `_viewClear()` on EVERY reuse of a media element (to drop per-render
    // view-action listeners), which would silently remove the playback listeners after the first re-render —
    // killing loadedmetadata/timeupdate/ended events (seek bar stuck at 0:00, no progress). The element is
    // reused across renders (keyed "player:<slot>"), so a flag is enough to avoid double-attaching.
    el._playerBound = true;
  };
  // Called by the renderer for each player-slot node. Track the current element for the slot and attach
  // playback listeners ONCE per element (guarded by `_playerBound` — they persist across re-renders, unlike
  // the per-render view-action listeners that `_viewClear` tears down).
  const registerPlayerSlot = (el, slot, reused) => {
    activeSlot = slot;
    playerSlots.set(slot, el);
    if (!el._playerBound) attachPlayerEvents(el, slot);
    applyRate(el); // every draw: a second element drawn for the same slot id is not in the map set-rate walks
  };
  const playerEl = () => (activeSlot != null ? playerSlots.get(activeSlot) : null) || null;

  // Shared doc renderer (resolve media-key URLs → renderView, error strip on failure). Used by both
  // view::present (WASM apps) and the preview path so they render identically.
  // Click-vs-rerender guard. renderView replaces the WHOLE body each render, recreating every button. A
  // live-updating app (e.g. a media player pushing ~4 timeupdate renders/sec) that rebuilds between a
  // button's pointerdown and its click destroys that button mid-gesture → the click never fires → the user
  // taps several times ("play/pause needs multiple presses"). While a pointer is held, DEFER the re-render
  // (the element being pressed survives) and apply the latest once the gesture ends. Flush on a rAF after
  // pointerup so the pending render lands AFTER the click dispatches, never tearing the button out from
  // under it. App-agnostic: any frequently-re-rendering view benefits.
  let pointerHeld = false;
  let pendingRender = null;
  addEventListener(
    "pointerdown",
    () => {
      pointerHeld = true;
    },
    true,
  );
  // The same while the owner LEAVES a field. A `change` comes as the keys go elsewhere: a Tab to the next control, a
  // press or a tap on a button (on a touch screen the pointer is already up by then: the tap's own mouse events,
  // the `change` among them, come after it). The app's redraw for that `change` rebuilt the control the keys or
  // the tap were going to: the focus fell on the page, and the button's click never came. So from a `change`
  // until the keys have arrived (`focusin`) or the press is done (`click`), a redraw waits; and no longer than
  // LEAVING_MS, when neither comes (Enter in the field: the keys stay).
  const LEAVING_MS = 350;
  let leavingField = false;
  let leavingTimer = null;
  const flushSoon = () =>
    requestAnimationFrame(() => {
      if (!pointerHeld && !leavingField && pendingRender) {
        const r = pendingRender;
        pendingRender = null;
        r();
      }
    });
  const arrived = () => {
    if (!leavingField) return;
    leavingField = false;
    clearTimeout(leavingTimer);
    flushSoon();
  };
  onLeavingField = () => {
    leavingField = true;
    clearTimeout(leavingTimer);
    leavingTimer = setTimeout(arrived, LEAVING_MS);
  };
  addEventListener("focusin", arrived, true);
  addEventListener("click", arrived, true);
  const releasePointer = () => {
    pointerHeld = false;
    flushSoon();
  };
  addEventListener("pointerup", releasePointer, true);
  addEventListener("pointercancel", releasePointer, true);

  // Cross-app drag source protocol (docs/share). The grabbed element keeps the pointer via setPointerCapture,
  // so move/up keep firing here even when the cursor is over another app's iframe; we forward IFRAME-LOCAL
  // coords and the shell converts to global, draws the ghost, hit-tests target windows, and delivers the drop.
  let dragging = null;
  const beginDrag = (ev, el, payloadStr) => {
    if (ev.button != null && ev.button !== 0) return;
    // A drag this frame never saw the end of (the pointer left the frame and the shell finished it): a new
    // press is the proof that it is over. Without this the frame refused every drag after the first.
    if (dragging) {
      dragging.el.removeEventListener("pointermove", dragMove);
      dragging.el.removeEventListener("pointerup", dragStop);
      dragging.el.removeEventListener("pointercancel", dragStop);
      dragging = null;
    }
    dragging = { payloadStr, pointerId: ev.pointerId, sx: ev.clientX, sy: ev.clientY, started: false, el };
    try {
      el.setPointerCapture(ev.pointerId);
    } catch {
      /* best effort: the browser may refuse this, and nothing depends on it */
    }
    el.addEventListener("pointermove", dragMove);
    el.addEventListener("pointerup", dragStop);
    el.addEventListener("pointercancel", dragStop);
  };
  const dragMove = (ev) => {
    if (!dragging || ev.pointerId !== dragging.pointerId) return;
    if (!dragging.started) {
      if (Math.abs(ev.clientX - dragging.sx) < 6 && Math.abs(ev.clientY - dragging.sy) < 6) return; // tap, not drag
      dragging.started = true;
      post({ type: "drag-start", payload: dragging.payloadStr });
    }
    post({ type: "drag-move", x: ev.clientX, y: ev.clientY });
  };
  const dragStop = (ev) => {
    if (!dragging || ev.pointerId !== dragging.pointerId) return;
    const { el, started } = dragging;
    try {
      el.releasePointerCapture(dragging.pointerId);
    } catch {
      /* best effort: the browser may refuse this, and nothing depends on it */
    }
    el.removeEventListener("pointermove", dragMove);
    el.removeEventListener("pointerup", dragStop);
    el.removeEventListener("pointercancel", dragStop);
    dragging = null;
    if (started) post({ type: "drag-end", x: ev.clientX, y: ev.clientY });
  };

  // In-app copy: hand the text to the shell (this opaque frame has no clipboard of its own) and mark the
  // tapped node for a moment so the app's CSS can show it ([data-copied]). Only ever called from a tap.
  const copyOut = (el, text, from) => {
    let s = text;
    if (s == null && from) {
      const src = [...document.querySelectorAll("[name]")].find((n) => n.getAttribute("name") === from);
      s = src ? String("value" in src ? src.value : src.textContent || "") : "";
    }
    if (!s) return;
    post({ type: "copy", text: s.slice(0, COPY_MAX) });
    el.setAttribute("data-copied", "1");
    setTimeout(() => el.removeAttribute("data-copied"), 1400);
  };

  // Open the app from its tile: name the item to the shell, which opens the window. Only ever called from a tap.
  const openOut = (item) => post({ type: "open-app", item: String(item).slice(0, OPEN_ITEM_MAX) });

  const renderParsedDoc = (parsed) => {
    (async () => {
      const keys = [];
      collectMediaKeys(parsed.root, keys);
      const map = {};
      if (keys.length)
        await Promise.all(
          [...new Set(keys)].map((k) =>
            resolveMediaUrl(k).then((u) => {
              if (u) map[k] = u;
            }),
          ),
        );
      const apply = () => {
        try {
          const drawn = renderView(
            parsed,
            fireViewAction,
            map,
            mediaElCache,
            caps.player ? registerPlayerSlot : null,
            beginDrag,
            copyOut,
            widgetMode ? openOut : null,
          );
          // Not drawn: it waits for the end of a composition (renderView), and then goes the way every redraw does.
          if (drawn === HELD) {
            heldRedraw = show;
            return;
          }
          const live = new Set(keys);
          // Keep "player:<slot>" entries — they're cap-managed (not in collectMediaKeys) and must persist.
          for (const k of [...mediaElCache.keys()])
            if (!live.has(k.split(MEDIA_NTH)[0]) && !k.startsWith("player:")) mediaElCache.delete(k);
        } catch (err) {
          const strip = document.createElement("div");
          strip.setAttribute("style", "padding:10px;font:13px system-ui;color:#b00020");
          strip.textContent = "View error: " + String((err && err.message) || err);
          document.body.replaceChildren(strip);
        }
      };
      // A render while a pointer is held is DEFERRED (don't tear out the element being pressed); flushed on
      // pointerup. But an IMMEDIATE render (pointer already up) is the latest truth → it must DISCARD any
      // still-pending older render, else a stale deferred frame (e.g. a timeupdate captured mid-tap while a
      // menu was open) flushes on the next rAF and clobbers the fresh one — the "modal closes then instantly
      // reopens" bug. Clearing pendingRender here makes the immediate render win.
      const show = () => {
        if (heldRedraw !== show) heldRedraw = null; // a newer tree: the one that waited for a composition's end is not drawn over it
        if (pointerHeld || leavingField) pendingRender = apply;
        else {
          pendingRender = null;
          apply();
        }
      };
      show();
    })();
  };
  const renderPreviewScreen = () => {
    const scr = pvScreens.find((s) => s.id === pvCur) || pvScreens[0];
    if (!scr) return;
    let parsed;
    try {
      parsed = typeof scr.doc === "string" ? JSON.parse(scr.doc) : scr.doc;
    } catch {
      return;
    }
    renderParsedDoc(parsed);
  };

  const imports = {
    "pai:os/ui": {
      render(tree) {
        if (typeof tree !== "string") tree = String(tree);
        if (tree.length > TREE_MAX) {
          return { tag: "err", val: `tree too large: ${tree.length} > ${TREE_MAX} bytes` };
        }
        if (tree === lastTree) return; // unchanged → skip
        lastTree = tree;
        post({ type: "render", tree });
      },
    },
    "pai:os/view": {
      // Freestyle UI. Rendered right here in the app's own sandboxed iframe (not
      // posted to the shell): the iframe IS the tile. Errors show a strip and
      // keep the app alive — never throw into the host.
      present(doc) {
        if (typeof doc !== "string") doc = String(doc);
        if (doc.length > TREE_MAX) return { tag: "err", val: `view too large: ${doc.length} > ${TREE_MAX} bytes` };
        if (doc === lastDoc) return; // unchanged → skip the re-render
        lastDoc = doc;
        let parsed;
        try {
          parsed = JSON.parse(doc);
        } catch {
          return { tag: "err", val: "bad view json" };
        }
        renderParsedDoc(parsed);
      },
    },
    "pai:os/log": {
      write(level, message) {
        post({ type: "log", level, message: String(message).slice(0, 8192) });
      },
    },
  };

  if (caps.storage === "own") {
    imports["pai:os/storage"] = {
      get(key) {
        const v = mem.get(key);
        return v ? v : undefined;
      },
      put(key, value) {
        const u = value instanceof Uint8Array ? value : new Uint8Array(value);
        if (u.length > VALUE_MAX) {
          return { tag: "err", val: `value too large: ${u.length} > ${VALUE_MAX}` };
        }
        const prev = mem.has(key) ? mem.get(key).length : 0;
        const next = total - prev + u.length;
        if (next > TOTAL_MAX) {
          return { tag: "err", val: `storage quota exceeded: ${next} > ${TOTAL_MAX}` };
        }
        total = next;
        mem.set(key, u);
        post({ type: "storage-write", key, value: u });
      },
      delete(key) {
        if (mem.has(key)) {
          total -= mem.get(key).length;
          mem.delete(key);
        }
        post({ type: "storage-write", key, value: null });
      },
      "list-keys": (prefix, cursor, limit) => storageListKeys(prefix, cursor, limit),
      listKeys: (prefix, cursor, limit) => storageListKeys(prefix, cursor, limit), // jco camelCase alias
    };
    function storageListKeys(prefix, cursor, limit) {
      let keys = [...mem.keys()].filter((k) => k.startsWith(prefix)).sort();
      let start = cursor ? keys.findIndex((k) => k > cursor) : 0;
      if (start < 0) start = keys.length;
      const page = keys.slice(start, start + Math.min(limit >>> 0, 1000));
      const next = start + page.length < keys.length ? page[page.length - 1] : undefined;
      return { keys: page, cursor: next };
    }
  }

  if (caps.notify === true) {
    imports["pai:os/notify"] = {
      post(title, body, cardId) {
        post({
          type: "notify",
          title: String(title).slice(0, 200),
          body: String(body).slice(0, 2000),
          cardId: cardId ?? null,
        });
      },
    };
  }

  if (caps.canvas === true) {
    imports["pai:os/canvas"] = {
      present(scene) {
        if (typeof scene !== "string" || scene.length > 262144) return;
        if (scene === lastScene) return; // unchanged frame → skip the draw
        lastScene = scene;
        post({ type: "frame", scene });
      },
    };
  }

  // Per-app UI-state store (in-memory for now; narrowed successor to storage).
  if (caps.scratch === true) {
    const smem = new Map(Object.entries(d.scratch || {}));
    imports["pai:os/scratch"] = {
      get(key) {
        const v = smem.get(key);
        return v !== undefined ? v : undefined;
      },
      set(key, value) {
        const s = String(value);
        if (s.length > VALUE_MAX) return { tag: "err", val: `value too large: ${s.length} > ${VALUE_MAX}` };
        smem.set(key, s);
        post({ type: "scratch-write", key, value: s });
      },
      delete(key) {
        smem.delete(key);
        post({ type: "scratch-write", key, value: null });
      },
    };
  }

  // Shared entity store. Reads are served SYNCHRONOUSLY from a snapshot the shell
  // loaded (the app's granted types); writes update the snapshot locally AND are
  // mirrored to the shell, which persists them to the orchestrator. The shell pushes
  // "data-refresh" when another lens changes shared data.
  if (caps.data) {
    const entId = () => {
      const B = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
      let s = "";
      for (let i = 0; i < 26; i++) s += B[Math.floor(Math.random() * 32)];
      return "ent_" + s;
    };
    imports["pai:os/data"] = {
      query(filter) {
        let f = {};
        try {
          f = JSON.parse(filter);
        } catch {
          return { tag: "err", val: "bad filter json" };
        }
        let items = dataSnap.filter((e) => e.type === f.type && e.status === "active");
        for (const [k, v] of Object.entries(f.where || {})) items = items.filter((e) => (e.data || {})[k] === v);
        const limit = Math.min(Math.max(Number(f.limit) || 100, 1), 1000);
        return JSON.stringify({ items: items.slice(0, limit), cursor: null });
      },
      get(id) {
        const e = dataSnap.find((x) => x.id === id);
        return e ? JSON.stringify(e) : undefined;
      },
      commit(ops) {
        let list;
        try {
          list = JSON.parse(ops);
        } catch {
          return { tag: "err", val: "bad ops json" };
        }
        const results = [];
        const nowIso = new Date().toISOString();
        for (const op of list) {
          if (op.kind === "create") {
            op.id = op.id || entId();
            dataSnap.push({
              id: op.id,
              type: op.type,
              type_version: op.type_version || 1,
              data: op.data || {},
              links: op.links || [],
              provenance: { created_by: "app" },
              status: "active",
              created_at: nowIso,
              updated_at: nowIso,
            });
            results.push({ id: op.id, ok: true });
          } else if (op.kind === "patch") {
            const e = dataSnap.find((x) => x.id === op.id);
            if (e) Object.assign(e.data, op.patch || {});
            results.push({ id: op.id, ok: true });
          } else if (op.kind === "archive") {
            const e = dataSnap.find((x) => x.id === op.id);
            if (e) e.status = "archived";
            results.push({ id: op.id, ok: true });
          } else {
            results.push({ ok: false });
          }
        }
        post({ type: "data-commit", ops: list });
        return JSON.stringify({ results });
      },
      subscribe(filter) {
        post({ type: "data-subscribe", filter });
        return "{}";
      },
    };
  }

  // Host-mediated LLM. ask() returns a request-id immediately; the shell asks the
  // orchestrator (which calls the provider) and posts the answer back as "ai-result",
  // delivered to the app via on-event {source:"ai", id, text|error}.
  if (caps.ai) {
    imports["pai:os/ai"] = {
      ask(prompt) {
        const p = String(prompt);
        if (p.length > 32768) return { tag: "err", val: `prompt too large: ${p.length} > 32768` };
        const id = "ai-" + Math.random().toString(36).slice(2, 10);
        post({ type: "ai-ask", id, prompt: p });
        return id;
      },
    };
  }

  // Host-mediated HTTP GET. get() returns a request-id immediately; the shell asks
  // the orchestrator (which fetches against the app's host allowlist) and posts the
  // answer back as "net-result", delivered via on-event {source:"net", id, status, body, headers|error}.
  if (caps.net) {
    imports["pai:os/net"] = {
      get(url) {
        const u = String(url);
        if (u.length > 2048) return { tag: "err", val: `url too large: ${u.length} > 2048` };
        const id = "net-" + Math.random().toString(36).slice(2, 10);
        post({ type: "net-get", id, url: u });
        return id;
      },
      // A request with a method, the app's own headers and a body: `req` is JSON {method?, url, headers?,
      // body?} (contracts/wit/world.wit). The answer comes back exactly like get()'s. Whether this app may
      // WRITE is the orchestrator's decision (write = true in its grant); the size is checked here and again
      // by the shell.
      request(req) {
        const r = String(req);
        if (r.length > 300000) return { tag: "err", val: `request too large: ${r.length} > 300000` };
        const id = "net-" + Math.random().toString(36).slice(2, 10);
        post({ type: "net-request", id, req: r });
        return id;
      },
    };
  }

  // Host-mediated blob storage. Each op returns a request-id immediately; the shell
  // asks the orchestrator (which does the R2 op under the app's namespace) and posts
  // the answer back as "file-result", delivered via on-event
  // {source:"files", id, op, ok, content|keys|error}.
  if (caps.files) {
    const fid = () => "file-" + Math.random().toString(36).slice(2, 10);
    imports["pai:os/files"] = {
      put(key, content) {
        const k = String(key),
          c = String(content);
        if (k.length > 1024) return { tag: "err", val: `key too large: ${k.length} > 1024` };
        if (c.length > 1048576) return { tag: "err", val: `content too large: ${c.length} > 1048576` };
        const id = fid();
        post({ type: "file-op", id, op: "put", key: k, content: c });
        return id;
      },
      get(key) {
        const k = String(key);
        if (k.length > 1024) return { tag: "err", val: `key too large: ${k.length} > 1024` };
        const id = fid();
        post({ type: "file-op", id, op: "get", key: k });
        return id;
      },
      delete(key) {
        const id = fid();
        post({ type: "file-op", id, op: "delete", key: String(key) });
        return id;
      },
      "list-keys": (prefix) => fileListKeys(prefix),
      listKeys: (prefix) => fileListKeys(prefix), // jco camelCases multi-word WIT methods
      // Open the device file picker. We own a hidden <input> HERE in the app frame and click it
      // SYNCHRONOUSLY — this call runs inside the user's tap on a view control (view click → onEvent →
      // this import, no async between), so the gesture is still live and the native picker opens with NO
      // extra shell modal. The picked File is handed to the trusted shell (device-sign + upload); the
      // app's WASM never sees the bytes, only the resulting key via on-event {source:"files", op:"upload"}.
      "request-upload": () => fileRequestUpload(false),
      requestUpload: () => fileRequestUpload(false),
      // One photo taken now: the same hidden input, asking the device for its camera. A phone opens the
      // camera; a computer has no such path and shows an image picker. Result is the same upload event.
      "request-photo": () => fileRequestUpload(true),
      requestPhoto: () => fileRequestUpload(true),
    };
    function fileListKeys(prefix) {
      const id = fid();
      post({ type: "file-op", id, op: "list", prefix: String(prefix) });
      return id;
    }
    function fileRequestUpload(photo) {
      const id = fid();
      // No user gesture (called outside a tap) → the browser would block the picker; fail cleanly.
      if (navigator.userActivation && !navigator.userActivation.isActive) {
        post({ type: "file-pick", id, files: [], error: say("needGesture") });
        return id;
      }
      const inp = document.createElement("input");
      inp.type = "file";
      if (photo) {
        inp.accept = "image/*";
        inp.setAttribute("capture", "environment");
      } else inp.multiple = true; // batch: let the user pick several files at once
      inp.style.display = "none";
      document.documentElement.appendChild(inp); // outside body (renderView replaces body) so it survives
      let settled = false;
      const finish = (files) => {
        if (settled) return;
        settled = true;
        try {
          inp.remove();
        } catch {
          /* best effort: the browser may refuse this, and nothing depends on it */
        }
        post({ type: "file-pick", id, files: files || [] });
      };
      inp.addEventListener("change", () => finish([...(inp.files || [])]));
      inp.addEventListener("cancel", () => finish([])); // modern browsers fire this on dialog dismiss
      // Fallback for browsers without 'cancel': when focus returns and nothing was picked, treat as cancel.
      const onFocus = () => {
        window.removeEventListener("focus", onFocus);
        setTimeout(() => {
          if (!settled && !(inp.files && inp.files.length)) finish([]);
        }, 600);
      };
      window.addEventListener("focus", onFocus);
      inp.click();
      return id;
    }
  }

  // Preview path: no WASM. Render the start screen and accept live updates / screen jumps from the shell.
  if (previewMode) {
    renderPreviewScreen();
    post({ type: "launched" });
    return (msg) => {
      if (!msg) return;
      if (msg.type === "theme") {
        applyTheme(msg.theme);
      } else if (msg.type === "preview-update") {
        pvScreens = (msg.preview && msg.preview.screens) || pvScreens;
        pvTrans = (msg.preview && msg.preview.transitions) || {};
        if (msg.preview && msg.preview.start && pvScreens.some((s) => s.id === msg.preview.start)) pvCur = msg.preview.start;
        else if (!pvScreens.some((s) => s.id === pvCur)) pvCur = pvScreens[0] && pvScreens[0].id;
        lastDoc = null;
        renderPreviewScreen();
      } else if (msg.type === "preview-goto") {
        if (pvScreens.some((s) => s.id === msg.screen)) {
          pvCur = msg.screen;
          renderPreviewScreen();
        }
      } else if (msg.type === "media-url-result") {
        const cb = mediaPending.get(msg.id);
        if (cb) {
          mediaPending.delete(msg.id);
          cb(msg.url || null);
        }
      }
    };
  }

  // Host-mediated external-bucket access (docs/design/external-bucket.md). Each op returns a request-id; the
  // shell asks the orchestrator (which SigV4-signs the S3/R2 op server-side against the owner-registered
  // bucket) and posts back "bucket-result" → on-event {source:"bucket", id, op, ok, body|keys|error}.
  // get/put bodies are SMALL (<=256KB); large media uses a media node with bucket-key, never get().
  if (caps.bucket) {
    const BUCKET_BODY_MAX = 262144; // 256 KiB cap through WASM (also enforced host-side)
    const bid = () => "bkt-" + Math.random().toString(36).slice(2, 10);
    const bucketImpl = {
      get(key) {
        const k = String(key);
        if (k.length > 1024) return { tag: "err", val: `key too large: ${k.length} > 1024` };
        const id = bid();
        post({ type: "bucket-op", id, op: "get", key: k });
        return id;
      },
      put(key, content, contentType) {
        const k = String(key),
          c = String(content);
        if (k.length > 1024) return { tag: "err", val: `key too large: ${k.length} > 1024` };
        if (c.length > BUCKET_BODY_MAX) return { tag: "err", val: `content too large: ${c.length} > ${BUCKET_BODY_MAX}` };
        const id = bid();
        post({ type: "bucket-op", id, op: "put", key: k, content: c, contentType: String(contentType || "application/octet-stream") });
        return id;
      },
      "list-keys": (prefix) => bucketList(prefix),
      listKeys: (prefix) => bucketList(prefix), // jco camelCases list-keys
    };
    function bucketList(prefix) {
      const id = bid();
      post({ type: "bucket-op", id, op: "list", prefix: String(prefix) });
      return id;
    }
    imports["pai:os/bucket"] = bucketImpl;
  }

  // Host-mediated media CONTROL (docs/design/player.md). SYNCHRONOUS — runs in-iframe, drives the managed element
  // directly (no parent round-trip). Only play() touches the parent, to resolve the key → OS media URL
  // (same resolver as media nodes: media-key → media-url, bucket-key → bucket-url). Each op returns Ok
  // once it has validated + kicked off; async failures (bad key, decode) surface via on-event
  // {source:"player", event:"error"}. All ops need a mounted player-slot element.
  if (caps.player) {
    const needEl = () => {
      const el = playerEl();
      if (!el) throw new Error("no player slot mounted");
      return el;
    };
    // Reconcile app state when a control's play() promise rejects (autoplay block / buffering / a play()
    // interrupted by pause()/load()). The element stays paused but fires NO native 'pause' event, so without
    // this the app's play/pause state desyncs from reality — the "tap play/pause several times" bug. Emit a
    // synthetic event (same shape as the native listeners) so an event-driven app flips its button to match.
    const reconcile = (event, extra) => {
      const el = playerEl();
      if (!caps.player || !appRef || !el) return;
      const payload = {
        source: "player",
        event,
        key: playerKey,
        position: Number(el.currentTime) || 0,
        duration: Number.isFinite(el.duration) ? el.duration : 0,
        paused: !!el.paused,
        rate: playerRate,
        ...extra,
      };
      try {
        appRef.onEvent(JSON.stringify(payload));
      } catch (err) {
        post({ type: "app-error", message: String((err && err.message) || err) });
      }
    };
    const playEl = (el) => {
      try {
        const p = el.play();
        if (p && p.catch) p.catch((err) => reconcile("paused", { error: "play: " + String((err && err.name) || err) }));
      } catch (err) {
        reconcile("paused", { error: String((err && err.message) || err) });
      }
    };
    const playerImpl = {
      play(key) {
        const k = String(key);
        if (k.length > 1024) return { tag: "err", val: `key too large: ${k.length} > 1024` };
        let el;
        try {
          el = needEl();
        } catch (err) {
          return { tag: "err", val: String(err.message || err) };
        }
        playerKey = k;
        // A bucket-key is resolved via the bucket-url path; a plain key via media-url (same as media nodes).
        const ref = k.includes("/") ? "bucket:" + k : k;
        resolveMediaUrl(ref).then((url) => {
          if (playerKey !== k || playerEl() !== el) return; // superseded by a later play/stop
          if (!url) {
            reconcile("paused", { error: "could not resolve media key" });
            return;
          }
          try {
            el.setAttribute("src", url);
            el.load && el.load();
            playEl(el);
          } catch (err) {
            reconcile("paused", { error: String((err && err.message) || err) });
          }
        });
        // Ok (result<_,string> → nothing on success, like storage::put).
      },
      pause() {
        try {
          needEl().pause();
        } catch (err) {
          return { tag: "err", val: String(err.message || err) };
        }
      },
      resume() {
        try {
          playEl(needEl());
        } catch (err) {
          return { tag: "err", val: String(err.message || err) };
        }
      },
      seek(seconds) {
        try {
          const el = needEl();
          const s = Number(seconds);
          if (Number.isFinite(s)) el.currentTime = Math.max(0, s);
        } catch (err) {
          return { tag: "err", val: String(err.message || err) };
        }
      },
      stop() {
        try {
          const el = needEl();
          el.pause();
          el.removeAttribute("src");
          el.load && el.load();
          playerKey = null;
        } catch (err) {
          return { tag: "err", val: String(err.message || err) };
        }
      },
      // jco camelCases set-rate. No slot needed: an app sets its saved speed as it starts, before its first draw.
      setRate(rate) {
        const r = Math.round(Number(rate) * 100) / 100; // a stepped 0.1 arrives as 3.0000000000000004
        if (!(r >= 0.5 && r <= 3)) return { tag: "err", val: "rate must be between 0.5 and 3" };
        playerRate = r;
        for (const el of playerSlots.values()) applyRate(el);
      },
    };
    imports["pai:os/player"] = playerImpl;
  }

  // Host-mediated external-service access (docs/design/connector.md). Async like net/bucket: request() returns a
  // request-id; the shell routes to the connector's registered backend (MCP server or OAuth HTTP), enforces
  // the allowed tools/ops server-side, and posts back "connector-result" → on-event {source:"connector"}.
  if (caps.connector) {
    imports["pai:os/connector"] = {
      request(connector, op) {
        const c = String(connector),
          o = String(op);
        if (o.length > 65536) return { tag: "err", val: `op too large: ${o.length} > 65536` };
        const id = "con-" + Math.random().toString(36).slice(2, 10);
        post({ type: "connector-op", id, connector: c, op: o });
        return id;
      },
    };
  }

  // Where the device is (docs/device.md). Only the shell can ask the browser; the frame asks the shell and
  // the answer comes back as "location-result" → on-event {source:"location"}.
  if (caps.location) {
    imports["pai:os/location"] = {
      request() {
        const id = "loc-" + Math.random().toString(36).slice(2, 10);
        post({ type: "locate", id });
        return id;
      },
    };
  }

  // Owner-approved context pack (docs/context.md). Synchronous like player: the pack travels in the
  // load payload (d.context), so get() just returns it — no round-trip, no request-id. The pack is a
  // plain string the OWNER reviewed/edited before it was stored; the app treats it as trusted input.
  if (caps.context) {
    imports["pai:os/context"] = {
      get() {
        return String(d.context || "");
      },
    };
  }

  // An app built before the protocol was renamed (2026-12-13) asks for the same interfaces under the old
  // name: offer each one under both. (The orchestrator's runtimes do the same: runtime/capabilities.mjs.)
  for (const k of Object.keys(imports)) if (k.startsWith("pai:os/")) imports[LEGACY_NS + k.slice(6)] ??= imports[k];

  const blobUrl = URL.createObjectURL(new Blob([d.appSource], { type: "text/javascript" }));
  const mod = await import(blobUrl);
  URL.revokeObjectURL(blobUrl);
  let app;
  try {
    app = await mod.instantiate((name) => WebAssembly.compile(d.cores[name]), imports);
  } catch (err) {
    d.cores = d.appSource = d.sdkSource = null;
    // Most commonly: the app imports a pai:os interface it wasn't granted, so
    // its import object is missing (capability denied).
    const m = String((err && err.message) || err).match(/(?:pai|khoa):os\/([a-z-]+)/);
    post({
      type: "launch-error",
      message: m ? say("capDenied").replace("{cap}", m[1]) : String((err && err.message) || err),
    });
    return () => {};
  }
  appRef = app;
  // The app is compiled and running: the bytes it was built from are dead weight from here on (a JS app's
  // engine is ~12MB of wasm), and `d` lives as long as the frame.
  d.cores = d.appSource = d.sdkSource = null;

  try {
    const r = app.init && app.init();
    if (r && typeof r.then === "function") await r;
    // Tell the app HOW it is mounted so it can render a COMPACT view for a widget tile vs the FULL UI for a
    // window. init() takes no args (fixed component ABI), so deliver it as the first event — a widget-aware app
    // handles {source:"env"} and re-renders compact; apps that ignore it keep working (just not widget-optimized).
    if (app.onEvent) {
      try {
        app.onEvent(
          JSON.stringify(
            widgetMode && widgetBox
              ? { source: "env", widget: true, size: widgetBox.name, w: widgetBox.w, h: widgetBox.h }
              : { source: "env", widget: widgetMode },
          ),
        );
      } catch {
        /* best effort: a failure here must not stop what follows */
      }
    }
    post({ type: "launched" });
  } catch (err) {
    post({ type: "launch-error", message: String((err && (err.payload || err.message)) || err) });
    return () => {};
  }

  return (msg) => {
    if (!msg) return;
    if (msg.type === "theme") {
      applyTheme(msg.theme); // OS theme changed → recolor live (no re-render)
    } else if (msg.type === "event") {
      try {
        app.onEvent(msg.event);
      } catch (err) {
        post({ type: "app-error", message: String((err && err.message) || err) });
      }
    } else if (msg.type === "media-url-result" || msg.type === "bucket-url-result" || msg.type === "picture-url-result") {
      const cb = mediaPending.get(msg.id);
      if (cb) {
        mediaPending.delete(msg.id);
        cb(msg.url || null);
      }
    } else if (msg.type === "bucket-result") {
      try {
        app.onEvent(
          JSON.stringify({
            source: "bucket",
            id: msg.id,
            op: msg.op,
            ok: msg.ok ?? false,
            body: msg.body ?? null,
            keys: msg.keys ?? null,
            items: msg.items ?? null,
            key: msg.key ?? null,
            prefix: msg.prefix ?? null,
            error: msg.error ?? null,
          }),
        );
      } catch (err) {
        post({ type: "app-error", message: String((err && err.message) || err) });
      }
    } else if (msg.type === "connector-result") {
      try {
        app.onEvent(
          JSON.stringify({ source: "connector", id: msg.id, ok: msg.ok ?? false, result: msg.result ?? null, error: msg.error ?? null }),
        );
      } catch (err) {
        post({ type: "app-error", message: String((err && err.message) || err) });
      }
    } else if (msg.type === "location-result") {
      try {
        app.onEvent(
          JSON.stringify({
            source: "location",
            id: msg.id,
            ok: msg.ok ?? false,
            lat: msg.lat ?? null,
            lon: msg.lon ?? null,
            accuracy: msg.accuracy ?? null,
            error: msg.error ?? null,
          }),
        );
      } catch (err) {
        post({ type: "app-error", message: String((err && err.message) || err) });
      }
    } else if (msg.type === "data-refresh") {
      dataSnap = Array.isArray(msg.entities) ? msg.entities.slice() : dataSnap;
      try {
        app.onEvent(JSON.stringify({ source: "data", event: "change" }));
      } catch (err) {
        post({ type: "app-error", message: String((err && err.message) || err) });
      }
    } else if (msg.type === "ai-result") {
      try {
        app.onEvent(JSON.stringify({ source: "ai", id: msg.id, text: msg.text || "", error: msg.error || null }));
      } catch (err) {
        post({ type: "app-error", message: String((err && err.message) || err) });
      }
    } else if (msg.type === "net-result") {
      try {
        app.onEvent(
          JSON.stringify({
            source: "net",
            id: msg.id,
            status: msg.status ?? 0,
            body: msg.body || "",
            headers: msg.headers || {},
            error: msg.error || null,
          }),
        );
      } catch (err) {
        post({ type: "app-error", message: String((err && err.message) || err) });
      }
    } else if (msg.type === "file-result") {
      try {
        app.onEvent(
          JSON.stringify({
            source: "files",
            id: msg.id,
            op: msg.op,
            ok: msg.ok ?? false,
            content: msg.content ?? null,
            keys: msg.keys ?? null,
            items: msg.items ?? null,
            key: msg.key ?? null,
            name: msg.name ?? null,
            mime: msg.mime ?? null,
            size: msg.size ?? null,
            error: msg.error ?? null,
          }),
        );
      } catch (err) {
        post({ type: "app-error", message: String((err && err.message) || err) });
      }
    }
  };
}
