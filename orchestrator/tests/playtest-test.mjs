// Tests for the PLAYTEST harness (docs/playtest.md, build-loop leg 1). Like sched-runtime-test.mjs we use
// plain-JS fixtures that honour the jco instantiate() contract — the worker import()s app.js and calls
// instantiate(getCoreModule, imports) → {init,onEvent}, so a JS module exercises the exact capture / step /
// mock / timeout paths without the WASM toolchain. The fixtures mirror the cases the one-frame pipeline got
// wrong, to prove the harness catches what a screenshot missed.
// Run: node orchestrator/tests/playtest-test.mjs   (needs node 22)
import "./test-env.mjs"; // FIRST: throwaway folders + the write guard
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runPlaytest, flowToScript, deriveSmokeScript } from "../runtime/playtest.mjs";

const root = mkdtempSync(join(tmpdir(), "pai-playtest-"));
const results = [];
const check = (n, c, x = "") => {
  results.push(!!c);
  console.log(`${c ? "ok  " : "FAIL"}  ${n}${x ? "  — " + x : ""}`);
};

// Tripwire: the driver must NEVER touch the real network (it answers from mocks). If anything on the main
// thread calls fetch during a run, this flips.
let realFetchCalled = false;
globalThis.fetch = async () => {
  realFetchCalled = true;
  return { status: 200, text: async () => "" };
};

const web = (id, src) => {
  const dir = join(root, id, "web");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "app.js"), src);
  return dir;
};

// ── fixtures ───────────────────────────────────────────────────────────────
const COUNTDOWN = (tickSource) => `export function instantiate(g, imports){
  let remaining = null;
  const fmt = (s) => { if (s<0) s=0; const m=Math.floor(s/60), ss=s%60; return (m<10?"0":"")+m+":"+(ss<10?"0":"")+ss; };
  const render = () => imports["pai:os/view"].present(JSON.stringify({style:"",root:{t:"div",ch:[
    {t:"span",txt:"còn "+(remaining==null?"15:00":fmt(remaining))},
    {t:"button",c:"start-btn",x:{click:"start"},txt:"Bắt đầu"}
  ]}}));
  return { init(){ render(); }, onEvent(j){ const e=JSON.parse(j);
    if (e.source==="view" && e.action==="start"){ remaining=900; render(); }
    else if (e.source==="${tickSource}"){ if (remaining!=null && remaining>0){ remaining--; render(); } }
  } };
}`;

const NOTE = `export function instantiate(g, imports){
  let items=[];
  const render=()=>imports["pai:os/view"].present(JSON.stringify({style:"",root:{t:"div",ch:[
    {t:"input",a:{name:"text",placeholder:"ghi chú mới"}}, {t:"button",x:{click:"add"},txt:"Thêm"},
    ...items.map((it,i)=>({t:"div",c:"item",k:"i"+i,txt:it}))
  ]}}));
  return { init(){ render(); }, onEvent(j){ const e=JSON.parse(j);
    if (e.source==="view" && e.action==="add"){ const t=(e.values&&e.values.text)||""; if(t){ items.push(t);
      imports["pai:os/data"].commit(JSON.stringify([{kind:"create",type:"note",data:{text:t}}])); render(); } }
  } };
}`;

const MOVER = `export function instantiate(g, imports){
  let x=50, dir=1;
  const draw=()=>imports["pai:os/canvas"].present(JSON.stringify({w:320,h:100,ops:[
    {op:"clear",color:"#000"}, {op:"sprite",x:x,y:40,scale:4,rows:["11","11"],palette:{"1":"#fff"}}
  ]}));
  return { init(){ draw(); }, onEvent(j){ const e=JSON.parse(j);
    if (e.source==="pointer"){ dir = e.x>160?1:-1; }
    else if (e.source==="timer"){ x += dir*5; draw(); }
  } };
}`;

const NETAPP = `export function instantiate(g, imports){
  let nid=null;
  const render=(txt)=>imports["pai:os/view"].present(JSON.stringify({style:"",root:{t:"div",txt:txt}}));
  return { init(){ render("idle"); }, onEvent(j){ const e=JSON.parse(j);
    if (e.source==="view" && e.action==="load"){ nid=imports["pai:os/net"].get("https://api.example.com/x"); }
    else if (e.source==="net" && e.id===nid){ if(e.error){render("err");return;}
      imports["pai:os/data"].commit(JSON.stringify([{kind:"create",type:"reading",data:{v:e.body}}])); render("got "+e.body); }
  } };
}`;

const HANG = `export function instantiate(g, imports){ return { init(){}, onEvent(j){ if(JSON.parse(j).source==="view"){ while(true){} } } }; }`;

// LYING fixtures — apps that LOOK successful but don't do the real work. The harness must catch them, so a
// green playtest provably means the effect happened (Octopus "mark only when a verifier passes").
// view-only: echoes the typed text into the view (text assert passes) but NEVER commits the entity.
const LIAR_VIEW_ONLY = `export function instantiate(g, imports){
  let items=[];
  const render=()=>imports["pai:os/view"].present(JSON.stringify({style:"",root:{t:"div",ch:[
    {t:"input",a:{name:"text",placeholder:"ghi chú mới"}}, {t:"button",x:{click:"add"},txt:"Thêm"},
    ...items.map((it,i)=>({t:"div",c:"item",k:"i"+i,txt:it}))
  ]}}));
  return { init(){ render(); }, onEvent(j){ const e=JSON.parse(j);
    if (e.source==="view" && e.action==="add"){ const t=(e.values&&e.values.text)||""; if(t){ items.push(t); /* LIE: never commits data */ render(); } }
  } };
}`;
// static-success: ignores every event; a "saved" message is baked into the initial render.
const LIAR_STATIC = `export function instantiate(g, imports){
  const render=()=>imports["pai:os/view"].present(JSON.stringify({style:"",root:{t:"div",ch:[
    {t:"input",a:{name:"text",placeholder:"ghi chú mới"}}, {t:"button",x:{click:"add"},txt:"Thêm"},
    {t:"div",c:"item",txt:"Đã lưu: mua sữa"}
  ]}}));
  return { init(){ render(); }, onEvent(j){ /* LIE: ignores everything; success is hardcoded */ } };
}`;
// Crash/hang on a click — the mechanical floor the auto-derived smoke flow must catch.
const CRASH_CLICK = `export function instantiate(g, imports){
  const render=()=>imports["pai:os/view"].present(JSON.stringify({style:"",root:{t:"div",ch:[{t:"button",x:{click:"boom"},txt:"Nổ"}]}}));
  return { init(){ render(); }, onEvent(j){ const e=JSON.parse(j); if(e.action==="boom"){ throw new Error("boom"); } } };
}`;
const HANG_CLICK = `export function instantiate(g, imports){
  const render=()=>imports["pai:os/view"].present(JSON.stringify({style:"",root:{t:"div",ch:[{t:"button",x:{click:"go"},txt:"Chạy"}]}}));
  return { init(){ render(); }, onEvent(j){ const e=JSON.parse(j); if(e.source==="view"){ while(true){} } } };
}`;
// Connector app: declares the connector cap, calls a tool, renders the async result from on_event.
const CONNAPP = `export function instantiate(g, imports){
  let out="idle", reqid=null;
  const render=()=>imports["pai:os/view"].present(JSON.stringify({style:"",root:{t:"div",ch:[
    {t:"button",x:{click:"go"},txt:"Gọi"}, {t:"div",c:"out",txt:out}
  ]}}));
  return { init(){ render(); }, onEvent(j){ const e=JSON.parse(j);
    if (e.source==="view" && e.action==="go"){ reqid=imports["pai:os/connector"].request("mock", JSON.stringify({action:"call",tool:"echo",args:{text:"hi"}})); }
    else if (e.source==="connector" && e.id===reqid){ out = e.ok ? ("got:"+JSON.stringify(e.result)) : ("err:"+e.error); render(); }
  } };
}`;
// Context app: declares the context cap, reads the owner-approved pack synchronously, renders it.
const CTXAPP = `export function instantiate(g, imports){
  const pack = imports["pai:os/context"].get() || "(empty)";
  const render=()=>imports["pai:os/view"].present(JSON.stringify({style:"",root:{t:"div",ch:[{t:"div",c:"ctx",txt:"ctx:"+pack}]}}));
  return { init(){ render(); }, onEvent(j){} };
}`;
// Location app: asks where the device is on a tap, shows the place or the refusal.
const LOCAPP = `export function instantiate(g, imports){
  let out="idle", reqid=null;
  const render=()=>imports["pai:os/view"].present(JSON.stringify({style:"",root:{t:"div",ch:[{t:"button",x:{click:"go"},txt:"Go"},{t:"div",txt:out}]}}));
  return { init(){ render(); }, onEvent(j){ const e=JSON.parse(j);
    if (e.source==="view" && e.action==="go"){ reqid=imports["pai:os/location"].request(); }
    else if (e.source==="location" && e.id===reqid){ out = e.ok ? ("at:"+e.lat+","+e.lon) : ("err:"+e.error); render(); }
  } };
}`;

try {
  // ── A: countdown advances — the whole thesis ──
  const goodCd = web("cd-good", COUNTDOWN("timer"));
  let r = await runPlaytest({ webDir: goodCd, caps: {}, script: [{ act: "start" }, { ticks: 5 }, { expectText: "14:55" }] });
  check("A: correct countdown reaches 14:55 after 5 ticks", r.ok, JSON.stringify(r.steps.find((s) => s.step.expectText)?.detail || ""));

  const buggyCd = web("cd-bug", COUNTDOWN("tick")); // the real bug: checks source=="tick" (never fires)
  r = await runPlaytest({ webDir: buggyCd, caps: {}, script: [{ act: "start" }, { ticks: 5 }, { expectText: "14:55" }] });
  check("A: buggy countdown FAILS the 14:55 assert (harness catches the freeze)", !r.ok);
  r = await runPlaytest({ webDir: buggyCd, caps: {}, script: [{ act: "start" }, { ticks: 5 }, { expectText: "15:00" }] });
  check("A: buggy countdown is provably frozen at 15:00", r.ok);

  // ── B: a view action mutates state AND makes a real data commit ──
  const note = web("note", NOTE);
  r = await runPlaytest({
    webDir: note,
    caps: { data: { write: ["note"], read: ["note"] } },
    script: [
      { act: "add", values: { text: "mua sữa" } },
      { expectText: "mua sữa" },
      { expectData: { type: "note", whereText: "mua sữa" } },
      { expectNode: { class: "item" } },
    ],
  });
  check(
    "B: action updates view + commits a note entity",
    r.ok,
    r.steps
      .filter((s) => !s.pass)
      .map((s) => JSON.stringify(s.step))
      .join(" "),
  );

  // ── C: canvas movement over ticks (invisible to a screenshot) ──
  const mover = web("mover", MOVER);
  r = await runPlaytest({
    webDir: mover,
    caps: { canvas: true },
    script: [{ tap: { x: 300, y: 40 } }, { ticks: 30 }, { expectMoved: { op: "sprite", axis: "x" } }],
  });
  check("C: sprite moves across ticks", r.ok, r.steps.find((s) => s.step.expectMoved)?.detail || "");

  // ── D: a hung app is hard-killed; the driver survives ──
  const hang = web("hang", HANG);
  const t0 = Date.now();
  r = await runPlaytest({ webDir: hang, caps: {}, script: [{ act: "go" }], timeoutMs: 1500 });
  const dt = Date.now() - t0;
  check("D: hung app times out (not ok)", r.timedOut && !r.ok, r.timedOut ? `${dt}ms` : "no timeout");
  check("D: killed near the wall-clock", dt >= 1400 && dt < 6000, `${dt}ms`);
  r = await runPlaytest({
    webDir: note,
    caps: { data: { write: ["note"], read: ["note"] } },
    script: [{ act: "add", values: { text: "x" } }, { expectText: "x" }],
  });
  check("D: driver still works after a kill", r.ok);

  // ── E: determinism — same script + same mocks ⇒ byte-identical trace ──
  const scriptE = [{ act: "add", values: { text: "mua sữa" } }, { expectText: "mua sữa" }];
  const r1 = await runPlaytest({ webDir: note, caps: { data: { write: ["note"], read: ["note"] } }, script: scriptE });
  const r2 = await runPlaytest({ webDir: note, caps: { data: { write: ["note"], read: ["note"] } }, script: scriptE });
  check("E: traces are byte-identical across runs", JSON.stringify(r1.trace) === JSON.stringify(r2.trace));

  // ── G: flows.json-style click/fill run headless (DOM steps map faithfully) ──
  r = await runPlaytest({
    webDir: note,
    caps: { data: { write: ["note"], read: ["note"] } },
    script: [{ fill: "mua sữa", placeholder: "ghi chú" }, { click: "Thêm" }, { expectText: "mua sữa" }],
  });
  check(
    "G: fill(by placeholder)+click(by text) drive the app",
    r.ok,
    r.steps
      .filter((s) => !s.pass)
      .map((s) => JSON.stringify(s.step))
      .join(" "),
  );
  r = await runPlaytest({ webDir: note, caps: { data: { write: ["note"] } }, script: [{ click: "KhôngCóNút" }] });
  check("G: click on a missing element fails (regression signal)", !r.ok);

  // ── H: flowToScript maps old flow vocab + wait→ticks for tick apps ──
  const sTick = flowToScript({ steps: [{ expect: "x" }, { wait: 3000 }, { click: "go" }] }, { tickEnabled: true });
  check(
    "H: expect→expectText, wait→ticks(3) for a tick app",
    JSON.stringify(sTick) === JSON.stringify([{ expectText: "x" }, { ticks: 3 }, { click: "go" }]),
  );
  const sNoTick = flowToScript({ steps: [{ expect: "x" }, { wait: 3000 }] }, { tickEnabled: false });
  check("H: wait dropped for a non-tick app (settling is automatic)", JSON.stringify(sNoTick) === JSON.stringify([{ expectText: "x" }]));

  // ── I: end-to-end — an AUTHORED flow (converted) catches the countdown bug ──
  const cdFlow = { name: "countdown", steps: [{ click: "Bắt đầu" }, { wait: 5000 }, { expect: "14:55" }] };
  const cdScript = flowToScript(cdFlow, { tickEnabled: true });
  r = await runPlaytest({ webDir: goodCd, caps: {}, script: cdScript });
  check("I: authored flow PASSES on the correct countdown", r.ok);
  r = await runPlaytest({ webDir: buggyCd, caps: {}, script: cdScript });
  check("I: authored flow CATCHES the frozen-tick bug", !r.ok);

  // ── F: no real effects — net served by MOCK, real fetch never touched ──
  const netapp = web("netapp", NETAPP);
  realFetchCalled = false;
  r = await runPlaytest({
    webDir: netapp,
    caps: { net: { hosts: ["api.example.com"] }, data: { write: ["reading"] } },
    mocks: { net: [{ match: "api.example.com", status: 200, body: "42" }] },
    script: [{ act: "load" }, { expectText: "got 42" }, { expectData: { type: "reading", whereText: "42" } }],
  });
  check("F: app received the MOCKED net body + committed it", r.ok);
  check(
    "F: the real network was never called",
    realFetchCalled === false && r.netCalls.length === 1,
    `fetch=${realFetchCalled} netCalls=${r.netCalls.length}`,
  );

  // unmatched mock → the app's error path runs cleanly (no crash)
  r = await runPlaytest({
    webDir: netapp,
    caps: { net: { hosts: ["api.example.com"] }, data: { write: ["reading"] } },
    script: [{ act: "load" }, { expectText: "err" }],
  });
  check("F: unmatched net mock → app error path, run completes", r.ok);

  // ── J: LYING fixtures — a green playtest must mean the REAL effect happened, not just a success-looking
  //       view. Proves the data assertion can't be fooled by a faker (verifier-gated "done").
  const liarView = web("liar-view", LIAR_VIEW_ONLY);
  r = await runPlaytest({
    webDir: liarView,
    caps: { data: { write: ["note"], read: ["note"] } },
    script: [{ act: "add", values: { text: "mua sữa" } }, { expectText: "mua sữa" }],
  });
  check("J: view-only liar still PASSES a pure text assert (so text alone is NOT proof)", r.ok);
  r = await runPlaytest({
    webDir: liarView,
    caps: { data: { write: ["note"], read: ["note"] } },
    script: [{ act: "add", values: { text: "mua sữa" } }, { expectData: { type: "note", whereText: "mua sữa" } }],
  });
  check("J: expectData CATCHES the view-only liar (it never committed)", !r.ok);

  const liarStatic = web("liar-static", LIAR_STATIC);
  r = await runPlaytest({
    webDir: liarStatic,
    caps: { data: { write: ["note"], read: ["note"] } },
    script: [{ act: "add", values: { text: "cà phê" } }, { expectText: "cà phê" }],
  });
  check("J: static-success liar CAUGHT — it can't echo a runtime value it ignored", !r.ok);
  r = await runPlaytest({
    webDir: liarStatic,
    caps: { data: { write: ["note"], read: ["note"] } },
    script: [{ act: "add", values: { text: "mua sữa" } }, { expectData: { type: "note", whereText: "mua sữa" } }],
  });
  check("J: static-success liar CAUGHT by expectData (nothing committed)", !r.ok);

  // ── K: auto-derived SMOKE flow (apps ship no flows.json) — agent-independent mechanical floor: render,
  //       click each control once, tick, assert no panic/throw/freeze. This is what makes playtest bite on
  //       every real build, not just the (nonexistent) apps with authored flows.
  let sm = await deriveSmokeScript({ webDir: note, caps: { data: { write: ["note"], read: ["note"] } } });
  check(
    "K: smoke derives a script that exercises the app's own action",
    sm.script.some((s) => s.act === "add"),
  );
  r = await runPlaytest({ webDir: note, caps: { data: { write: ["note"], read: ["note"] } }, script: sm.script });
  check(
    "K: smoke PASSES on a healthy app",
    r.ok,
    r.steps
      .filter((s) => !s.pass)
      .map((s) => JSON.stringify(s.step))
      .join(" "),
  );

  const crash = web("crash-click", CRASH_CLICK);
  sm = await deriveSmokeScript({ webDir: crash, caps: {} });
  r = await runPlaytest({ webDir: crash, caps: {}, script: sm.script });
  check("K: smoke CATCHES throw-on-click (expectNoPanic fails)", !r.ok);

  const hangClick = web("hang-click", HANG_CLICK);
  sm = await deriveSmokeScript({ webDir: hangClick, caps: {} });
  r = await runPlaytest({ webDir: hangClick, caps: {}, script: sm.script, timeoutMs: 1500 });
  check("K: smoke CATCHES hang-on-click (timeout)", r.timedOut && !r.ok);

  // ── L: PROPERTY-BASED determinism — random event scripts must replay byte-identically (fixed seed;
  //       the Octopus gate_trace_properties analog). Section E was ONE case; this fuzzes 30.
  {
    let s = 0x0c709005 >>> 0;
    const rand = () => {
      s = (s * 1664525 + 1013904223) >>> 0;
      return s / 4294967296;
    };
    const caps = { data: { write: ["note"], read: ["note"] } };
    let detPass = true,
      mismatch = "";
    for (let i = 0; i < 30 && detPass; i++) {
      const steps = [];
      for (let k = 0, n = 1 + Math.floor(rand() * 6); k < n; k++) {
        const roll = rand();
        if (roll < 0.5) steps.push({ act: "add", values: { text: "t" + i + "_" + k } });
        else if (roll < 0.8) steps.push({ ticks: 1 + Math.floor(rand() * 5) });
        else steps.push({ fill: "t" + i + "_" + k, placeholder: "ghi chú" });
      }
      const a = await runPlaytest({ webDir: note, caps, script: steps });
      const b = await runPlaytest({ webDir: note, caps, script: steps });
      if (JSON.stringify(a.trace) !== JSON.stringify(b.trace)) {
        detPass = false;
        mismatch = JSON.stringify(steps);
      }
    }
    check("L: 30 random scripts each replay byte-identically", detPass, mismatch);
  }

  // ── M: connector cap — an app declares it, calls a tool, and receives the result via on_event (the full
  //       app-side import surface, headless, mocked). Proves the connector plumbing end-to-end app-side.
  const conn = web("conn", CONNAPP);
  r = await runPlaytest({
    webDir: conn,
    caps: { connector: { name: "mock" } },
    mocks: { connector: [{ match: "echo", ok: true, result: { content: [{ type: "text", text: "echo:hi" }] } }] },
    script: [{ act: "go" }, { expectText: "got:" }, { expectText: "echo:hi" }],
  });
  check(
    "M: app calls connector + receives the mocked result via on_event",
    r.ok,
    r.steps
      .filter((s) => !s.pass)
      .map((s) => JSON.stringify(s.step))
      .join(" "),
  );
  // error path surfaces to the app
  r = await runPlaytest({
    webDir: conn,
    caps: { connector: { name: "mock" } },
    mocks: { connector: [{ match: "echo", ok: false, error: "tool not allowed" }] },
    script: [{ act: "go" }, { expectText: "err:tool not allowed" }],
  });
  check("M: connector error reaches the app", r.ok);

  // ── N: context cap — the app reads its owner-approved context pack via context::get() (synchronous,
  //       injected by the shell at start). Empty when the owner approved none.
  const ctxApp = web("ctx", CTXAPP);
  r = await runPlaytest({
    webDir: ctxApp,
    caps: { context: true },
    context: "Viết ngắn gọn, lịch sự.",
    script: [{ expectText: "ctx:Viết ngắn gọn, lịch sự." }],
  });
  check(
    "N: app receives the approved context pack",
    r.ok,
    r.steps
      .filter((s) => !s.pass)
      .map((s) => JSON.stringify(s.step))
      .join(" "),
  );
  r = await runPlaytest({ webDir: ctxApp, caps: { context: true }, script: [{ expectText: "ctx:(empty)" }] });
  check("N: no approved pack → context::get() returns empty", r.ok);

  // ── O: location cap — async like net; the harness answers a fixed place, or the script's refusal.
  const locApp = web("loc", LOCAPP);
  r = await runPlaytest({
    webDir: locApp,
    caps: { location: { precise: false } },
    script: [{ act: "go" }, { expectText: "at:21.03,105.85" }],
  });
  check(
    "O: app receives the device's place",
    r.ok,
    r.steps
      .filter((s) => !s.pass)
      .map((s) => JSON.stringify(s.step))
      .join(" "),
  );
  r = await runPlaytest({
    webDir: locApp,
    caps: { location: { precise: false } },
    mocks: { location: { ok: false, error: "refused" } },
    script: [{ act: "go" }, { expectText: "err:refused" }],
  });
  check("O: a refusal reaches the app", r.ok);
  r = await runPlaytest({ webDir: locApp, caps: {}, script: [{ act: "go" }, { expectText: "idle" }] });
  check(
    "O: without the grant the app has no location interface",
    /pai:os\/location|undefined/.test(JSON.stringify(r.trace)),
    JSON.stringify(r.trace).slice(0, 200),
  );
} catch (e) {
  check(
    "exception",
    false,
    String((e && e.stack) || e)
      .split("\n")
      .slice(0, 3)
      .join(" | "),
  );
} finally {
  rmSync(root, { recursive: true, force: true });
}

const passed = results.filter(Boolean).length;
console.log(`\n${passed}/${results.length} checks passed`);
process.exit(passed === results.length ? 0 : 1);
