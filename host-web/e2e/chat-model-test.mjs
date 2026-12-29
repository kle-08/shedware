// The first tab of the chat's model picker (js/chat-model.js): choosing another provider, trying it, saving it with the
// device's signature. A throwaway box and a stand-in provider.   Needs Chrome.   node host-web/e2e/chat-model-test.mjs
import { ISO_ENV } from "./iso.mjs";
import { launchBrowser } from "./browser.mjs";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const HOST_WEB = fileURLToPath(new URL("..", import.meta.url));
const ORCH = fileURLToPath(new URL("../../orchestrator", import.meta.url));
const NODE_PREFIX = process.execPath.replace(/\/bin\/node$/, "");
const WEB_PORT = 8857,
  ORCH_PORT = 8858;
const DIR = mkdtempSync(join(tmpdir(), "pai-chat-model-"));
const VAULT = join(ISO_ENV.PAI_KEY_DIR, "secrets.json");

let pass = 0,
  fail = 0;
const ok = (c, m, extra = "") => {
  console.log(`${c ? "ok  " : "FAIL"}  ${m}${c || !extra ? "" : "  — " + extra}`);
  c ? pass++ : fail++;
};
const settings = async () => (await fetch(`http://localhost:${ORCH_PORT}/settings/provider`)).json();

// A provider that can call tools and see nothing.
const provider = createServer(async (req, res) => {
  let body = "";
  for await (const c of req) body += c;
  const send = (code, o) => (res.writeHead(code, { "content-type": "application/json" }), res.end(JSON.stringify(o)));
  if (req.headers.authorization !== "Bearer sk-typed") return send(401, { error: { message: "no such key" } });
  if (req.url.endsWith("/models")) return send(200, { data: [{ id: "vendor/big-model" }, { id: "vendor/small" }] });
  if (body.includes("image_url")) return send(400, { error: { message: "no pictures" } });
  const message = body.includes('"tools"')
    ? { content: null, tool_calls: [{ id: "1", type: "function", function: { name: "note", arguments: '{"word":"blue"}' } }] }
    : { content: "ready" };
  send(200, { choices: [{ message, finish_reason: "stop" }] });
});
await new Promise((done) => provider.listen(0, "127.0.0.1", done));
const ADDRESS = `http://127.0.0.1:${provider.address().port}/v1`;
const SHOTS = process.env.SHOTS; // a folder: pictures of the picker are kept there

let orch, web, browser;
try {
  mkdirSync(ISO_ENV.PAI_KEY_DIR, { recursive: true });
  writeFileSync(VAULT, "{}");
  orch = spawn(`${NODE_PREFIX}/bin/node`, ["run.mjs"], {
    cwd: ORCH,
    env: {
      ...process.env,
      ...ISO_ENV,
      PORT: String(ORCH_PORT),
      PAI_DB: join(DIR, "t.db"),
      PAI_NO_SERVICES: "1",
      PAI_DEVICE_PUB: join(DIR, "device.pub"),
      PATH: `${NODE_PREFIX}/bin:${process.env.PATH}`,
    },
  });
  orch.stderr.on("data", () => {});
  await new Promise((res, rej) => {
    const t = setTimeout(() => rej(new Error("orch timeout")), 8000);
    orch.stdout.on("data", (d) => d.toString().includes("orchestrator on") && (clearTimeout(t), res()));
  });
  web = spawn("node", ["serve.mjs", String(WEB_PORT)], { cwd: HOST_WEB, env: { ...process.env, PAI_WEB_DIR: ISO_ENV.PAI_WEB_DIR } });
  await new Promise((res, rej) => {
    const t = setTimeout(() => rej(new Error("web timeout")), 5000);
    web.stdout.on("data", (d) => d.toString().includes("serving at") && (clearTimeout(t), res()));
  });
  browser = await launchBrowser();
  const ctx = await browser.newContext({ viewport: { width: 1100, height: 760 } });
  await ctx.addInitScript((u) => {
    try {
      localStorage.setItem("orchUrl", u);
    } catch {}
  }, `http://localhost:${ORCH_PORT}`);
  const page = await ctx.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(`http://localhost:${WEB_PORT}`, { waitUntil: "load" });
  await page.locator(".rail .wsitem").first().waitFor({ timeout: 15000 });
  const pane = page.locator('.modal-pane[data-pane="chat"]');
  const pick = (name) => pane.locator(`[data-pick="${name}"]`);
  const save = page.locator(".modal-ov .modal-row .modal-btn:not(.ghost)");
  const shot = async (name) => SHOTS && page.screenshot({ path: join(SHOTS, `${name}.png`) });
  const gone = () => page.waitForFunction(() => !document.querySelector(".modal-ov"), null, { timeout: 6000 }).catch(() => {});
  const open = async () => {
    await page.locator("#may-settings").click();
    await pick("provider").waitFor({ timeout: 6000 });
  };
  await page.waitForTimeout(1500); // device pairing

  await open();
  ok(
    (await pick("provider").inputValue()) === "claude-cli" && (await pick("master").isVisible()) && !(await pick("model").isVisible()),
    "with Claude: its two choices, as before",
  );
  await shot("claude");
  await pick("master").selectOption("opus");
  await save.click();
  await gone();
  ok(
    (await page.locator("#may-model-name").innerText()) === "Opus" && (await settings()).now.provider === "claude-cli",
    "a Claude model is saved with no signature asked",
  );

  await open();
  await pick("provider").selectOption("other");
  ok(
    (await pick("base").isVisible()) && !(await pick("master").isVisible()),
    "another server: an address, a model and a key are asked for",
  );
  await save.click();
  ok(await pane.isVisible(), "without an address nothing is saved");
  await pick("base").fill(ADDRESS + "/");
  await pick("model").fill("vendor/big-model");
  const tryIt = pane.locator('[data-act="try"]');
  await tryIt.click();
  await pane.locator(".model-try-list .no").waitFor({ timeout: 10000 });
  ok(
    /No answer.*no such key/.test(await pane.locator(".model-try-list").innerText()),
    "without the key the server's reason is shown",
    await pane.innerText(),
  );
  await pick("key").fill("sk-typed");
  ok((await pane.locator(".model-try-list li").count()) === 0, "a result is taken away once something else is typed");
  await tryIt.click();
  await pane.locator(".model-try-list .ok").first().waitFor({ timeout: 10000 });
  const said = (await pane.locator(".model-try-list li").allInnerTexts()).join(" | ");
  ok(/It answers \| It can use tools \| It cannot see pictures.* \| opencode is/.test(said), "what the model can do is listed", said);
  ok(
    (await pane.locator("#model-names option").count()) === 2 && (await settings()).now.provider === "claude-cli",
    "its models are offered, and nothing was changed by trying",
  );
  await shot("tried");
  await save.click();
  const yes = page.getByRole("button", { name: "Confirm", exact: true });
  await yes.waitFor({ timeout: 6000 });
  ok(/127\.0\.0\.1:\d+/.test(await page.locator("body").innerText()), "the owner is asked, by name, where everything will go");
  await shot("asked");
  await yes.click();
  await gone();
  const after = await settings();
  ok(
    after.now.baseUrl === ADDRESS &&
      after.now.model === "vendor/big-model" &&
      after.now.keySet &&
      !JSON.stringify(after).includes("sk-typed"),
    "it is saved, and the page is not given the key",
    JSON.stringify(after.now),
  );
  await page
    .waitForFunction(() => document.querySelector("#may-model-name")?.textContent === "Big-model", null, { timeout: 4000 })
    .catch(() => {});
  ok((await page.locator("#may-model-name").innerText()) === "Big-model", "the button shows the model that answers");
  ok(Object.values(JSON.parse(readFileSync(VAULT, "utf8"))).includes("sk-typed"), "the key is in the vault");

  await open();
  ok(
    (await pick("base").inputValue()) === ADDRESS && /stored/.test(await pick("key").getAttribute("placeholder")),
    "opened again: the server is shown, and that its key is stored",
  );
  await pick("model").fill("vendor/small");
  await save.click();
  await gone();
  ok((await settings()).now.model === "vendor/small", "another model of the same server: no question");
  // Claude's program set in the environment: its two models are still the owner's to choose.
  // (In the page itself: the service worker sends the shell's requests, where a route of the test does not see them.)
  await page.evaluate(() => {
    window.realFetch = window.fetch;
    window.fetch = async (url, o) => {
      const r = await window.realFetch(url, o);
      if (!String(url).endsWith("/settings/provider")) return r;
      return Response.json({ ...(await r.json()), fixed: true, now: { provider: "claude-cli", baseUrl: "" } });
    };
  });
  await open();
  await pick("master").selectOption("haiku", { timeout: 5000 });
  await save.click();
  await gone();
  const models = await (await fetch(`http://localhost:${ORCH_PORT}/settings/models`)).json();
  ok(models.master === "haiku", "with the provider fixed by the environment, Claude's models can still be changed", JSON.stringify(models));
  await page.evaluate(() => (window.fetch = window.realFetch));

  // A master model named in the environment that is none of the three: it is shown, and Save still works.
  await page.evaluate(() => {
    window.fetch = async (url, o) => {
      const r = await window.realFetch(url, o);
      if (o?.method === "POST" || !/\/settings\/(provider|models)$/.test(String(url))) return r;
      const j = await r.json();
      return Response.json(
        String(url).endsWith("/models") ? { ...j, master: "fable" } : { ...j, now: { provider: "claude-cli", baseUrl: "" } },
      );
    };
  });
  await open();
  ok(
    (await pick("master").inputValue()) === "fable",
    "a Claude model that is none of the three is shown as it is",
    await pick("master").inputValue(),
  );
  await save.click();
  await gone();
  ok(!(await page.locator(".modal-ov").count()), "…and saving with it does not fail");
  await page.evaluate(() => (window.fetch = window.realFetch));

  await open();
  await page.setViewportSize({ width: 390, height: 640 });
  await pane.locator("summary").click();
  await page.waitForTimeout(300);
  await shot("phone");
  const box = await page.locator(".model-box").boundingBox();
  ok(
    box.y >= 0 && box.y + box.height <= 640 && box.x >= 0 && box.x + box.width <= 390,
    "on a phone's screen it fits, and scrolls inside",
    JSON.stringify(box),
  );
  ok(errors.length === 0, "no JavaScript error in the shell", errors.join(" | "));
} catch (e) {
  ok(false, "exception", String(e).split("\n")[0]);
} finally {
  await browser?.close();
  provider.close();
  web?.kill();
  orch?.kill();
  rmSync(DIR, { recursive: true, force: true });
  rmSync(ISO_ENV.PAI_KEY_DIR, { recursive: true, force: true });
}
console.log(`\n${pass}/${pass + fail} checks passed`);
process.exit(fail ? 1 : 0);
