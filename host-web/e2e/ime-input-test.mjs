// Typing with an input method in a field the app listens to (issue #204). Such an app draws again at each
// keystroke, and the redraw replaced the field being typed in: a composition (Vietnamese Telex, a phone keyboard)
// was cut off at every letter, and "tiếng" came out as "ttitietiê…". The field that has the keys now stays the
// same element across a redraw. A throwaway box with a fixture app (gate-type). Needs Chrome.
//   node host-web/e2e/ime-input-test.mjs
import { ISO_ENV } from "./iso.mjs";
import { launchBrowser, SHELL_ENV, SHELL_HOST } from "./browser.mjs";
import { createProbeGuard } from "./probe-guard.mjs";
import { installFixtureWidgets, FIXTURE_TYPE_APP } from "./fixture-widgets.mjs";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const HOST_WEB = fileURLToPath(new URL("..", import.meta.url));
let pass = 0,
  fail = 0;
const ok = (c, m, extra = "") => {
  console.log(`${c ? "ok  " : "FAIL"}  ${m}${c || !extra ? "" : "  — " + extra}`);
  c ? pass++ : fail++;
};

let server, browser;
try {
  await installFixtureWidgets({ type: true });
  server = spawn("node", ["serve.mjs", "0"], { cwd: HOST_WEB, env: { ...process.env, ...ISO_ENV, ...SHELL_ENV } });
  const port = await new Promise((res, rej) => {
    const t = setTimeout(() => rej(new Error("server timeout")), 15000);
    server.stdout.on("data", (d) => {
      const m = String(d).match(/serving at http:\/\/[^:]+:(\d+)/);
      if (m) (clearTimeout(t), res(m[1]));
    });
  });
  browser = await launchBrowser();
  const ctx = await browser.newContext({ viewport: { width: 1100, height: 820 }, serviceWorkers: "block" });
  await ctx.route("**/*", createProbeGuard({ fixtures: {}, blank: true }));
  const page = await ctx.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(`http://${SHELL_HOST}:${port}`, { waitUntil: "load" });
  await page.waitForFunction(() => typeof window.__openAppById === "function", { timeout: 20000 });
  await page.evaluate((id) => window.__openAppById(id, { capture: true }), FIXTURE_TYPE_APP.id);
  const frame = page.frameLocator(".app-pane iframe.app-frame");
  const input = frame.locator("input[name=f]");
  const echo = frame.locator(".echo");
  await input.waitFor({ timeout: 20000 });
  await input.click();
  // The app's frame may be a process of its own: an input method's commands go to the frame that has the keys.
  const inner = await (await page.locator(".app-pane iframe.app-frame").elementHandle()).contentFrame();
  const cdp = await ctx.newCDPSession(inner).catch(() => ctx.newCDPSession(page));
  /** Type one word as an input method does: each step of the composition, then the finished word. */
  const compose = async (steps) => {
    for (const s of steps) {
      await cdp.send("Input.imeSetComposition", { text: s, selectionStart: s.length, selectionEnd: s.length });
      await page.waitForTimeout(80);
    }
    await cdp.send("Input.insertText", { text: steps.at(-1) });
    await page.waitForTimeout(200);
  };
  /** What the app says it holds (the page's text has no space at its end). */
  const said = async () => (await echo.innerText()).replace(/^Echo:\s?/, "");
  const settle = async (want) => {
    for (let i = 0; i < 40 && (await said()) !== want; i++) await page.waitForTimeout(50);
    return { field: await input.inputValue(), echo: await said() };
  };

  // The same element all along: marked now, looked for after the redraws.
  await input.evaluate((el) => (el.__mark = "first"));
  await compose(["t", "ti", "tie", "tiê", "tiế", "tiến", "tiếng"]);
  let got = await settle("tiếng");
  ok(got.field === "tiếng" && got.echo === "tiếng", 'a composed word comes out once ("tiếng", not "ttitietiê…")', JSON.stringify(got));
  await page.keyboard.type(" ");
  await compose(["v", "vi", "vie", "viê", "việ", "việt"]);
  got = await settle("tiếng việt");
  ok(got.field === "tiếng việt" && got.echo === "tiếng việt", "and a second word after a space", JSON.stringify(got));
  ok(
    (await input.evaluate((el) => el.__mark === "first" && document.activeElement === el)) === true,
    "the field is the same element after every redraw, and still has the keys",
  );

  // Plain keys, one redraw each.
  await page.keyboard.type(" ok");
  got = await settle("tiếng việt ok");
  ok(got.field === "tiếng việt ok", "plain typing goes on in the same field", JSON.stringify(got));

  // The app changes what the field holds (it clears a text that ends with "!"): the kept field shows it.
  await page.keyboard.type("!");
  got = await settle("");
  ok(got.field === "" && got.echo === "", "a value the app changed is shown in the kept field", JSON.stringify(got));

  // The tree changes shape around the field in the middle of a composition ("q" puts it in another box): that
  // redraw waits for the composition's end, so the word still comes out once.
  await compose(["x", "xq", "xqu", "xquy"]);
  got = await settle("xquy");
  ok(
    got.field === "xquy" && got.echo === "xquy",
    "a redraw that moves the field waits for the end of the composition",
    JSON.stringify(got),
  );
  ok(
    (await frame.locator("section.boxed input[name=f]").count()) === 1 &&
      (await frame.locator("section.boxed input[name=f]").evaluate((el) => document.activeElement === el)),
    "then the field is in its new place, with the keys",
  );

  // A press on a button (the field loses the keys) still works: the page is rebuilt as before.
  await frame.getByText("Clear", { exact: true }).click();
  await page.waitForTimeout(300);
  ok((await frame.locator("input[name=f]").inputValue()) === "" && (await said()) === "", "the app's own Clear button empties it");

  // A text the app clears in the middle of a composition (the "!" comes inside it): written at its end.
  await frame.locator("input[name=f]").click();
  await compose(["a", "a!"]);
  got = await settle("");
  ok(got.field === "" && got.echo === "", "a value the app set during a composition is shown once it ends", JSON.stringify(got));

  // Another key on the field's box is another node: the page is rebuilt, and the field has the keys and its text.
  await frame.locator("input[name=f]").evaluate((el) => (el.__mark = "second"));
  await page.keyboard.type("ab#");
  got = await settle("ab#");
  ok(
    got.field === "ab#" && (await frame.locator("input[name=f]").evaluate((el) => el.__mark !== "second" && document.activeElement === el)),
    "a box given another key is built again, the field in it too",
    JSON.stringify(got),
  );

  // A field the app never says back (its tree always names it empty): a redraw empties it, as a rebuild did.
  const todo = frame.locator("input[name=todo]");
  await todo.click();
  await page.keyboard.type("milk");
  await page.keyboard.press("Enter");
  for (let i = 0; i < 40 && (await frame.locator(".items").innerText()) !== "Items: milk"; i++) await page.waitForTimeout(50);
  ok(
    (await frame.locator(".items").innerText()) === "Items: milk" && (await todo.inputValue()) === "",
    "a field the app empties after a submit is emptied, though it kept the keys",
    JSON.stringify({ items: await frame.locator(".items").innerText(), field: await todo.inputValue() }),
  );

  // A field the app writes back in another form: the caret stays where the owner put it.
  const codeField = frame.locator("input[name=code]");
  await codeField.click();
  await page.keyboard.type("abcd");
  await page.keyboard.press("ArrowLeft");
  await page.keyboard.press("ArrowLeft");
  await page.keyboard.type("xy");
  await page.waitForTimeout(300);
  ok((await codeField.inputValue()) === "ABXYCD", "the caret stays in place when the app rewrites the text", await codeField.inputValue());

  // A field heard at each keystroke AND on `change`: `input` at each letter, `change` once, when the owner is done
  // with it, as in any page. (Rebuilt at each letter, the field sent `change` at most of them, as the browser
  // found an edited field taken off the page: 3 for 4 letters, and none on leaving.)
  const both = frame.locator("input[name=both]");
  await both.click();
  await page.keyboard.type("eggs", { delay: 40 });
  await page.waitForTimeout(300);
  ok(
    (await frame.locator(".adds").innerText()) === "Adds: 0",
    "no `change` comes while the owner types",
    await frame.locator(".adds").innerText(),
  );
  await frame.getByText("Add it", { exact: true }).click();
  await page.waitForTimeout(400);
  // The page's box played its movement when it came, and was kept through the redraws since: the rebuild this
  // press makes (the page holds the same kinds of things) does not play it again.
  ok(
    (await inner.evaluate(
      () => document.getAnimations().filter((a) => a.animationName === "enter" && a.playState === "running").length,
    )) === 0,
    "a movement a kept box has played is not played again at the next rebuild",
  );

  ok(
    (await frame.locator(".adds").innerText()) === "Adds: 2",
    "leaving the field for its button sends one `change`, and the press its own action",
    await frame.locator(".adds").innerText(),
  );

  // A field whose `input` action draws nothing anew is edited, not redrawn: its `change` reaches the app.
  const msg = frame.locator("input[name=msg]");
  await msg.click();
  await page.keyboard.type("hello");
  await page.keyboard.press("Enter");
  for (let i = 0; i < 40 && (await frame.locator(".sent").innerText()) !== "Sent: hello"; i++) await page.waitForTimeout(50);
  ok(
    (await frame.locator(".sent").innerText()) === "Sent: hello",
    "a field that was not redrawn since its edit still sends `change`",
    await frame.locator(".sent").innerText(),
  );

  // A box around such a field hears the field's `change` as it bubbles: none while typing, one on leaving.
  const inbox = frame.locator("input[name=inbox]");
  await inbox.click();
  await page.keyboard.type("ab", { delay: 40 });
  await page.waitForTimeout(300);
  const whileTyping = await frame.locator(".boxchanges").innerText();
  await msg.click(); // the field loses the keys
  await page.waitForTimeout(400);
  ok(
    whileTyping === "Box changes: 0" && (await frame.locator(".boxchanges").innerText()) === "Box changes: 1",
    "a box around such a field hears one `change`, when the owner leaves the field",
    whileTyping + " / " + (await frame.locator(".boxchanges").innerText()),
  );

  // Enter while the keyboard still holds its word open (a phone keyboard's Enter key): the app adds the item and
  // empties the field, and the field is emptied, not left for the composition's end.
  await todo.click();
  for (const step of ["m", "mi", "mil", "milk"])
    await cdp.send("Input.imeSetComposition", { text: step, selectionStart: step.length, selectionEnd: step.length });
  await page.keyboard.press("Enter");
  for (let i = 0; i < 40 && !(await frame.locator(".items").innerText()).endsWith("milk, milk"); i++) await page.waitForTimeout(50);
  ok(
    (await frame.locator(".items").innerText()) === "Items: milk, milk" && (await todo.inputValue()) === "",
    "Enter with a word still open: the item is added and the field emptied",
    JSON.stringify({ items: await frame.locator(".items").innerText(), field: await todo.inputValue() }),
  );

  // A movement the app takes away and gives again on a keyed box around the field plays again.
  const shaking = () =>
    inner.evaluate(() => document.getAnimations().filter((x) => x.animationName === "shake" && x.playState === "running").length);
  await codeField.click();
  await page.keyboard.press("End");
  await page.keyboard.type("?");
  await page.waitForTimeout(150);
  const firstShake = await shaking();
  await page.waitForTimeout(1300);
  await page.keyboard.type("b");
  await page.waitForTimeout(150);
  await page.keyboard.type("?");
  await page.waitForTimeout(150);
  ok(
    firstShake === 1 && (await shaking()) === 1,
    "a movement taken away and given again plays again on a kept box",
    `${firstShake} then ${await shaking()}`,
  );

  // Leaving a field with the keyboard: its `change` reaches the app, and the keys arrive at the next control.
  await both.click();
  await page.keyboard.type("x");
  const addsBefore = await frame.locator(".adds").innerText();
  await page.keyboard.press("Tab");
  await page.waitForTimeout(700);
  ok(
    (await frame.locator(".adds").innerText()) !== addsBefore &&
      (await inner.evaluate(() => (document.activeElement && document.activeElement.className) || "")) === "add2",
    "a Tab out of the field sends its `change`, and the next control has the keys after the redraw",
    await inner.evaluate(() => document.activeElement && document.activeElement.tagName + "." + document.activeElement.className),
  );
  ok(errors.length === 0, "no JavaScript error in the shell", errors.join(" | "));
} catch (e) {
  ok(false, "exception", String(e).split("\n")[0]);
} finally {
  await browser?.close();
  server?.kill();
}
console.log(`\n${pass}/${pass + fail} checks passed`);
process.exit(fail ? 1 : 0);
