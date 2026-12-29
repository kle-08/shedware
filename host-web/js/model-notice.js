// The notice that no model is set up: without one the assistant cannot answer anything. Shown when the shell
// starts and when a message could not be answered for that reason; it goes away by itself once a model is there.
// The orchestrator decides (llm/model-status.ts); this only draws it.
import { api, openChatSettings } from "./api.js";
import { el } from "./dom.js";
import { t } from "./i18n.js";
import { IC, iconBtn, openSettings, smallBtn } from "./settings.js";

const RECHECK_MS = 10000;
/** @type {HTMLElement|null} */
let notice = null;
let timer = 0;

const hide = () => {
  clearInterval(timer);
  notice?.remove();
  notice = null;
};

/** What to do about each reason: a command to run on the machine, or the page of Settings where the key goes. */
const COMMANDS = { "signed-out": "claude auth login", "cli-missing": "npm install -g @anthropic-ai/claude-code" };

const show = (/** @type {string} */ reason) => {
  if (notice?.dataset.reason === reason) return;
  hide();
  const box = el("section", "model-notice");
  box.dataset.reason = reason;
  box.setAttribute("role", "alert");
  const known = ["signed-out", "cli-missing", "no-key"].includes(reason) ? reason : "unknown-provider";
  box.append(el("h2", "model-notice-h", t("nomodel.title")), el("p", null, t("nomodel." + known)));
  const command = COMMANDS[reason];
  if (command) box.append(el("code", null, command));
  const row = el("div", "model-notice-row");
  if (known === "no-key") {
    const keys = smallBtn(t("nomodel.keys"), "primary");
    keys.onclick = () => openSettings("keys");
    row.append(keys);
  }
  const other = smallBtn(t("nomodel.other"));
  other.onclick = () => openChatSettings();
  row.append(other);
  const again = smallBtn(t("nomodel.again"));
  again.onclick = async () => {
    again.disabled = true;
    await checkModel();
    again.disabled = false;
  };
  row.append(again);
  const close = iconBtn(IC.close, t("common.close"), "model-notice-x");
  close.onclick = hide;
  box.append(row, close);
  document.body.append(box);
  notice = box;
  // Set up in a terminal or on another device: this one finds out while it says so.
  timer = window.setInterval(() => {
    if (!document.hidden) checkModel();
  }, RECHECK_MS);
};

/** What the orchestrator said about the model: draw the notice, or take it away. */
export const showModelStatus = (/** @type {{ready?: boolean, reason?: string}|null|undefined} */ s) => {
  if (s?.ready === false) show(String(s.reason));
  else if (s?.ready) hide();
};

export const checkModel = async () => {
  try {
    showModelStatus((await api("/model/status")).model);
  } catch {
    /* the orchestrator is unreachable: what is on screen stays as it is */
  }
};

addEventListener("model-changed", () => checkModel());
