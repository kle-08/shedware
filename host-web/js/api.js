// How the presentation reaches the orchestrator and the kernel: the API call, the kernel aliases, the orchestrator URL.
// Part of the shell presentation; split out of app.js verbatim (AUDIT.md Phase 6).
import { t } from "./i18n.js";
import { OS } from "./kernel.js";
import { $, el, toast } from "./dom.js";

// Infra aliases → kernel. Call sites below stay unchanged.
export const launchApp = OS.launchApp;

export const launchPreview = OS.launchPreview;

export const verifyBundle = OS.verifyBundle;

export const pairDevice = OS.pairDevice;

export const rePairDevice = OS.rePairDevice;

export const ORCH_URL = localStorage.getItem("orchUrl") || `${location.protocol}//${location.hostname}:8790`;

// ---------- API (via kernel) ----------
export const api = OS.api;

// Settings modal (CORE-owned: structure + controls are fixed here so a skin can only THEME it, never
// drop a control). Holds the owner's data + config: MEMORY (what the OS learned about them — user data
// they can view/edit/delete) and MODELS (brain + builder). The master can change these values via chat
// tools too, but the control surface itself lives here.
const modelOpts = () => [
  ["sonnet", t("model.sonnet")],
  ["opus", t("model.opus")],
  ["haiku", t("model.haiku")],
];

// The chat panel's own gear: model picker only (brain + builder). Stays separate from the rail Settings.
/** Show which model answers, on the button under the input that opens the model picker. */
export const showModelName = async (known) => {
  const lbl = $("#may-model-name");
  if (!lbl) return;
  let m = known;
  if (!m) {
    try {
      const r = await api("/settings/models");
      if (r && r.ok) m = r.master;
    } catch {
      /* the orchestrator is unreachable or refused: what is on screen stays as it is */
    }
  }
  m = m || "sonnet";
  lbl.textContent = m.charAt(0).toUpperCase() + m.slice(1);
};

export const openChatSettings = async () => {
  let cur = { master: "sonnet", builder: "sonnet" };
  try {
    const r = await api("/settings/models");
    if (r && r.ok) cur = { master: r.master || "sonnet", builder: r.builder || "sonnet" };
  } catch {
    /* the orchestrator is unreachable or refused: what is on screen stays as it is */
  }
  const ov = el("div", "modal-ov");
  const box = el("div", "modal-box");
  const close = () => ov.remove();
  box.append(el("div", "modal-h", "Model"), el("div", "modal-sub", t("model.sub")));
  const mkSel = (label, value) => {
    const wrap = el("label", "modal-field");
    wrap.append(el("span", "modal-lbl", label));
    const sel = el("select", "modal-sel");
    for (const [v, text] of modelOpts()) {
      const o = document.createElement("option");
      o.value = v;
      o.textContent = text;
      if (v === value) o.selected = true;
      sel.append(o);
    }
    wrap.append(sel);
    box.append(wrap);
    return sel;
  };
  const mSel = mkSel(t("model.master"), cur.master);
  const bSel = mkSel(t("model.builder"), cur.builder);
  const row = el("div", "modal-row");
  const cancel = el("button", "modal-btn ghost", t("common.close"));
  cancel.type = "button";
  cancel.onclick = close;
  const save = el("button", "modal-btn", t("common.save"));
  save.type = "button";
  save.onclick = async () => {
    save.disabled = true;
    save.textContent = "…";
    try {
      const r = await api("/settings/models", { master: mSel.value, builder: bSel.value });
      if (r && r.ok) {
        toast(t("model.saved"), `master=${mSel.value} · builder=${bSel.value}`);
        showModelName(mSel.value);
        close();
      } else {
        save.disabled = false;
        save.textContent = t("common.save");
        toast(t("common.savefail"), (r && r.error) || "?");
      }
    } catch (e) {
      save.disabled = false;
      save.textContent = t("common.save");
      toast(t("common.savefail"), String((e && e.message) || e));
    }
  };
  row.append(cancel, save);
  box.append(row);
  ov.append(box);
  ov.addEventListener("click", (e) => {
    if (e.target === ov) close();
  });
  document.body.append(ov);
};
