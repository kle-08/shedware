// The trial run of an app that uses a connector, for real (issue #47): a throwaway orchestrator, a small MCP server in
// its cage, an app in the browser, and the script a build runs (explore.mjs). What must hold: a wrong call is refused
// as on the owner's screen and the app is judged broken; a tool marked read-only is called only once the app is
// approved; one that sends something is never called; what came back is not in what the build is given.
// Needs Chrome, bwrap and pasta.   node host-web/e2e/connector-trial.mjs
import { ISO_ENV } from "./iso.mjs";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const ORCH = join(HERE, "..", "..", "orchestrator");
const ORCH_PORT = 8867;
const AT = "127.0.0.2"; // as a staging instance: not where the OS of this machine listens
const DIR = mkdtempSync(join(tmpdir(), "pai-conn-trial-"));
// Before the orchestrator's own modules are loaded here; the apps folder has a variable of its own.
Object.assign(process.env, ISO_ENV, { PAI_WEB_APPS_DIR: join(ISO_ENV.PAI_WEB_DIR, "apps") });
const REGISTRY = join(ISO_ENV.PAI_DATA_DIR, "registry");
const DB = join(DIR, "t.db");
const SECRET = "Lunch with Alex";

let pass = 0,
  fail = 0;
const ok = (c, m, extra = "") => {
  console.log(`${c ? "ok  " : "FAIL"}  ${m}${c || !extra ? "" : "  — " + extra}`);
  c ? pass++ : fail++;
};

// The tool server writes down each call in its own home folder, the only place its cage lets it write.
const SERVER = `
const fs = require("fs");
const tools = [
  { name: "list_mail", inputSchema: { type: "object" }, annotations: { readOnlyHint: true } },
  { name: "send_mail", inputSchema: { type: "object" } },
];
const say = (m) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...m }) + "\\n");
require("readline").createInterface({ input: process.stdin }).on("line", (l) => {
  const m = JSON.parse(l);
  if (m.id == null) return;
  if (m.method === "initialize") return say({ id: m.id, result: { protocolVersion: m.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "t", version: "1" } } });
  if (m.method === "tools/list") return setTimeout(() => say({ id: m.id, result: { tools } }), fs.existsSync(process.env.HOME + "/slow") ? 5000 : 0);
  fs.appendFileSync(process.env.HOME + "/calls.txt", m.params.name + "\\n");
  say({ id: m.id, result: { content: [{ type: "text", text: JSON.stringify({ items: [{ subject: ${JSON.stringify(SECRET)} }] }) }] } });
});`;

/** An app that asks its connector for the mail when it opens, and has a button that sends one. */
const app = (op, read) => `
import { present } from 'pai:os/view@0.1.0';
import { request } from 'pai:os/connector@0.1.0';
let text = 'Loading', sent = '';
const render = () => present(JSON.stringify({ style: '', root: { t: 'div', ch: [{ t: 'p', txt: text }, { t: 'button', x: { click: 'send' }, txt: 'Send' }, { t: 'p', txt: sent }] } }));
export function init() { request('mail', JSON.stringify(${op})); render(); }
export function onEvent(j) {
  const e = JSON.parse(j);
  if (e.source === 'view' && e.action === 'send') { sent = 'sending'; request('mail', JSON.stringify({ action: 'call', tool: 'send_mail', args: {} })); }
  if (e.source === 'connector') { try { ${read} } catch { text = 'Could not load your mail. Try again.'; } }
  render();
}`;
const LIST = `{ action: 'call', tool: 'list_mail', args: {} }`;
const GOOD = `if (!e.ok) throw 0; if (sent) sent = 'done'; else text = 'Mail: ' + JSON.parse(e.result.content[0].text).items[0].subject;`;
const OPEN = `request('mail', JSON.stringify({ action: 'call', tool: 'open_mail', args: {} }));`;
const noButton = (source) => source.replace(/, \{ t: 'button'.*?txt: 'Send' \}/, "");
const TITLE = `text = 'Mail: ' + JSON.parse(e.result.content[0].text).items[0].subject;`;
const APPS = {
  "trial-wrong": app(`{ method: 'GET', path: '/mail' }`, GOOD), // the app of the issue
  "trial-misread": app(LIST, `if (!e.ok) throw 0; if (!sent) text = 'Mail: ' + e.result.items[0].subject;`),
  "trial-good": app(LIST, GOOD),
  "trial-title": app(LIST, GOOD.replace("Mail: ", "Could not load is what this mail is called: ")),
  "trial-new": app(LIST, GOOD), // never approved
  // Lists, and on the answer opens the first one with a tool that does not exist. No button: nothing is pressed after.
  "trial-chain": noButton(app(LIST, `if (text === 'Loading') { ${TITLE} ${OPEN} }`)),
  // …and one that does so at the next tick of its clock, as an app does that has something to finish in between.
  "trial-later": noButton(app(LIST, `if (text === 'Loading') ${TITLE}`)).replace(
    "const e = JSON.parse(j);",
    `const e = JSON.parse(j); if (e.source === "timer" && text !== 'Loading' && !sent) { sent = 'x'; ${OPEN} }`,
  ),
};

let orch;
try {
  const { ensureKeys, signAs, sha256sums } = await import("../../orchestrator/security/keys.mjs");
  const { packageJsApp } = await import("../../orchestrator/runtime/js-engine/package-app.ts");
  const { bundleFiles } = await import("../../orchestrator/build/bundle.ts");
  const { installToWeb } = await import("../../orchestrator/build/publish.ts");
  const { openDb } = await import("../../orchestrator/storage/db.mjs");
  const { functionalFailure, verdictOf, connectorLines } = await import("../../orchestrator/build/probes.ts");
  const { functionalFixInstruction } = await import("../../orchestrator/build/fix-prompts.ts");
  const { WEB_APPS } = await import("../../orchestrator/build/env.ts");
  if (!WEB_APPS.startsWith(ISO_ENV.PAI_WEB_DIR)) throw new Error(`refusing to install outside the box: ${WEB_APPS}`);
  ensureKeys();
  writeFileSync(
    join(REGISTRY, "mcp.json"),
    JSON.stringify({
      mail: { id: "mail", backend: "mcp", transport: "stdio", command: process.execPath, args: ["-e", SERVER], allow: { tools: [] } },
    }),
  );
  const db = openDb(DB);
  const capabilities = { storage: "own", connector: { name: "mail", allow: { tools: [] } } };
  for (const [id, source] of Object.entries(APPS)) {
    const dir = join(DIR, id);
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      join(dir, "manifest.toml"),
      `id = "${id}"\nversion = "0.1.0"\ntier = "view"\nlang = "js"\ntick = true\n\n[capabilities]\nstorage = "own"\n\n[capabilities.connector]\nname = "mail"\n`,
    );
    packageJsApp(source, join(dir, "web"));
    const sums = sha256sums(bundleFiles(dir));
    if (id !== "trial-new") db.addVersion({ appId: id, version: "0.1.0", caps: capabilities, signedBy: "owner", bundleDir: dir, name: id });
    installToWeb(
      { id, version: "0.1.0", nameEn: id, nameVi: id, capabilities },
      dir,
      sums,
      { agent: signAs("agent", sums) },
      db.latestVersion(id)?.install,
    );
  }
  db._db.close();

  orch = spawn(process.execPath, ["run.mjs"], {
    cwd: ORCH,
    env: { ...process.env, HOST: AT, PORT: String(ORCH_PORT), PAI_DB: DB, PAI_NO_JOBS: "1", PAI_DEVICE_PUB: join(DIR, "device.pub") },
  });
  orch.stderr.on("data", () => {});
  await new Promise((res, rej) => {
    const t = setTimeout(() => rej(new Error("orch timeout")), 8000);
    orch.stdout.on("data", (d) => d.toString().includes("orchestrator on") && (clearTimeout(t), res()));
  });

  /** Run an app as a build does, and say what the tool server was asked meanwhile. */
  const { paths } = await import("../../orchestrator/config/paths.ts");
  const calls = join(paths.state("PAI_MCP_HOMES", ".mcp-home"), "mail", "calls.txt");
  const run = (id) => {
    rmSync(calls, { force: true });
    // Two apps get a server that takes its time to start, as one fetched by npx does: longer than the first screen.
    rmSync(join(dirname(calls), "slow"), { force: true });
    if (id === "trial-good" || id === "trial-later") {
      mkdirSync(dirname(calls), { recursive: true });
      writeFileSync(join(dirname(calls), "slow"), "");
    }
    const png = join(DIR, id + ".png");
    const r = spawnSync(process.execPath, [join(HERE, "explore.mjs"), id, png, "--fixtures", join(DIR, id + ".fix.json")], {
      encoding: "utf8",
      timeout: 60000,
      env: { ...process.env, HOST: AT, PAI_PROBE_ORCH_PORT: String(ORCH_PORT), PAI_SHOT_ORCH: `http://${AT}:${ORCH_PORT}` },
    });
    const raw = JSON.parse(readFileSync(png + ".explore.json", "utf8"));
    const asked = existsSync(calls) ? readFileSync(calls, "utf8").trim().split("\n") : [];
    const v = verdictOf(raw);
    return {
      raw,
      v,
      asked,
      ff: functionalFailure(v, { connector: true }),
      said: r.stdout + r.stderr,
      wrote: existsSync(join(DIR, id + ".fix.json")),
    };
  };

  const wrong = run("trial-wrong");
  ok(wrong.raw.ok, "the app is run", wrong.said);
  ok(
    wrong.ff.bad && /unknown connector action/.test(wrong.ff.reason),
    "an app whose connector calls are refused is broken",
    JSON.stringify(wrong.ff) + JSON.stringify(wrong.v.connector),
  );
  ok(!wrong.asked.length, "nothing reached the tool server", wrong.asked.join());

  const good = run("trial-good");
  ok(
    good.raw.homeText.includes(SECRET) && !good.ff.bad,
    "an approved app gets its mail in the run and is fine",
    good.raw.homeText + JSON.stringify(good.ff),
  );
  ok(
    good.asked.length > 0 && good.asked.every((c) => c === "list_mail"),
    "only the read was made: the press on Send sent nothing",
    good.asked.join(),
  );
  ok(
    good.v.connector.some((c) => c.outcome === "unsent" && /send_mail/.test(c.what)),
    "…and is recorded as not tried",
    JSON.stringify(good.v.connector),
  );
  ok(!good.wrote, "what came back is not written to the recordings file");

  const mail = run("trial-title");
  ok(
    !mail.ff.bad && mail.raw.homeText.includes(SECRET),
    "a mail whose title says that something could not load is no fault",
    JSON.stringify(mail.ff) + mail.raw.homeText,
  );

  const later = run("trial-later");
  ok(
    !later.raw.steps.length && later.ff.bad && /open_mail/.test(later.ff.reason),
    "also one made a moment after the answer",
    JSON.stringify([later.ff, later.v.connector]),
  );

  const chain = run("trial-chain");
  ok(
    !chain.raw.steps.length && chain.ff.bad && /open_mail/.test(chain.ff.reason),
    "a wrong call made on the answer to another is found, though nothing is pressed",
    JSON.stringify([chain.ff, chain.v.connector]),
  );

  const misread = run("trial-misread");
  ok(
    misread.ff.bad && /could not load/.test(misread.ff.reason),
    "one that gets its mail and cannot read it is broken",
    JSON.stringify(misread.ff),
  );
  const given =
    functionalFixInstruction(misread.v, { connector: true }, "js") + connectorLines(misread.v) + JSON.stringify([good.v, misread.v]);
  ok(
    /JSON text of \{items: \[\{subject: text/.test(given) && !/Alex/.test(given),
    "the build is given the shape of the answer and none of its text",
    given.match(/.{40}Alex.{20}/)?.[0],
  );

  const fresh = run("trial-new");
  ok(
    !fresh.asked.length && !fresh.ff.bad && fresh.v.connector.some((c) => c.outcome === "unsent"),
    "of an app that waits for approval not even a read is sent",
    fresh.asked.join() + JSON.stringify(fresh.v.connector),
  );
} catch (e) {
  ok(
    false,
    "exception",
    String(e.stack || e)
      .split("\n")
      .slice(0, 3)
      .join(" | "),
  );
} finally {
  orch?.kill();
  rmSync(DIR, { recursive: true, force: true });
}
console.log(`\n${pass}/${pass + fail} checks passed`);
process.exit(fail ? 1 : 0);
