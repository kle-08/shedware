// The trial run of an app that uses a connector (issue #47): a wrong call fails there as it would on the owner's
// screen, only a call that just reads is sent, and what comes back never reaches the build agent. An app whose every
// connector call was refused used to pass: the run answered each with a fake OK and took the app's "could not load"
// screen for a working one.   node orchestrator/tests/connector-trial-test.mjs
import { cleanupTestDirs, TEST_REGISTRY, TEST_WEB_APPS } from "./test-env.mjs"; // FIRST: throwaway folders + the write guard
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { untriedLines } from "../build/decisions.ts";
import { functionalFixInstruction } from "../build/fix-prompts.ts";
import { connectorFailure, connectorLines, exploreTranscript, functionalFailure, verdictOf } from "../build/probes.ts";
import { pathShape, shapeOf } from "../integrations/connector-trial.ts";
import { createConnectors } from "../integrations/connectors.ts";
import { ensureKeys } from "../security/keys.mjs";
import { updateVault } from "../security/vault.ts";

let pass = 0,
  fail = 0;
const ok = (c, m, detail = "") => {
  console.log((c ? "ok    " : "FAIL  ") + m + (c || !detail ? "" : `\n        ${detail}`));
  c ? pass++ : fail++;
};
ensureKeys();
const SECRET = "Lunch with Alex about the lease";

// ── the connectors: a tool server, and an HTTP API ──
mkdirSync(TEST_REGISTRY, { recursive: true });
const mail = {
  id: "mail",
  backend: "mcp",
  transport: "stdio",
  command: "none",
  args: [],
  env: {},
  allow: { tools: ["list_*", "send_mail", "broken"] },
};
writeFileSync(join(TEST_REGISTRY, "mcp.json"), JSON.stringify({ mail }));
const num = { type: "object", properties: { page: { type: "number" } } };
const TOOLS = [
  { name: "list_mail", inputSchema: num, annotations: { readOnlyHint: true } },
  { name: "list_unmarked", inputSchema: num },
  { name: "send_mail", inputSchema: { type: "object" }, annotations: { readOnlyHint: false } },
  { name: "broken", inputSchema: { type: "object" }, annotations: { readOnlyHint: true } },
  { name: "list_slow", inputSchema: { type: "object" }, annotations: { readOnlyHint: true } },
  { name: "list_error", inputSchema: { type: "object" }, annotations: { readOnlyHint: true } },
];
let sent = [];
let down = false;
const client = {
  listTools: async () => {
    if (down) throw new Error("no answer");
    return TOOLS;
  },
  callTool: async (tool) => {
    sent.push(tool);
    if (tool === "broken") throw Object.assign(new Error(`no folder "${SECRET}"`), { fromServer: true });
    if (tool === "list_slow") throw new Error("mcp tools/call timed out");
    if (tool === "list_error") return { isError: true, content: [{ type: "text", text: `cannot open ${SECRET}` }] };
    return { content: [{ type: "text", text: JSON.stringify({ items: [{ id: 7, subject: SECRET }] }) }] };
  },
  close: () => {},
};
const api = createServer((req, res) => {
  sent.push(`${req.method} ${req.url}`);
  const status = req.url.startsWith("/missing") ? 404 : req.url.startsWith("/limit") ? 429 : req.url.startsWith("/down") ? 503 : 200;
  res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify({ messages: [{ from: SECRET }] }));
});
await new Promise((r) => api.listen(0, "127.0.0.1", r));

const rows = { approved: { app_id: "approved", caps: JSON.stringify({ connector: { name: "mail", allow: { tools: [] } } }) } };
const { handleConnectorTry, handleConnectorOp } = createConnectors({
  db: { latestVersion: (id) => rows[id] || null },
  entities: { commit: () => {} },
  ctx: {},
  broadcast: () => {},
  logActivity: () => {},
  tx: (k, v) => (v ? `${k} ${JSON.stringify(v)}` : k),
  openMcp: () => ({ ok: true, client }),
});
const attempt = async (op, app = "approved", connector = "mail") => {
  sent = [];
  const r = await handleConnectorTry({ app_id: app, connector, op: JSON.stringify(op) });
  return { ...r, sent };
};
const call = (tool, args = {}) => ({ action: "call", tool, args });

// ── what is sent ──
let r = await attempt(call("list_mail"));
ok(
  r.trial.outcome === "read" && r.sent.join() === "list_mail" && JSON.stringify(r.result).includes(SECRET),
  "a tool marked read-only is called, and the app gets its answer",
);
ok(
  r.trial.shape === "{content: [{type: text, text: JSON text of {items: [{id: number, subject: text}]}}]}",
  "what is recorded of it is its shape, as the app gets it",
  r.trial.shape,
);
for (const [tool, why] of [
  ["send_mail", "a tool that changes something"],
  ["list_unmarked", "a tool that nothing says only reads, whatever its name"],
]) {
  r = await attempt(call(tool));
  ok(
    !r.ok && r.error === "trial.notSent" && r.result === null && r.trial.outcome === "unsent" && !r.sent.length,
    `${why} is not called, and the app is told so`,
    JSON.stringify(r),
  );
}

// ── what is refused, as on the owner's screen ──
for (const [op, reason, what] of [
  [{ method: "GET", path: "/mail" }, /unknown connector action/, "an HTTP request to a tool server (the app of the issue)"],
  [call("list_everything"), /not found/, "a tool that does not exist"],
  [call("delete_mail"), /not allowed/, "a tool the owner's registration does not allow"],
  [call("list_mail", { page: "one" }), /do not match/, "arguments that do not fit"],
]) {
  r = await attempt(op);
  const live = await handleConnectorOp({ app_id: "approved", connector: "mail", op: JSON.stringify(op) });
  ok(
    !r.ok && r.trial.outcome === "failed" && reason.test(r.trial.reason) && !live.ok && live.error === r.error,
    `refused: ${what}`,
    JSON.stringify(r),
  );
}
r = await attempt(call("list_mail"), "approved", "calendar");
ok(!r.ok && r.trial.outcome === "failed", "refused: a connector the app does not hold");

// ── a new app, before its approval ──
mkdirSync(join(TEST_WEB_APPS, "fresh"), { recursive: true });
writeFileSync(
  join(TEST_WEB_APPS, "fresh", "manifest.json"),
  JSON.stringify({ id: "fresh", capabilities: { connector: { name: "mail" } } }),
);
r = await attempt(call("list_mail"), "fresh");
ok(r.trial.outcome === "unsent" && !r.sent.length, "of an app that is not approved nothing is sent, not even a read", JSON.stringify(r));
r = await attempt({ method: "GET", path: "/mail" }, "fresh");
ok(r.trial.outcome === "failed", "but a wrong call is found");
r = await attempt(call("list_mail"), "../apps/fresh");
ok(r.trial.outcome === "failed" && !r.sent.length, "an id that is no app id has no connector");
ok(
  !(await handleConnectorOp({ app_id: "fresh", connector: "mail", op: JSON.stringify(call("list_mail")) })).ok,
  "the owner's own route still refuses that app",
);

// ── errors of the service: the app hears them, the build does not ──
for (const tool of ["broken", "list_error"]) {
  r = await attempt(call(tool));
  ok(
    r.trial.outcome === "failed" && !JSON.stringify(r.trial).includes("Alex"),
    `the words of a service's error are not passed on (${tool})`,
    JSON.stringify(r.trial),
  );
  ok(JSON.stringify([r.error, r.result]).includes("Alex"), "…only to the app");
}
r = await attempt(call("list_slow"));
ok(r.trial.outcome === "unavailable" && r.trial.heard, "a call that timed out is not the app's fault", JSON.stringify(r.trial));
down = true;
r = await attempt(call("list_mail"));
ok(r.trial.outcome === "unavailable", "a server that does not answer is not the app's fault", JSON.stringify(r.trial));
down = false;

r = await attempt({ action: "list" });
ok(
  r.trial.outcome === "none" && !r.trial.heard && /list of its tools/.test(r.trial.what),
  "the list of tools is no answer",
  JSON.stringify(r.trial),
);
// A change that asks for less than was granted has to do with that.
mkdirSync(join(TEST_WEB_APPS, "approved"), { recursive: true });
const preview = (tools) =>
  writeFileSync(
    join(TEST_WEB_APPS, "approved", "manifest.json"),
    JSON.stringify({ id: "approved", capabilities: { connector: { name: "mail", allow: { tools } } } }),
  );
preview(["send_mail"]);
r = await attempt(call("list_mail"));
ok(r.trial.refused && /outside the app/.test(r.trial.reason), "a preview is held to its own manifest too", JSON.stringify(r));
preview(["list_*"]);
ok((await attempt(call("list_mail"))).trial.outcome === "read", "…which covers what it lists");

rows.orphan = { app_id: "orphan", caps: JSON.stringify({ connector: { name: "gone" } }) };
r = await attempt(call("list_mail"), "orphan", "gone");
ok(!r.ok && r.trial.outcome === "unavailable", "a connector the owner removed is nothing the app can mend", JSON.stringify(r));

// ── an HTTP connector ──
updateVault((all) => {
  for (const n of ["token", "refresh", "client", "secret"]) all[`notes-${n}`] = "t";
});
writeFileSync(
  join(TEST_REGISTRY, "connectors.json"),
  JSON.stringify({
    notes: {
      id: "notes",
      base_url: `http://127.0.0.1:${api.address().port}/`,
      auth: {
        token_uri: "http://127.0.0.1:1/",
        secret_refs: {
          access_token: "notes-token",
          refresh_token: "notes-refresh",
          client_id: "notes-client",
          client_secret: "notes-secret",
        },
      },
      allow: { methods: ["GET", "POST"], paths: ["users/", "send", "missing", "limit", "down"] },
    },
  }),
);
rows.http = { app_id: "http", caps: JSON.stringify({ connector: { name: "notes" } }) };
{
  const probe = await attempt({ method: "GET", path: "users/42/list" }, "http", "notes");
  if (probe.trial.outcome === "unavailable") console.log("skip  an HTTP connector could not be set up here: " + probe.error);
  else {
    ok(
      probe.trial.outcome === "read" && probe.sent.length === 1 && probe.trial.what === "GET users/…",
      "a GET is sent; only the first word of its path is recorded",
      JSON.stringify(probe),
    );
    ok(
      (await attempt({ method: "POST", path: "send", body: "{}" }, "http", "notes")).trial.outcome === "unsent" && !sent.length,
      "a POST is not",
    );
    ok((await attempt({ path: "missing" }, "http", "notes")).trial.outcome === "failed", "a 404 is the app's to fix");
    for (const p of ["limit", "down"])
      ok((await attempt({ path: p }, "http", "notes")).trial.outcome === "unavailable", `an answer that says "not now" is not (${p})`);
  }
}
api.close();

// ── shapes ──
ok(
  shapeOf({ "alex@example.com": 1, name: SECRET }) === "{name: text, …}",
  "a key that may be a value is left out",
  shapeOf({ "alex@example.com": 1, name: SECRET }),
);
const people = Object.fromEntries(["Ann", "Bo", "Cy", "Di", "Ed", "Flo", "Gus", "Hal"].map((n) => [n, 1]));
ok(shapeOf(people) === "{<key>: number}", "so are the names in a list kept by name", shapeOf(people));
const mailOf = (n) => ({
  id: "a" + n,
  threadId: "t",
  from: "Ann",
  to: "Bo",
  subject: SECRET,
  date: "today",
  snippet: SECRET,
  body: SECRET,
});
ok(
  shapeOf({ items: [mailOf(1), mailOf(2)] }) ===
    "{items: [{id: text, threadId: text, from: text, to: text, subject: text, date: text, snippet: text, body: text}]}",
  "records with the same fields are told by their fields, however many",
  shapeOf({ items: [mailOf(1), mailOf(2)] }),
);
const { body: _body, ...bodyless } = mailOf(2);
ok(!shapeOf([mailOf(1), bodyless]).includes("body"), "a key that some of them lack is not taken for one", shapeOf([mailOf(1), bodyless]));
const mixed = shapeOf({
  content: [
    { type: "text", text: '{"items":[{"id":1}]}' },
    { type: "image", data: "x", mimeType: "y" },
  ],
});
ok(
  mixed === "{content: [{type: text, text: JSON text of {items: [{id: number}]}}]}",
  "a list of unlike things is told by its first, as before",
  mixed,
);
ok(
  shapeOf([
    { id: 1, URL: "x", place: "y" },
    { id: 2, URL: "x" },
  ]) === "[{id: number, URL: text, place: text}]",
  "a small record by all it has",
);
const logins = Object.fromEntries(Object.keys(people).map((n) => [n.toLowerCase(), 1]));
ok(shapeOf([logins, logins]) === "[{<key>: number}]", "a table of counts by login stays hidden", shapeOf([logins, logins]));
ok(shapeOf([mailOf(1)]) === "[{<key>: text}]", "of a single record it cannot be told, and the names stay hidden", shapeOf([mailOf(1)]));
ok(shapeOf([people, people]) === "[{<key>: number}]", "nor are names of people that recur (a table by day)", shapeOf([people, people]));
ok(
  shapeOf(SECRET) === "text" && shapeOf([]) === "[] (empty)" && pathShape("/labels/Divorce?q=x") === "labels/…",
  "a text is only called a text, a path keeps its first word",
);

// ── the verdict ──
const trial = (outcome, extra = {}) => ({ connector: "mail", what: 'tool "list_mail"', outcome, ...extra });
const FAILED = trial("failed", { refused: true, reason: "unknown connector action" });
const REMOTE = trial("failed", { heard: true, reason: "the service answered HTTP 404" });
const READ = trial("read", { heard: true, shape: "{items: [{subject: text}]}" });
const screen = (text, connector, steps = []) => ({ ok: true, homeText: text, connector, cap: [], steps, dom: {} });
const judge = (raw) => functionalFailure(verdictOf(raw), { connector: true });
const LOST = "Inbox. Could not load your messages. Try again.";
ok(
  judge(screen(LOST, [FAILED])).bad && /unknown connector action/.test(judge(screen(LOST, [FAILED])).reason),
  "an app whose every connector call failed is broken",
);
ok(judge(screen(LOST, [FAILED, trial("unsent")])).bad, "also when it then made a call that was not sent");
ok(!judge(screen("Inbox", [trial("unsent"), FAILED])).bad, "not one that failed after such a call: it had no answer to go on with");
ok(judge(screen("Inbox", [READ, FAILED])).bad, "a call the OS refuses is wrong whatever else was answered");
ok(judge(screen("Inbox", [trial("none"), FAILED])).bad, "…and a list of tools is no answer");
ok(
  !judge(screen("Inbox", [REMOTE, READ])).bad && judge(screen("Inbox", [REMOTE])).bad,
  "an error of the service is only held against it when nothing was answered",
);

ok(!judge(screen(LOST, [trial("unavailable"), FAILED])).bad, "nor is what follows on a service that was down");
ok(
  !judge({ ...screen(LOST, [READ]), showsAnswer: true }).bad && !judge({ ...screen("not supported", [READ]), showsAnswer: true }).bad,
  "words on a screen that shows the answer may be a mail's",
);

ok(judge(screen(LOST, [READ])).bad, "so is one that got its data and says it could not load it");
ok(judge(screen("Không tải được thư", [READ])).bad, "…in Vietnamese too");
ok(!judge(screen("Inbox (12)", [READ])).bad, "an app that shows what it got is fine");
for (const o of ["unsent", "unavailable"])
  ok(!judge(screen(LOST, [trial(o)])).bad, `a "could not load" screen after a call that was ${o} is not a fault`);
ok(
  judge(screen("Inbox", [], [{ click: "Open", text: LOST, beforeLen: 90, afterLen: 80, connector: [READ] }])).bad,
  "a press that gets its data and says it could not is found",
);

for (const o of ["unsent", "unavailable"])
  ok(
    !judge(screen("No permission to read your mail. Sign in again.", [trial(o, { heard: true })])).bad,
    `a screen that speaks of a permission after a call that was ${o} says what is so`,
  );
ok(judge(screen("The app has no permission", [READ])).bad, "without such a call it is still a fault");

// ── what the build agent is given ──
const run = {
  ...screen(
    `Inbox ${SECRET} Could not load`,
    [READ],
    [
      {
        click: SECRET,
        act: "open:" + SECRET,
        text: `Reading ${SECRET}`,
        beforeLen: 90,
        afterLen: 80,
        connector: [],
        errors: [
          `Error: no mail called ${SECRET}`,
          `Unexpected end of thread ${SECRET}`,
          "TypeError: cannot read property 'subject' of undefined",
        ],
        clipped: [SECRET],
        deadCopy: [SECRET],
        net: [{ url: `https://api.example.com/?q=${SECRET}`, ok: false, status: 500, error: SECRET, body: SECRET }],
      },
    ],
  ),
  cap: [
    { kind: "error", message: `Error: ${SECRET}` },
    { kind: "net", url: `https://api.example.com/${SECRET}`, ok: true, status: 200, body: SECRET },
    { kind: "view", text: SECRET },
  ],
  dom: { clipped: [SECRET], deadCopy: [SECRET] },
};
const v = verdictOf(run);
const given = [
  functionalFixInstruction(v, { connector: true, net: true }, "js"),
  exploreTranscript(v),
  connectorLines(v).join(),
  functionalFailure(v, { connector: true, net: true }).reason,
  JSON.stringify(v),
].join("\n");
ok(!/Alex|lease/.test(given), "nothing of the owner's is in it once a connector was read", given.match(/.{60}(?:Alex|lease).{20}/)?.[0]);
ok(
  /cannot read property 'subject' of undefined/.test(given) && /subject: text/.test(given) && /control 1/.test(given),
  "the engine's error, the shape and which control was pressed are",
);
for (const c of [REMOTE, trial("unavailable", { heard: true })])
  ok(
    !/Alex|lease/.test(JSON.stringify(verdictOf({ ...run, connector: [c] }))),
    `the same after a call that was ${c.outcome}: an error may quote it`,
  );
ok(
  !/Alex|lease/.test(JSON.stringify(verdictOf({ ...run, connector: [], heard: true }))),
  "and when the answer came too late to be counted to a screen",
);
const plain = verdictOf({ ...run, connector: [trial("unsent")] });
ok(plain.viewText.includes(SECRET) && plain.steps[0].click === SECRET, "a run that read nothing through a connector is recorded as before");
ok(
  connectorFailure({ connector: [] }) === null &&
    !functionalFixInstruction(verdictOf(screen("x", [])), {}, "js").includes("onnector call that"),
  "an app with no connector hears nothing of them",
);

// ── what the owner is told ──
const lines = (calls, ids = ["mail"]) => untriedLines((k, x) => `${k}:${x.list}`, "App", ids, calls && { connector: calls }).join("|");
ok(lines([READ]) === "" && lines(null) === "", "nothing when all was tried, or the run did not happen");
ok(
  lines([trial("unsent"), trial("unsent")]) === 'trial.untested:mail (tool "list_mail")',
  "a call that was not sent, once",
  lines([trial("unsent")]),
);
ok(lines([REMOTE, READ]) === 'trial.failed:mail (tool "list_mail")', "a call that failed beside one that worked");
ok(
  lines([trial("unavailable")]) === "trial.unavailable:mail" && lines([READ], ["mail", "notes"]) === "trial.uncalled:notes",
  "a service that was down, a connector never called",
);

ok(
  untriedLines((k) => k, "App", ["mail"], { connector: [FAILED] }, { failedSaid: true }).length === 0,
  "a failure already told is not told again, nor as a call that was never made",
);

// ── in the build: a new app is sent back before the owner is asked ──
{
  const { buildVerify } = await import("../build/pipeline.mjs");
  const { specFromRequest } = await import("../build/spec.ts");
  const SOURCE = readFileSync(new URL("../../host-web/e2e/fixtures/apps/gate-js/src/app.js", import.meta.url), "utf8");
  const build = async (outcomes, opts = {}) => {
    process.env.PAI_VIEW_RUNTIME = "js";
    const spec = specFromRequest({ kind: "create_app", text: "my mail", name: "inbox", surface: "view" }, undefined);
    spec.connectorTools = [{ id: "mail", tools: [] }];
    const prompts = [];
    let runs = 0;
    let shown = false;
    const res = await buildVerify(
      spec,
      async (_s, worktree) => {
        writeFileSync(join(worktree, "src", "app.js"), SOURCE);
        writeFileSync(
          join(worktree, "manifest.toml"),
          'id = "inbox"\nversion = "0.1.0"\ntier = "view"\nlang = "js"\n\n[capabilities]\nstorage = "own"\n\n[capabilities.connector]\nname = "mail"\n',
        );
      },
      {
        maxRounds: 3,
        reprompt: async (_w, text) => void prompts.push(text),
        runLive: async (id) => {
          shown ||= readFileSync(join(TEST_WEB_APPS, id, "manifest.json"), "utf8").includes('"mail"');
          const o = outcomes[Math.min(runs++, outcomes.length - 1)];
          if (o === "crash") throw new Error("no browser");
          return verdictOf(screen("permission needed", [o]));
        },
        ...opts,
      },
    );
    return { res, prompts, runs, shown };
  };
  const fixed = await build([FAILED, trial("unsent")]);
  ok(
    fixed.shown &&
      fixed.prompts.length === 1 &&
      /FAILED: unknown connector action/.test(fixed.prompts[0]) &&
      !/permission needed/.test(fixed.prompts[0]),
    "its preview is run, and the agent is sent back with the reason",
    `${fixed.prompts.length} ${fixed.res.error || ""} ${String(fixed.prompts[0]).slice(0, 200)}`,
  );
  ok(
    fixed.res.ok && fixed.runs === 2,
    "a corrected call passes; a screen without permissions, which it does not have yet, is no fault",
    fixed.res.error,
  );
  const stubborn = await build([FAILED], { maxRounds: 5 });
  ok(
    stubborn.res.ok && stubborn.runs === 2 && stubborn.prompts.length === 2,
    "one that stays wrong does not fail the build: it is found again after the approval",
    `${stubborn.res.error} ${stubborn.runs}`,
  );
  ok((await build(["crash"])).res.ok, "nor does a run that could not happen");
  let round = 0;
  const wrecked = await build([FAILED], {
    reprompt: async (worktree) => void (++round && writeFileSync(join(worktree, "src", "app.js"), "export const init = () => {")),
  });
  ok(
    wrecked.res.ok && round === 2,
    "nor an agent that breaks the app over it: the bundle from before is taken",
    `${wrecked.res.error} ${round}`,
  );
  const granted = { storage: "own", connector: { name: "mail", allow: { tools: [] } } };
  const change = await build([FAILED], { probe: { net: false, ai: false, connector: true }, approvedCaps: granted });
  ok(
    change.res.ok && change.prompts.length > 0,
    "a change to an installed app is made although its connector fails",
    `${change.res.error} ${change.prompts.length}`,
  );
}

cleanupTestDirs();
console.log(`\n${pass}/${pass + fail} checks passed`);
process.exit(fail ? 1 : 0);
