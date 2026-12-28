// Tests for the two "run it" additions: the interactive-probe judge (exploreFindings / exploreTranscript) and
// agent-try (the build agent executing its own app) — including that agent-try works INSIDE the bwrap cage.
import "./test-env.mjs";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { join, dirname } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { exploreFindings, exploreTranscript, capsAdded, requiredSigner, noChangeReason } from "../build/pipeline.mjs";
import { parseManifestCaps } from "../runtime/capabilities.mjs";
import { wrapCommand, sandboxReady } from "../build/sandbox.mjs";

const HERE = join(dirname(fileURLToPath(import.meta.url)), ".."); // the orchestrator folder
let pass = 0,
  fail = 0;
const ok = (c, m) => {
  console.log((c ? "ok    " : "FAIL  ") + m);
  c ? pass++ : fail++;
};

// ---- exploreFindings ----
const step = (o) => ({
  click: "X",
  changed: true,
  beforeLen: 900,
  afterLen: 800,
  text: "…",
  net: [],
  errors: [],
  clipped: [],
  brokenImgs: 0,
  ...o,
});
ok(exploreFindings({ steps: [step({})] }).hard.length === 0, "a normal press is not a finding");
ok(
  exploreFindings({ steps: [step({ errors: ["TypeError: x is undefined"] })] }).hard[0].includes("runtime error"),
  "a press that throws is HARD",
);
ok(exploreFindings({ steps: [step({ afterLen: 0 })] }).hard[0].includes("blank screen"), "a press that blanks the screen is HARD");
ok(
  exploreFindings({ steps: [step({ net: [{ ok: false, status: 500, url: "https://a/b" }] })] }).hard[0].includes("network call failed"),
  "a failed net call on a press is HARD",
);
ok(
  exploreFindings({ steps: [step({ net: [{ ok: false, status: 429, url: "https://a/b" }] })] }).hard.length === 0,
  "a quota hit (429) is NOT a code bug",
);
{
  const { isQuotaRefusal } = await import("../build/probes.ts");
  ok(isQuotaRefusal("over_quota", 200, ""), "the OS's quota refusal is told by its code (issue #140)");
  ok(!isQuotaRefusal(undefined, 200, "quá trần 50 lần/ngày"), "…not by its words, which may be reworded or translated");
  ok(isQuotaRefusal(undefined, 503, "Too Many Requests"), "a remote service's rate limit is read from its words, as nothing else comes");
  ok(isQuotaRefusal(undefined, 403, "Daily Limit Exceeded"), "…and so is a remote service's daily limit (a 403 with its words)");
}
const collapsed = exploreFindings({ steps: [step({ beforeLen: 2600, afterLen: 60, text: "Chưa có tin cho gu này" })] });
ok(
  collapsed.hard.length === 0 && collapsed.soft[0].includes("almost empty"),
  "a screen that collapses after a press is SOFT (agent decides)",
);
ok(
  exploreFindings({ steps: [step({ changed: false })] }).soft.length === 0,
  "an unchanged screen alone is not flagged (selected chip, idempotent toggle)",
);
ok(
  exploreFindings({ steps: [{ click: "Y", skipped: "gone" }], dom: { clipped: ["Tiêu đề bị c"], brokenImgs: 2, overflowX: true } }).soft
    .length === 3,
  "first-screen DOM measurements are SOFT",
);
const dead = exploreFindings({ steps: [step({ deadCopy: ["Sao chép link"] })], dom: { deadCopy: ["Sao chép link"] } });
ok(
  dead.hard.length === 0 && dead.soft.length === 1 && dead.soft[0].includes("Sao chép link"),
  "a copy button with nothing behind it is SOFT, reported once",
);
const tr = exploreTranscript({
  steps: [
    step({
      click: "Arsenal",
      net: [{ ok: true, status: 200, url: "https://n/?q=%22Arsenal%22", body: '{"totalResults":0}' }],
      text: "Chưa có tin",
    }),
  ],
});
ok(
  tr.includes('press "Arsenal"') && tr.includes("totalResults") && tr.includes("Chưa có tin"),
  "transcript carries press, net response and resulting screen",
);

// ---- what the approval card names when a modify asks for the device's location ----
{
  const weather = { storage: "own", notify: false, net: { hosts: ["api.open-meteo.com"], daily_cap: 0 } };
  const toml = (extra) =>
    `[capabilities]\nstorage = "own"\n\n[capabilities.net]\nhosts = ["api.open-meteo.com"]\n\n[capabilities.location]\n${extra}`;
  const precise = parseManifestCaps(toml("precise = true\n")),
    coarse = parseManifestCaps(toml(""));
  ok(
    requiredSigner(weather, precise) === "owner" && capsAdded(weather, precise).join() === "location" && precise.location.precise === true,
    "a modify that adds exact location needs the owner and the card names it",
  );
  ok(
    requiredSigner(coarse, precise) === "owner" && capsAdded(coarse, precise).join() === "location",
    "widening ~1 km to exact needs the owner again, and is named",
  );
  ok(requiredSigner(precise, coarse) === "agent" && capsAdded(precise, coarse).length === 0, "narrowing back to ~1 km needs no approval");
}

// ---- why a build changed nothing ----
{
  const seed = "v0.1.7 — widget — fixed size\n";
  ok(
    noChangeReason(seed, seed + "v0.1.8 — NO CODE CHANGE: OS chưa có cách lấy vị trí thiết bị.\n") ===
      "OS chưa có cách lấy vị trí thiết bị.",
    "the agent's own NO CHANGE line is the reason shown",
  );
  ok(
    noChangeReason(seed + "v0.1.6 — NO CHANGE: cũ\n", seed + "v0.1.6 — NO CHANGE: cũ\n") === "",
    "an old entry from a past build is not this build's reason",
  );
  ok(noChangeReason(seed, seed + "v0.1.8 — tidied notes\n") === "", "no NO CHANGE line → no reason (the OS then says it does not know)");
}

// ---- agent-try on a JS source app ----
const app = mkdtempSync(join(tmpdir(), "try-app-"));
mkdirSync(join(app, "src"));
writeFileSync(
  join(app, "manifest.toml"),
  `id = "try-fixture"\nversion = "0.1.0"\ntier = "view"\nlang = "js"\n\n[capabilities]\nstorage = "own"\n\n[capabilities.net]\nhosts = ["api.example.com"]\ndaily_cap = 10\n`,
);
writeFileSync(
  join(app, "src", "app.js"),
  `
import { present } from 'pai:os/view@0.1.0';
import { get as netGet } from 'pai:os/net@0.1.0';
let items = [], tab = '', n = 0, req = null, err = '';
const el = (t, o) => ({ t, ...o });
function render() {
  const shown = tab ? items.filter(i => i.tag === tab.toUpperCase()) : items; // BUG: tags are lowercase → a tab is always empty
  present(JSON.stringify({ style: '', root: el('div', { ch: [
    el('button', { x: { click: 'tab:' }, txt: 'All' }), el('button', { x: { click: 'tab:news' }, txt: 'News' }),
    el('div', { txt: 'count ' + n }), el('div', { txt: err }),
    ...shown.map(i => el('p', { txt: i.title })), shown.length ? null : el('p', { txt: 'EMPTY' }),
  ].filter(Boolean) }) }));
}
export function init() { setInterval(() => { n++; render(); }, 1000); req = netGet('https://api.example.com/list'); render(); }
export function onEvent(j) {
  const e = JSON.parse(j);
  if (e.source === 'net' && e.id === req) { if (e.error) err = 'load failed'; else items = JSON.parse(e.body).items; render(); }
  if (e.source === 'view' && e.action.startsWith('tab:')) { tab = e.action.slice(4); render(); }
}
`,
);
const script = JSON.stringify({
  mocks: { net: [{ match: "api.example.com", status: 200, body: JSON.stringify({ items: [{ title: "Alpha story", tag: "news" }] }) }] },
  steps: [{ expectText: "Alpha story" }, { click: "News" }, { expectText: "Alpha story" }, { ticks: 3 }, { expectText: "count 3" }],
});
const runTry = (args, caged) => {
  const base = [join(HERE, "agent-try.mjs"), ...args];
  const w = caged ? wrapCommand(process.execPath, base, { dir: app, net: false }) : { cmd: process.execPath, args: base };
  const r = spawnSync(w.cmd, w.args, { cwd: app, encoding: "utf8" });
  return { code: r.status, out: String(r.stdout) + String(r.stderr) };
};
const smoke = runTry([], false);
ok(
  smoke.out.includes("NO MOCK") && smoke.out.includes("load failed"),
  "smoke: an unmocked net call is reported and reaches the app as an error",
);
ok(smoke.out.includes("setInterval() does NOT fire"), "JS source mode flags setInterval (it never fires in the real runtime)");
const scripted = runTry([script], false);
ok(scripted.code === 1 && /2\. \{"click":"News"\}/.test(scripted.out), "scripted run executes the steps");
ok(
  /3\. \{"expectText":"Alpha story"\}\s+→ FAIL/.test(scripted.out) && scripted.out.includes("EMPTY"),
  "the empty-tab logic bug is VISIBLE to the agent (assert fails, screen shows EMPTY)",
);
ok(
  /5\. \{"expectText":"count 3"\}\s+→ FAIL/.test(scripted.out),
  "the setInterval counter never advances → assert fails (as in the real runtime)",
);
ok(/1\. \{"expectText":"Alpha story"\}\s+→ PASS/.test(scripted.out), "the mocked net response renders (success path exercised)");
if (sandboxReady()) {
  const caged = runTry([script], true);
  ok(
    caged.code === 1 && caged.out.includes("→ FAIL") && caged.out.includes("→ PASS"),
    "agent-try runs INSIDE the bwrap cage (net off, fs read-only) with the same result",
  );
} else console.log("skip  bwrap not available — cage run not checked");

// net::request in JS source mode: the shim must offer it, and a POST is answered from the mock table.
// (It only offered `get`: the agent building a booking app was told "net has no request export", worked
// around it, and could not trust its own run.)
writeFileSync(
  join(app, "src", "app.js"),
  `
import { present } from 'pai:os/view@0.1.0';
import { request as netRequest } from 'pai:os/net@0.1.0';
let shown = 'idle';
const render = () => present(JSON.stringify({ style: '', root: { t: 'div', txt: shown } }));
export function init() { netRequest(JSON.stringify({ method: 'POST', url: 'https://api.example.com/orders', headers: { 'Example-Version': 'v2' }, body: '{}' })); render(); }
export function onEvent(j) { const e = JSON.parse(j); if (e.source === 'net') shown = e.error ? 'failed: ' + e.error : 'booked ' + e.status; render(); }
`,
);
const posted = runTry(
  [
    JSON.stringify({
      mocks: { net: [{ match: "api.example.com/orders", status: 201, body: "{}" }] },
      steps: [{ expectText: "booked 201" }],
    }),
  ],
  false,
);
ok(
  posted.code === 0 && /→ PASS/.test(posted.out),
  "a JS app's net::request runs in the practice harness and gets its mocked answer",
  posted.out.slice(-200),
);
rmSync(app, { recursive: true, force: true });

// An app written in several files (build/js-source.ts): agent-try joins them as the build does, also inside
// the cage, where the program that joins them has to be able to run.
{
  const many = mkdtempSync(join(tmpdir(), "try-many-"));
  mkdirSync(join(many, "src", "parts"), { recursive: true });
  writeFileSync(
    join(many, "manifest.toml"),
    `id = "try-many"\nversion = "0.1.0"\ntier = "view"\nlang = "js"\n\n[capabilities]\nstorage = "own"\n`,
  );
  writeFileSync(join(many, "src", "parts", "label.js"), `export const label = (n) => "pressed " + n;\n`);
  writeFileSync(
    join(many, "src", "app.js"),
    `import { present } from 'pai:os/view@0.1.0';\nimport { label } from './parts/label.js';\nlet n = 0;\nconst render = () => present(JSON.stringify({ style: '', root: { t: 'div', ch: [{ t: 'button', x: { click: 'go' }, txt: 'Go' }, { t: 'p', txt: label(n) }] } }));\nexport function init() { render(); }\nexport function onEvent(j) { if (JSON.parse(j).action === 'go') { n++; render(); } }\n`,
  );
  const steps = JSON.stringify([{ expectText: "pressed 0" }, { click: "Go" }, { expectText: "pressed 1" }]);
  const tryMany = (caged) => {
    const base = [join(HERE, "agent-try.mjs"), steps];
    const w = caged ? wrapCommand(process.execPath, base, { dir: many, net: false }) : { cmd: process.execPath, args: base };
    const r = spawnSync(w.cmd, w.args, { cwd: many, encoding: "utf8" });
    return { code: r.status, out: String(r.stdout) + String(r.stderr) };
  };
  const open = tryMany(false);
  ok(open.code === 0 && /pressed 1"\}\s+→ PASS/.test(open.out), "agent-try runs an app written in several files", open.out.slice(-300));
  if (sandboxReady()) {
    const caged = tryMany(true);
    ok(caged.code === 0 && /pressed 1"\}\s+→ PASS/.test(caged.out), "…also inside the cage", caged.out.slice(-400));
  }
  rmSync(many, { recursive: true, force: true });
}

console.log(`\n${pass}/${pass + fail} checks passed`);
process.exit(fail ? 1 : 0);
