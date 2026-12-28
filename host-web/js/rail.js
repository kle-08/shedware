// The rail: the Settings button, creating a workspace, and each workspace's menu (rename, move, delete).
// Part of the shell presentation; split out of app.js verbatim (AUDIT.md Phase 6).
import { t } from "./i18n.js";
import { S } from "./state.js";
import { api } from "./api.js";
import { $, el, toast } from "./dom.js";
import { askConfirm, askText, openSettings } from "./settings.js";
import { wsItemAt } from "./windows.js";
import { glyph } from "./icons.js";

// The Settings control is CORE-owned: a button pinned at the bottom of the left rail. The rail's
// CONTENTS are drawn by the skin (renderRail), so a MutationObserver re-asserts the button whenever a
// skin rebuilds the rail — no skin can drop it (skins may only THEME it via .rail-settings).
const ensureRailSettings = () => {
  const rail = document.querySelector("#rail");
  if (!rail || rail.querySelector(".rail-settings")) return;
  // "+ workspace" sits just above Settings; like it, CORE re-adds it whenever a skin redraws the rail.
  const add = el("button", "rail-add");
  add.type = "button";
  add.title = t("ws.new");
  add.setAttribute("aria-label", t("ws.new"));
  const plus = el("span", "rail-add-plus");
  plus.append(glyph("plus"));
  add.append(plus, el("span", "rail-add-lbl", t("ws.new")));
  add.onclick = newWorkspace;
  const btn = el("button", "rail-settings");
  btn.append(glyph("gear"));
  btn.type = "button";
  btn.title = t("set.title");
  btn.setAttribute("aria-label", t("set.title"));
  btn.onclick = () => openSettings();
  rail.append(add, btn);
};

// Workspaces from the rail: "+" makes one, right-click on a name renames or deletes it. The server does the
// change (one function shared with the assistant's tools) and its shell-change redraws every device.
const wsRequest = async (body) => {
  let r = null;
  try {
    r = await api("/workspace", body);
  } catch (e) {
    r = { ok: false, error: String((e && e.message) || e) };
  }
  if (!r || !r.ok) toast(t("ws.err"), (r && r.error) || "?");
  return r;
};

const newWorkspace = async () => {
  const name = await askText({ title: t("ws.new.title"), placeholder: t("ws.name.ph"), ok: t("ws.create") });
  if (name) await wsRequest({ op: "new", name });
};

const closeWsMenu = () => {
  document.querySelector(".ctx-menu")?.remove();
  document.removeEventListener("pointerdown", wsMenuAway, true);
};

const wsMenuAway = (e) => {
  if (!e.target.closest?.(".ctx-menu")) closeWsMenu();
};

const openWsMenu = (ws, x, y) => {
  closeWsMenu();
  const menu = el("div", "ctx-menu");
  menu.setAttribute("role", "menu");
  const item = (label, cls, fn) => {
    const b = el("button", "ctx-item " + cls, label);
    b.type = "button";
    b.setAttribute("role", "menuitem");
    b.onclick = () => {
      closeWsMenu();
      fn();
    };
    menu.append(b);
  };
  item(t("ws.rename"), "", async () => {
    const to = await askText({ title: `${t("ws.rename")} “${ws.name}”`, value: ws.name, ok: t("ws.rename") });
    if (to && to !== ws.name) await wsRequest({ op: "rename", name: ws.name, to });
  });
  if (S.workspaces.length > 1)
    item(t("ws.delete"), "danger", async () => {
      const n = (ws.panels || []).length;
      if (
        !(await askConfirm({
          title: `${t("ws.delete")} “${ws.name}”?`,
          body: t("ws.delete.body", { n }),
          ok: t("ws.delete"),
          danger: true,
        }))
      )
        return;
      await wsRequest({ op: "delete", name: ws.name });
    });
  document.body.append(menu);
  const r = menu.getBoundingClientRect();
  menu.style.left = Math.max(8, Math.min(window.innerWidth - r.width - 8, x)) + "px";
  menu.style.top = Math.max(8, Math.min(window.innerHeight - r.height - 8, y)) + "px";
  document.addEventListener("pointerdown", wsMenuAway, true);
};

export const observeRail = () => {
  const rail = document.querySelector("#rail");
  if (!rail) return;
  ensureRailSettings();
  try {
    new MutationObserver(() => ensureRailSettings()).observe(rail, { childList: true });
  } catch {
    /* best effort: the browser may refuse this, and nothing depends on it */
  }
  rail.addEventListener("contextmenu", (e) => {
    const hit = wsItemAt(e.clientX, e.clientY);
    if (!hit) return;
    e.preventDefault();
    openWsMenu(hit.ws, e.clientX, e.clientY);
  });
};
