// The sheet for one installed app: its versions, reverting, and deleting it (signed by this device).
// Part of the shell presentation; split out of app.js verbatim (AUDIT.md Phase 6).
import { t } from "./i18n.js";
import { OS } from "./kernel.js";
import { ORCH_URL, api, rePairDevice } from "./api.js";
import { fmtTs, sysLine } from "./chat.js";
import { $, el, toast } from "./dom.js";
import { nameOf, renderLauncher } from "./launcher.js";
import { openApp } from "./share-dnd.js";
import { appWins, closeWin } from "./windows.js";

export const findInstalled = async (id) => {
  try {
    const apps = await (await fetch(new URL("../apps/registry.json?v=" + Date.now(), import.meta.url))).json();
    return apps.find((a) => a.id === id);
  } catch {
    return null;
  }
};

// App sheet (opened from the launcher ⋯): the durable home for an app's VERSION history + REVERT (the
// transient build events live in chat and scroll away; this is where "which versions exist / roll back" lives).
// Reuses the existing app icon as the entry point — no new top-level surface. Also folds in Delete.
export const openAppSheet = async (app) => {
  const name = nameOf(app);
  const ov = el("div", "modal-ov");
  const close = () => ov.remove();
  // Its own box: it once borrowed the Settings box's class, which became a two-column grid as tall as the
  // Settings dialog, and the sheet's title, list and buttons were laid out as that grid's cells (AUDIT.md B78).
  const box = el("div", "modal-box sheet-box");
  box.append(el("div", "modal-h", name));
  box.append(el("div", "modal-sub", t("sheet.sub")));
  const list = el("div", "ver-list");
  box.append(list);
  const render = async () => {
    list.replaceChildren(el("div", "data-loading", "…"));
    let data = { current: null, versions: [] };
    try {
      const r = await api("/app/versions?id=" + encodeURIComponent(app.id));
      if (r && r.ok) data = r;
    } catch {
      /* the orchestrator is unreachable or refused: what is on screen stays as it is */
    }
    list.replaceChildren();
    if (!data.versions.length) {
      list.append(el("div", "mem-empty", t("sheet.empty")));
      return;
    }
    for (const v of data.versions) {
      const isCur = v.version === data.current;
      const row = el("div", "ver-row" + (isCur ? " current" : ""));
      const txt = el("div", "ver-txt");
      txt.append(el("div", "ver-num", "v" + v.version + (isCur ? t("sheet.current") : "")));
      txt.append(el("div", "ver-meta", (v.signed_by === "owner" ? t("sheet.signed") : "") + (fmtTs(v.created_at) || "")));
      row.append(txt);
      if (!isCur) {
        const rev = el("button", "set-btn", t("sheet.revert"));
        rev.type = "button";
        rev.onclick = async () => {
          rev.disabled = true;
          rev.textContent = "…";
          const r = await api("/app/revert", { app_id: app.id, to_version: v.version });
          if (r && r.ok) {
            toast(t("sheet.reverted"), "v" + r.version);
            render();
            const m = await findInstalled(app.id);
            if (m && appWins.has(app.id)) openApp(m, `rev-${Date.now()}`);
          } else {
            rev.disabled = false;
            rev.textContent = t("sheet.revert");
            toast(t("common.error"), (r && r.error) || "?");
          }
        };
        row.append(rev);
      }
      list.append(row);
    }
  };
  await render();
  const foot = el("div", "modal-row");
  const delBtn = el("button", "modal-btn danger", t("sheet.delete"));
  delBtn.type = "button";
  delBtn.onclick = async () => {
    close();
    await deleteAppFromUi(app);
  };
  const closeBtn = el("button", "modal-btn", t("common.close"));
  closeBtn.type = "button";
  closeBtn.onclick = close;
  foot.append(delBtn, closeBtn);
  box.append(foot);
  ov.append(box);
  ov.addEventListener("click", (e) => {
    if (e.target === ov) close();
  });
  document.body.append(ov);
};

// Delete an app straight from the launcher: owner-confirm (kernel modal → device signature) then /delete.
const deleteAppFromUi = async (app) => {
  const name = nameOf(app);
  const sig = await OS.confirm(t("sheet.delete"), t("del.app.body", { name }), `delete:${app.id}`);
  if (!sig) return; // cancelled
  try {
    const r = await api("/delete", { app_id: app.id, signature: sig });
    if (r.ok) {
      const w = appWins.get(app.id);
      if (w) closeWin(w);
      toast(t("common.deleted"), name);
      renderLauncher();
    } else toast(t("del.fail"), r.error || "");
  } catch (e) {
    toast(t("del.fail"), String(e));
  }
};

const postDelete = async (appId) => api("/delete", { app_id: appId, signature: await OS.sign(`delete:${appId}`) });

/**
 * A request on one deleted app in the trash (its entry, `<id>@<time>`), signed by this device over `message`
 * (restore:<entry>, delete-for-good:<entry>). `signature` is the one the owner's confirmation in the kernel's dialog
 * made; only when the device must pair again does it sign anew.
 */
export const trashRequest = async (path, entry, message, signature) => {
  let r = await api(path, { entry, signature });
  if (!r.ok && /device signature/i.test(r.error || "")) {
    await rePairDevice(ORCH_URL);
    r = await api(path, { entry, signature: await OS.sign(message) });
  }
  return r;
};

/**
 * Bring a deleted app back from the trash, from the assistant's card: the owner confirms in the kernel's dialog,
 * which signs restore:<entry> (a press the page's own code cannot make).
 */
export const doRestore = async (entry, name) => {
  const message = `restore:${entry}`;
  const sig = await OS.confirm(t("trash.restore.title", { name }), t("trash.restore.body"), message);
  if (!sig) return; // cancelled
  try {
    const r = await trashRequest("/trash/restore", entry, message, sig);
    if (r.ok) sysLine(t("trash.restored", { name: r.name || name }), "good");
    else sysLine(t("trash.fail", { err: r.error || "" }), "error");
  } catch (e) {
    sysLine(t("trash.fail", { err: e }), "error");
  }
};

export const doDelete = async (appId) => {
  try {
    let r = await postDelete(appId);
    if (!r.ok && /device signature/i.test(r.error || "")) {
      await rePairDevice(ORCH_URL);
      r = await postDelete(appId);
    }
    if (r.ok) {
      const w = appWins.get(appId);
      if (w) closeWin(w);
      sysLine(t("del.done"), "good");
    } else sysLine(t("del.fail.line", { err: r.error || "" }), "error");
  } catch (e) {
    sysLine(t("del.fail.line", { err: e }), "error");
  }
};
