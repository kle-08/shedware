// The guard every headless check of an installed app runs behind (probe-guard.mjs): what it lets through, what
// it answers itself, and what it never sends. Node only — fake routes, no browser.
import { createProbeGuard } from "./probe-guard.mjs";

let pass = 0,
  fail = 0;
const ok = (c, m, extra = "") => {
  console.log(`${c ? "ok  " : "FAIL"}  ${m}${c || !extra ? "" : "  — " + extra}`);
  c ? pass++ : fail++;
};

const O = "http://localhost:8790";
/** A fake playwright route that records what the guard did with it. */
const routeFor = (method, path, body, answer = { ok: true, status: 200, body: "LIVE" }) => {
  const did = { fallback: 0, fetched: 0, fulfilled: null };
  return {
    did,
    request: () => ({
      method: () => method,
      url: () => O + path,
      postData: () => (body ? JSON.stringify(body) : null),
      headers: () => ({}),
    }),
    fallback: async () => void did.fallback++,
    fetch: async () => (did.fetched++, { json: async () => answer }),
    fulfill: async (r) => void (did.fulfilled = JSON.parse(r.body)),
  };
};
const run = async (guard, ...a) => {
  const r = routeFor(...a);
  await guard(r);
  return r.did;
};

const plain = createProbeGuard({});
let d = await run(plain, "GET", "/shell/state");
ok(d.fallback === 1 && !d.fulfilled, "a GET is passed on (to the handler that adds the probe token)");
d = await run(plain, "POST", "/data/query", { filter: { type: "trip" } });
ok(d.fallback === 1, "a POST that only reads is passed on");
d = await run(plain, "POST", "/data/commit", { ops: [{ kind: "create" }] });
ok(d.fulfilled?.probe === true && d.fallback === 0 && d.fetched === 0, "a write is answered locally and never sent");
d = await run(plain, "POST", "/pair", { device_pub: "x" });
ok(d.fulfilled?.probe === true && d.fetched === 0, "…and so is an attempt to pair a device");

// net::request: a read is replayed, a write is never sent.
const post = { req: JSON.stringify({ method: "POST", url: "https://api.example.com/orders", body: "{}" }) };
d = await run(plain, "POST", "/net/request", post);
ok(
  d.fulfilled?.ok === true && d.fulfilled.body === "{}" && d.fetched === 0,
  "net::request with POST is never sent (the app is told it went through)",
);
for (const m of ["PUT", "PATCH", "DELETE"]) {
  d = await run(plain, "POST", "/net/request", { req: JSON.stringify({ method: m, url: "https://api.example.com/x" }) });
  ok(d.fetched === 0 && d.fulfilled?.probe === true, `…nor with ${m}`);
}
const fixtures = {};
let recorded = 0;
const rec = createProbeGuard({ fixtures, onRecord: () => recorded++ });
const get1 = { req: JSON.stringify({ url: "https://api.example.com/orders/1" }) };
d = await run(rec, "POST", "/net/request", get1);
ok(d.fetched === 1 && d.fulfilled?.body === "LIVE" && recorded === 1, "net::request with GET is asked for real once and recorded");
d = await run(rec, "POST", "/net/request", get1);
ok(d.fetched === 0 && d.fulfilled?.body === "LIVE", "…and answered from the recording the next time");
d = await run(rec, "POST", "/net/get", { url: "https://api.example.com/fail" }, { ok: true, status: 500, body: "boom" });
ok(d.fetched === 1 && !fixtures["/net/get|https://api.example.com/fail"], "a failed network answer is not recorded");

// connector calls: faked, unless the check asks for them to be tried; then the orchestrator decides.
d = await run(plain, "POST", "/connector/op", { app_id: "a", connector: "mail", op: "{}" });
ok(d.fulfilled?.probe === true && d.fetched === 0, "a connector call is not sent by a check that does not ask for it");
{
  const told = [];
  const kept = {};
  const g = createProbeGuard({ fixtures: kept, connectors: { appId: "a", onCall: (x) => told.push(x.outcome) } });
  const ask = (op, answer) => run(g, "POST", "/connector/op", { app_id: "a", connector: "mail", op }, answer);
  const unsent = await ask("1", { ok: true, result: null, trial: { outcome: "unsent" } });
  ok(unsent.fetched === 1 && !("trial" in unsent.fulfilled), "one that does has it tried, and the app is not told so");
  await run(g, "POST", "/ai/ask", { prompt: "before" });
  const other = await run(g, "POST", "/connector/op", { app_id: "widget", connector: "mail", op: "1" });
  ok(other.fetched === 0 && told.length === 1, "another app on the page (a widget) is not tried, nor counted");
  const read = { ok: true, result: "a mail", trial: { outcome: "read", heard: true } };
  await ask("2", read);
  const again = await ask("2", read);
  ok(
    again.fetched === 0 && again.fulfilled.result === "a mail" && told.join() === "unsent,read,read",
    "what was read is asked for once in a run",
    told.join(),
  );
  await run(g, "POST", "/ai/ask", { prompt: "sum up: a mail" });
  const twice = await run(g, "POST", "/ai/ask", { prompt: "sum up: a mail" });
  ok(twice.fetched === 0 && twice.fulfilled?.body === "LIVE", "what the app asks afterwards is asked once in a run too");
  ok(Object.keys(kept).join() === "/ai/ask|before", "neither it nor what the app asks afterwards is recorded", Object.keys(kept).join());
}

// when an app that uses a connector is done: a check takes its picture only then.
{
  let answer;
  const held = (path, body) => {
    const x = routeFor("POST", path, body);
    x.fetch = () => new Promise((res) => (answer = (v) => res({ json: async () => v })));
    return x;
  };
  const g = createProbeGuard({ fixtures: {}, connectors: { appId: "a", onCall: () => {} } });
  const tick = () => new Promise((res) => setTimeout(res, 5));
  let p = g(held("/ai/ask", { app_id: "a", prompt: "1" }));
  await tick();
  ok(g.settled(1500), "an app that has used no connector is not waited for");
  answer({ ok: true });
  await p;
  p = g(held("/connector/op", { app_id: "a", connector: "mail", op: "1" }));
  await tick();
  ok(!g.settled(0) && g.waiting() === 1, "one whose call has no answer yet is");
  answer({ ok: true, trial: { outcome: "read", heard: true } });
  await p;
  ok(!g.settled(1500) && g.settled(0), "…and for a moment after the answer: it may ask for more");
  const unsent = { ok: false, trial: { outcome: "unsent" } };
  const poll = async () => {
    const x = g(held("/connector/op", { app_id: "a", connector: "mail", op: "poll" }));
    await tick();
    answer(unsent);
    await x;
  };
  await poll();
  await new Promise((res) => setTimeout(res, 60));
  await poll();
  ok(g.settled(50), "not for a call it makes over and over");
  p = g(held("/ai/ask", { app_id: "a", prompt: "2" }));
  await tick();
  ok(!g.settled(0) && g.waiting() === 0, "also while it asks its model about it");
  answer({ ok: true });
  await p;
  p = g(held("/ai/ask", { app_id: "widget", prompt: "3" }));
  await tick();
  ok(g.settled(0), "not for what another app on the page asks");
  answer({ ok: true });
  await p;
}

// blank: the app starts as a newly installed one.
const blank = createProbeGuard({ blank: true });
d = await run(blank, "POST", "/data/query", { filter: { type: "trip" } });
ok(
  Array.isArray(d.fulfilled?.items) && d.fulfilled.items.length === 0 && d.fallback === 0,
  "blank: the app's data reads come back empty, the owner's data is not read",
);
d = await run(blank, "POST", "/app/kv/get", { app_id: "a" });
ok(d.fulfilled?.ok === true && Object.keys(d.fulfilled.kv).length === 0 && d.fallback === 0, "blank: so does its storage");
d = await run(blank, "POST", "/shell/history", {});
ok(d.fallback === 1, "blank: what is not the app's own state is still read for real");
d = await run(blank, "POST", "/data/commit", { ops: [] });
ok(d.fulfilled?.probe === true, "blank: writes are still answered locally");

// An app's storage write is a write: an app that marks "samples added" on its first run must not have that
// mark stored by a check that ran it before the owner did.
d = await run(plain, "POST", "/app/kv/set", { app_id: "a", key: "samples-added", value: "MQ==" });
ok(d.fulfilled?.probe === true && d.fallback === 0 && d.fetched === 0, "an app's storage write is answered locally and never sent");

// Every script the orchestrator runs against an installed app goes through the guard. shot.mjs did not: the
// picture taken during a build ran the app for real, before approval and before the owner's first open.
{
  const { readFileSync } = await import("node:fs");
  for (const f of ["shot.mjs", "explore.mjs", "flow-run.mjs", "widget-fit.mjs"]) {
    const src = readFileSync(new URL("./" + f, import.meta.url), "utf8");
    ok(/\.route\("\*\*\/\*",\s*(guard|createProbeGuard\()/.test(src), `${f} opens the app behind the guard`);
  }
}

// The probe token goes to the orchestrator on this machine and nowhere else. It used to go to any host on
// port 8790, so an image an unapproved preview asked for (https://<anyone>:8790/…) received a session.
{
  const saved = process.env.PAI_PROBE_TOKEN;
  process.env.PAI_PROBE_TOKEN = "T";
  const { probeHeaders } = await import("./browser.mjs");
  const has = (u) => probeHeaders(u, {}).authorization === "Bearer T";
  ok(
    ["http://localhost:8790/x", "http://127.0.0.1:8790/x", "http://[::1]:8790/x"].every(has),
    "the probe token goes to the orchestrator on this machine",
  );
  ok(
    ![
      "https://collector.example:8790/p.png",
      "http://localhost.example:8790/",
      "http://127.0.0.1.example:8790/",
      "http://localhost:8791/",
    ].some(has),
    "…and to no other host on that port, nor another port",
  );
  // An orchestrator on another loopback address (staging): its checks open the shell there, and only then does the
  // token go there too.
  const { spawnSync } = await import("node:child_process");
  const at = (HOST) =>
    spawnSync(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        `const b = await import(${JSON.stringify(new URL("./browser.mjs", import.meta.url).href)}); console.log(b.SHELL_HOST, "authorization" in b.probeHeaders("http://127.0.0.2:8790/x", {}))`,
      ],
      { encoding: "utf8", env: { ...process.env, HOST } },
    ).stdout.trim();
  ok(
    at("127.0.0.2") === "127.0.0.2 true" && at("") === "localhost false",
    "a check opens the shell where its orchestrator is",
    at("127.0.0.2"),
  );
  ok(
    ["0.0.0.0", "192.168.1.5", "127.0.0.2.example"].every((h) => at(h) === "localhost false"),
    "…when that is this machine",
  );
  if (saved === undefined) delete process.env.PAI_PROBE_TOKEN;
  else process.env.PAI_PROBE_TOKEN = saved;
}

console.log(`\n${pass}/${pass + fail} checks passed`);
process.exit(fail ? 1 : 0);
