// Fixture app written in JavaScript, for the test of typing (host-web/e2e/ime-input-test.mjs). Its fields are the
// kinds an app makes:
//   f     heard at each keystroke and drawn again, as a search box or an editor with a preview. A text that ends
//         with "!" is cleared by the app; one that holds "q" puts the field inside another box (the tree changes
//         shape around it); one that ends with "#" gives its box another key (another node).
//   todo  never said back: the tree always names it empty, and a `change` adds the item.
//   code  written back in capitals at each keystroke, in a card with a key that shakes while the code ends with "?".
//   both  heard at each keystroke AND on `change`, with an Add button beside it.
//   msg   heard at each keystroke by an action that changes nothing (no new tree), and sent on `change`.
//   inbox heard at each keystroke, inside a box that hears `change`.
// The page's box plays a movement once, when it comes (1.5 s).
// Static, English.
import { present } from "pai:os/view@0.1.0";

let text = "";
let boxKey = 0;
let items = [];
let code = "";
let draft = "";
let adds = 0;
let sent = "";
let inbox = "";
let boxChanges = 0;

const render = () => {
  const field = { t: "input", a: { name: "f", value: text, placeholder: "Type here" }, x: { input: "typed" } };
  present(
    JSON.stringify({
      style:
        ".wrap{font-family:system-ui,sans-serif;padding:16px;animation:enter 1.5s linear 1}" +
        "@keyframes enter{from{opacity:.4}to{opacity:1}}" +
        ".shake{animation:shake 1s linear 1}@keyframes shake{from{margin-left:6px}to{margin-left:0}}",
      root: {
        t: "div",
        c: "wrap",
        ch: [
          { t: "div", c: "h", txt: "Gate Type" },
          text.includes("q") ? { t: "section", c: "boxed", ch: [field] } : { t: "div", c: "plain", k: "box" + boxKey, ch: [field] },
          { t: "button", c: "clear", txt: "Clear", x: { click: "clear" } },
          { t: "div", c: "echo", txt: "Echo: " + text },
          { t: "input", a: { name: "todo", value: "", placeholder: "Add an item" }, x: { change: "add" } },
          { t: "div", c: "items", txt: "Items: " + items.join(", ") },
          {
            t: "div",
            k: "card",
            c: code.endsWith("?") ? "card shake" : "card",
            ch: [{ t: "input", a: { name: "code", value: code, placeholder: "A code" }, x: { input: "coded" } }],
          },
          { t: "input", a: { name: "both", value: draft, placeholder: "Heard twice" }, x: { input: "draft", change: "add2" } },
          { t: "button", c: "add2", txt: "Add it", x: { click: "add2" } },
          { t: "div", c: "adds", txt: "Adds: " + adds },
          { t: "input", a: { name: "msg", value: "", placeholder: "A message" }, x: { input: "noop", change: "send" } },
          { t: "div", c: "sent", txt: "Sent: " + sent },
          {
            t: "div",
            c: "inbox",
            x: { change: "boxChanged" },
            ch: [{ t: "input", a: { name: "inbox", value: inbox, placeholder: "In a box" }, x: { input: "inboxed" } }],
          },
          { t: "div", c: "boxchanges", txt: "Box changes: " + boxChanges },
        ],
      },
    }),
  );
};

export function init() {
  render();
}

export function onEvent(eventJson) {
  let e;
  try {
    e = JSON.parse(eventJson);
  } catch {
    return; // not JSON: nothing to do
  }
  const v = e.values || {};
  if (e.action === "typed") text = String(v.f ?? "");
  if (e.action === "clear" || text.endsWith("!")) text = "";
  if (text.endsWith("#")) boxKey++;
  if (e.action === "add" && String(v.todo || "").trim()) items.push(String(v.todo).trim());
  if (e.action === "coded") code = String(v.code ?? "").toUpperCase();
  if (e.action === "draft") draft = String(v.both ?? "");
  if (e.action === "add2") adds++;
  if (e.action === "send") sent = String(v.msg ?? "");
  if (e.action === "inboxed") inbox = String(v.inbox ?? "");
  if (e.action === "boxChanged") boxChanges++;
  if (e.action === "noop") return; // nothing changed: no new tree
  render();
}
