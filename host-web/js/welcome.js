// The first words of a new install: the assistant says what this machine can do, shows the looks that come with
// it, and offers a few ways to begin. Fixed words, no model: they are there at once, cost nothing, and stand
// before a model is set up (js/model-notice.js says what is missing then). Nothing here starts anything: a
// button writes the beginning of a message for the owner to finish and send, or shows more fixed words.
// It is shown while the chat is empty on an install that was made with it (`welcome` in the shell settings,
// storage/entities.mjs); once the owner has said anything, the chat has a history and this is not drawn again.
import { $, el } from "./dom.js";
import { t } from "./i18n.js";
import { bubble, onlyWelcome } from "./chat.js";

/** Put the beginning of a message in the box, for the owner to finish. */
const begin = (/** @type {string} */ text) => {
  const input = /** @type {HTMLTextAreaElement|null} */ ($("#say-input"));
  if (!input) return;
  input.value = text;
  input.dispatchEvent(new Event("input", { bubbles: true })); // the box grows, the send button wakes
  input.focus();
  input.setSelectionRange(text.length, text.length);
};

/**
 * @param {() => Promise<unknown>} showLooks draws the row of looks in the chat (app.js showSkinChoices)
 */
export const showWelcome = (showLooks) => {
  bubble("os", t("welcome.hello")).classList.add("welcome");
  // Read from its first word, while it is all there is: the looks may come late, after the owner has gone on.
  const toTop = () => {
    const thread = $("#may-thread");
    if (thread && onlyWelcome(thread)) thread.scrollTop = 0;
  };
  showLooks().then(toTop, toTop);
  const last = bubble("os", t("welcome.looks"));
  last.classList.add("welcome");
  const row = el("div", "a-btns welcome-btns");
  const app = el("button", "btn secondary", t("welcome.btn.app"));
  const widget = el("button", "btn secondary", t("welcome.btn.widget"));
  const more = el("button", "btn secondary", t("welcome.btn.more"));
  app.onclick = () => begin(t("welcome.begin.app"));
  widget.onclick = () => begin(t("welcome.begin.widget"));
  more.onclick = () => {
    more.disabled = true; // said once
    bubble("os", t("welcome.more")).classList.add("welcome", "welcome-more");
  };
  for (const b of [app, widget, more]) b.type = "button";
  row.append(app, widget, more);
  last.append(row);
  toTop();
};
