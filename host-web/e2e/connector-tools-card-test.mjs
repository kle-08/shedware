// The card that changes which tools a connector allows (js/cards.js, issue #49): it shows the list now and
// after, this device signs the record with the new list, and the registry file changes only then. A throwaway
// box with one connector registered by hand; the proposal is handed to the shell as the orchestrator sends it.
// Needs Chrome.   node host-web/e2e/connector-tools-card-test.mjs
import { ISO_DIR, ISO_ENV } from "./iso.mjs";
import { launchBrowser } from "./browser.mjs";
import { regHash } from "../../orchestrator/integrations/mcps.mjs";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const HOST_WEB = fileURLToPath(new URL("..", import.meta.url));
const ORCH = fileURLToPath(new URL("../../orchestrator", import.meta.url));
const NODE_PREFIX = process.execPath.replace(/\/bin\/node$/, "");
const WEB_PORT = 8857,
  ORCH_PORT = 8858;
const MCP = join(ISO_DIR, "data", "registry", "mcp.json");
const REC = { id: "github", backend: "mcp", transport: "stdio", command: "none", args: [], env_refs: {}, allow: { tools: ["list_*"] } };
const allowed = () => JSON.parse(readFileSync(MCP, "utf8")).github.allow.tools;
const proposal = (tools, extra = {}) => ({
  tool: "propose_connector_tools",
  status: "connector_tools_proposal",
  id: "github",
  kind: "mcp-stdio",
  before: allowed(),
  tools,
  added: tools.filter((x) => !allowed().includes(x)),
  removed: allowed().filter((x) => !tools.includes(x)),
  unknown: [],
  hash: regHash({ ...JSON.parse(readFileSync(MCP, "utf8")).github, allow: { tools } }),
  ...extra,
});

let pass = 0,
  fail = 0;
const ok = (c, m, extra = "") => {
  console.log(`${c ? "ok  " : "FAIL"}  ${m}${c || !extra ? "" : "  — " + extra}`);
  c ? pass++ : fail++;
};

let orch, web, browser;
try {
  writeFileSync(MCP, JSON.stringify({ github: REC }));
  orch = spawn(`${NODE_PREFIX}/bin/node`, ["run.mjs"], {
    cwd: ORCH,
    env: {
      ...process.env,
      ...ISO_ENV,
      PORT: String(ORCH_PORT),
      PAI_DB: join(ISO_DIR, "t.db"),
      PAI_DEVICE_PUB: join(ISO_DIR, "device.pub"),
      PAI_NO_JOBS: "1",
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
  await page.waitForTimeout(1500); // device pairing
  const show = (r) => page.evaluate(async (res) => (await import("/js/chat.js")).handleResult(res), r);
  const card = page.locator("#may-thread .card-action").last();
  const lastLine = async () => (await page.locator("#may-thread .turn").last().innerText()).trim();

  // A card whose hash is of another list: the orchestrator refuses the signature and nothing is stored.
  await show(proposal(["list_*", "create_issue"], { hash: regHash({ ...REC, allow: { tools: ["list_*", "delete_repo"] } }) }));
  await card.locator("button.primary").click();
  await card.waitFor({ state: "detached", timeout: 15000 });
  ok(
    /Could not change the connector's tools/.test(await lastLine()),
    "a card that does not match what is signed is refused",
    await lastLine(),
  );
  ok(allowed().join() === "list_*", "and the list stays as it was", allowed().join());

  await show(proposal(["list_*", "create_issue", "close_issue"], { unknown: ["close_issue"] }));
  const text = await card.innerText();
  ok(/Change the tools apps may use\?/.test(text) && /"github"/.test(text), "the card names the connector", text);
  ok(/Now: list_\*/.test(text) && /After the change: list_\*, create_issue, close_issue/.test(text), "it shows the list now and after");
  ok(/Added: create_issue, close_issue/.test(text) && !/Removed/.test(text), "it says what is added");
  ok(/The server offers no tool with this name: close_issue/.test(text), "it points out a name the server does not offer");
  await card.locator("button.secondary").click();
  ok(
    (await page.locator("#may-thread .card-action").count()) === 0 && allowed().join() === "list_*",
    "dismissing the card changes nothing",
  );

  // The assistant's turn is answered here: this box has no model to ask.
  const said = [];
  await page.route("**/say", (route) => {
    said.push(route.request().postDataJSON());
    return route.fulfill({ json: { reply: "Going on.", actions: [], results: [] } });
  });
  await show(proposal(["list_*", "create_issue"]));
  await card.locator("button.primary").click();
  await card.waitFor({ state: "detached", timeout: 15000 });
  await page.locator("#may-thread .turn.os", { hasText: "Going on." }).waitFor({ timeout: 8000 });
  ok(allowed().join() === "list_*,create_issue", "signing the card stores the new list", allowed().join());
  ok(
    said.length === 1 && said[0].text === "Approved: connector github now lets apps use list_*, create_issue. Go on.",
    "the assistant is told at once, without the owner writing it",
    JSON.stringify(said.map((x) => x.text)),
  );

  await show(proposal([]));
  const any = await card.innerText();
  ok(
    /After the change: every tool this server offers/.test(any) && /including ones that write and delete/.test(any),
    "a list of every tool is spelled out with a warning",
    any,
  );
  ok(errors.length === 0, "no JavaScript error in the shell", errors.join(" | "));
} catch (e) {
  ok(false, "exception", String(e).split("\n")[0]);
} finally {
  await browser?.close();
  web?.kill();
  orch?.kill();
}
console.log(`\n${pass}/${pass + fail} checks passed`);
process.exit(fail ? 1 : 0);
