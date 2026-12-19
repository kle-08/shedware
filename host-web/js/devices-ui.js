// Settings → Devices: the browsers that are paired with this OS, the code a new one needs, and removing one.
// Part of the shell presentation (AUDIT.md: access). Removing is signed by this device (kernel confirm).
import { OS } from "./kernel.js";
import { t } from "./i18n.js";
import { el, toast } from "./dom.js";
import { api } from "./api.js";
import { setGroup, setHead, setRow, smallBtn } from "./settings.js";
import { S } from "./state.js";

/**
 * The code a new device must type. The orchestrator gives it only against this device's signature, made in
 * the kernel's dialog on the owner's click: a session alone is not enough to add a device.
 * @param {string} [detail] what the dialog says (a device that asks is named in it)
 * @returns {Promise<string|null>} the code, or null when the owner cancelled or it could not be had
 */
export const revealPairingCode = async (detail = t("dev.code.body")) => {
  const sig = await OS.confirm(t("dev.code.title"), detail, "pair-code");
  if (!sig) return null;
  let r = null;
  try {
    r = await api("/devices/code", { signature: sig });
  } catch {
    /* the orchestrator is unreachable or refused */
  }
  if (!r || !r.ok || !r.code) {
    toast(t("common.error"), (r && r.error) || "");
    return null;
  }
  return String(r.code);
};

export const renderDevices = async (container) => {
  const body = el("div", "set-body");
  container.replaceChildren(setHead(t("set.tab.devices"), t("dev.sub")), body);
  let r = null;
  try {
    r = await api("/devices");
  } catch {
    /* the orchestrator is unreachable or refused: what is on screen stays as it is */
  }
  if (!r || !r.ok) {
    body.append(el("div", "set-empty", t("common.error")));
    return;
  }
  // The code a new device must type: shown on request (revealPairingCode). It works once; the orchestrator
  // makes a new one after each use.
  const pair = setGroup(t("dev.pair"));
  const code = el("div", "dev-code", "");
  code.id = "dev-code";
  code.style.cssText = "font:700 1.5rem ui-monospace,monospace;letter-spacing:0.14em;user-select:all;padding:6px 0";
  code.hidden = true;
  const show = smallBtn(t("dev.code.show"));
  show.id = "dev-code-show";
  show.onclick = async () => {
    const got = await revealPairingCode();
    if (!got) return;
    code.textContent = got;
    code.hidden = false;
    show.hidden = true;
  };
  const codeRow = setRow(t("dev.pair.code"), t("dev.pair.how"));
  codeRow.side.append(code, show);
  pair.card.append(codeRow.row);
  body.append(pair.wrap);

  const list = setGroup(t("dev.list"));
  const when = (iso) => (iso ? new Date(iso).toLocaleDateString(S.shell.lang === "en" ? "en-US" : "vi-VN") : "");
  for (const d of r.devices || []) {
    const name = `${d.label || t("dev.unnamed")}${d.current ? t("dev.this") : ""}`;
    const rm = smallBtn(t("dev.remove"));
    rm.disabled = (r.devices || []).length < 2;
    rm.onclick = async () => {
      const sig = await OS.confirm(t("dev.remove.title"), t("dev.remove.body", { name: d.label || d.id }), `device-remove:${d.id}`, true);
      if (!sig) return;
      let res = null;
      try {
        res = await api("/devices/remove", { id: d.id, signature: sig });
      } catch {
        /* the orchestrator is unreachable or refused: what is on screen stays as it is */
      }
      if (!res || !res.ok) toast(t("common.error"), (res && res.error) || "");
      if (d.current && res && res.ok) location.reload();
      else renderDevices(container);
    };
    const row = setRow(name, [d.id, when(d.added)].filter(Boolean).join(" · "));
    row.side.append(rm);
    row.row.dataset.device = d.id;
    list.card.append(row.row);
  }
  body.append(list.wrap);
};
