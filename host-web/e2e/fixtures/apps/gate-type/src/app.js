// Fixture app written in JavaScript, for the test of typing (host-web/e2e/ime-input-test.mjs): a field the app
// listens to at each keystroke and draws again, as a search box or an editor with a preview does. A text that
// ends with "!" is cleared by the app; one that holds "q" puts the field inside another box (the tree changes
// shape around it). Static, English.
import { present } from "pai:os/view@0.1.0";

let text = "";

const render = () => {
  const field = { t: "input", a: { name: "f", value: text, placeholder: "Type here" }, x: { input: "typed" } };
  present(
    JSON.stringify({
      style: ".wrap{font-family:system-ui,sans-serif;padding:16px}",
      root: {
        t: "div",
        c: "wrap",
        ch: [
          { t: "div", c: "h", txt: "Gate Type" },
          text.includes("q") ? { t: "section", c: "boxed", ch: [field] } : field,
          { t: "button", c: "clear", txt: "Clear", x: { click: "clear" } },
          { t: "div", c: "echo", txt: "Echo: " + text },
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
  if (e.action === "typed") text = String((e.values && e.values.f) ?? "");
  if (e.action === "clear" || text.endsWith("!")) text = "";
  render();
}
