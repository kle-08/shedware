// The app launcher.
// Part of the shell presentation; split out of app.js verbatim (AUDIT.md Phase 6).
import { t } from "./i18n.js";
import { S } from "./state.js";
import { openAppSheet } from "./app-sheet.js";
import { $, el } from "./dom.js";
import { api, ORCH_URL } from "./api.js";
import { openAppById } from "./tasks-ui.js";

// ---------- app launcher ----------
// Where installed apps actually appear: a grid read from the app registry. Tap to
// open. (Before this, an app could only be opened by asking Máy by name.)
// The installed, launchable apps (registry minus widgets): hides apps flagged widget-only AND any app
// currently pinned as a home-screen tile (panel source.app) — the pin check catches stale/missing
// `widget` flags (older builds). Shared by the launcher sheet AND the home-screen app dock.
export const installedApps = async () => {
  let apps = [];
  try {
    apps = await (await fetch(new URL("../apps/registry.json?v=" + Date.now(), import.meta.url))).json();
  } catch {
    /* offline */
  }
  // `label` is the ready-to-display name as a plain STRING (name is a {vi,en} object a skin can get wrong
  // — a generated skin showed the id "thu-vien-anh" because it only read string fields). Keep `name` too.
  // Expose the SVG as `iconSvg`, NOT `icon`: a skin that renders a text glyph by scanning ["icon",…]
  // would otherwise print the raw "<svg…>" markup. Icons must go through core.appIconEl (which reads iconSvg).
  // Hide ONLY dedicated widget-only apps (a.widget). A FULL app that is ALSO pinned as a home widget stays in
  // the launcher — else the only way to open its full view is the widget tile, and it looks like the app vanished.
  // `iconPicture`: the address of the app's picture icon, when the image model drew one (appIconEl lays it
  // over the line icon). The orchestrator answers with a path; the picture is on its origin.
  const pics = apps.length ? await iconPictures() : {};
  return apps
    .filter((a) => !a.widget)
    .sort((x, y) => (nameOf(x) > nameOf(y) ? 1 : -1))
    .map((a) => {
      const { icon, ...rest } = a;
      const pic = typeof pics[a.id] === "string" && pics[a.id].startsWith("/app-picture/") ? ORCH_URL + pics[a.id] : "";
      return { ...rest, label: nameOf(a), iconSvg: icon, ...(pic ? { iconPicture: pic } : {}) };
    });
};

export const renderLauncher = async () => {
  const grid = $("#launcher-grid");
  grid.replaceChildren(el("div", "launcher-empty", t("common.loading")));
  const apps = await installedApps();
  grid.replaceChildren();
  if (!apps.length) {
    grid.append(el("div", "launcher-empty", t("launcher.empty")));
    return;
  }
  for (const a of apps) {
    const name = nameOf(a);
    const card = el("button", "app-card");
    card.title = name;
    card.dataset.id = a.id;
    const more = el("span", "app-del", "⋯"); // one secondary affordance → app sheet (versions/revert + delete)
    more.title = t("launcher.more");
    more.setAttribute("role", "button");
    more.onclick = (e) => {
      e.stopPropagation();
      e.preventDefault();
      openAppSheet(a);
    };
    card.append(appIconEl(a), el("span", "app-name", name), more);
    card.onclick = () => {
      closeLauncher();
      openAppById(a.id);
    };
    grid.append(card);
  }
};

// App display name follows the OS language (shell.lang): prefer that language, fall back to the other.
export const nameOf = (a) => (S.shell.lang === "en" ? a.name?.en || a.name?.vi : a.name?.vi || a.name?.en) || a.id;

// App icon: a sanitized inline SVG (from the app manifest `icon`) rendered in the TRUSTED shell, or a
// clean monogram fallback tinted by a per-app hue. The SVG is allowlist-REBUILT (no script/on*/foreign
// nodes survive) because it paints at the owner origin. Shared by the launcher AND skins (core.appIconEl).
const SVG_ICON_TAGS = new Set(["svg", "g", "path", "circle", "ellipse", "rect", "line", "polyline", "polygon"]);

const SVG_ICON_ATTRS = new Set([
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
  "stroke-dasharray",
  "transform",
  "opacity",
  "fill-rule",
  "clip-rule",
]);

const sanitizeSvgIcon = (markup) => {
  try {
    const doc = new DOMParser().parseFromString(String(markup), "image/svg+xml");
    if (doc.querySelector("parsererror")) return null;
    const root = doc.documentElement;
    if (!root || root.tagName.toLowerCase() !== "svg") return null;
    const NS = "http://www.w3.org/2000/svg";
    const build = (node) => {
      const tag = node.tagName.toLowerCase();
      if (!SVG_ICON_TAGS.has(tag)) return null;
      const e = document.createElementNS(NS, tag);
      for (const a of node.attributes) {
        const n = a.name.toLowerCase();
        if (!n.startsWith("on") && SVG_ICON_ATTRS.has(n)) e.setAttribute(a.name, a.value);
      }
      for (const c of node.children) {
        const ce = build(c);
        if (ce) e.append(ce);
      }
      return e;
    };
    const svg = build(root);
    if (!svg || !svg.children.length) return null;
    svg.setAttribute("viewBox", root.getAttribute("viewBox") || "0 0 24 24");
    svg.removeAttribute("width");
    svg.removeAttribute("height"); // size via CSS
    return svg;
  } catch {
    return null;
  }
};

const iconHue = (id) => {
  let h = 0;
  for (const c of String(id)) h = (h * 31 + c.charCodeAt(0)) % 360;
  return h;
};

export const appIconEl = (app) => {
  const wrap = el("span", "app-ic");
  wrap.style.setProperty("--ic-hue", String(iconHue(app?.id || "")));
  const raw = app && (app.iconSvg || app.icon);
  const svg = typeof raw === "string" && /<svg[\s>]/i.test(raw) ? sanitizeSvgIcon(raw) : null;
  if (svg) {
    wrap.classList.add("has-svg");
    wrap.append(svg);
  } else wrap.textContent = (nameOf(app).trim()[0] || "?").toUpperCase();
  // A picture icon (the image model drew it; files/app-pictures.ts) lies over the line icon or the letter,
  // which stay underneath: a picture that does not load is taken away and they show as before.
  if (app && typeof app.iconPicture === "string" && app.iconPicture) {
    const img = document.createElement("img");
    img.className = "app-ic-pic";
    img.alt = "";
    img.decoding = "async";
    img.draggable = false;
    img.addEventListener("load", () => wrap.classList.add("has-pic"));
    img.addEventListener("error", () => img.remove());
    img.src = app.iconPicture;
    wrap.append(img);
  }
  return wrap;
};

/** The addresses of the installed apps' picture icons, by app id; none when the orchestrator does not answer. */
const iconPictures = async () => {
  try {
    const r = await api("/app-icon-urls", {});
    return r && r.ok && r.icons && typeof r.icons === "object" ? r.icons : {};
  } catch {
    return {};
  }
};

const openLauncher = () => {
  $("#launcher").hidden = false;
  renderLauncher();
};

export const closeLauncher = () => {
  $("#launcher").hidden = true;
};

export const toggleLauncher = () => ($("#launcher").hidden ? openLauncher() : closeLauncher());
