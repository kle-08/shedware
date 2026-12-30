// Main-thread driver for the PLAYTEST harness (docs/playtest.md, build-loop leg 1). It wakes an app in a
// disposable worker_thread (playtest-worker.mjs), drives it through a declarative SCRIPT, answers the app's
// net/ai/files calls from a deterministic MOCK table (never the real handlers — a playtest is offline,
// free, and side-effect-free), collects a per-step TRACE of what the app actually did, and evaluates
// asserts against the captured view-tree / canvas scene / data commits. A wall-clock timeout + terminate()
// is the only reliable interrupt for a hung app (Node WASM has no fuel/epoch interruption).
//
// This is the reusable "run + observe" primitive: the build/modify loop (leg 3), self-check, a CI sweep
// over installed apps' flows.json, and a master "does app X do Y?" verify tool all call runPlaytest().
import { Worker } from "node:worker_threads";
import { existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { declsNear } from "./app-imports.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const WORKER = join(HERE, "playtest-worker.mjs");

// ---- tiny view-tree / scene readers (what the asserts inspect) ----
const parse = (s) => {
  try {
    return JSON.parse(s);
  } catch {
    return null;
  }
};

// Collect all text in a view doc ({style, root}) — the concatenated txt fields.
const viewText = (docStr) => {
  const doc = parse(docStr);
  if (!doc) return "";
  const out = [];
  const walk = (n) => {
    if (!n || typeof n !== "object") return;
    if (n.txt != null) out.push(String(n.txt));
    for (const c of n.ch || []) walk(c);
  };
  walk(doc.root || doc);
  return out.join(" ");
};
// All text drawn in a canvas scene ({w,h,ops}) — text ops' .text.
const sceneText = (sceneStr) => {
  const sc = parse(sceneStr);
  if (!sc) return "";
  return (sc.ops || [])
    .filter((o) => o.op === "text")
    .map((o) => String(o.text ?? ""))
    .join(" ");
};
// First op of a given type in a scene (default "sprite") — used to track an element's position.
const firstOp = (sceneStr, op) => {
  const sc = parse(sceneStr);
  if (!sc) return null;
  return (sc.ops || []).find((o) => o.op === op) || null;
};
// Does a node with class containing `cls` (and/or attr key) exist in the view doc?
const hasNode = (docStr, { class: cls, attr }) => {
  const doc = parse(docStr);
  if (!doc) return false;
  let found = false;
  const walk = (n) => {
    if (found || !n || typeof n !== "object") return;
    if (cls && typeof n.c === "string" && n.c.split(/\s+/).includes(cls)) found = true;
    if (attr && n.a && Object.prototype.hasOwnProperty.call(n.a, attr)) found = true;
    for (const c of n.ch || []) walk(c);
  };
  walk(doc.root || doc);
  return found;
};
// The action to fire when "clicking" the element whose visible text contains `text` — the node's own
// x.click (or first x handler), else the nearest ancestor's (text can live in a child of the clickable).
const findAction = (docStr, text) => {
  const doc = parse(docStr);
  if (!doc) return null;
  let result = null;
  const walk = (n, inherited) => {
    if (result != null || !n || typeof n !== "object") return;
    const act = (n.x && (n.x.click ?? Object.values(n.x)[0])) ?? inherited;
    if (n.txt != null && String(n.txt).includes(text) && act != null) {
      result = act;
      return;
    }
    for (const c of n.ch || []) walk(c, act);
  };
  walk(doc.root || doc, null);
  return result;
};
// What a tile asks its app to open at when the element whose text contains `text` is tapped: the node's own
// `open-app` attribute, else the nearest ancestor's. "" = just open the app; null = the element opens nothing.
const findOpen = (docStr, text) => {
  const doc = parse(docStr);
  if (!doc) return null;
  let result = null;
  const walk = (n, inherited) => {
    if (result != null || !n || typeof n !== "object") return;
    const item = n.a && typeof n.a["open-app"] === "string" ? n.a["open-app"] : inherited;
    if (n.txt != null && String(n.txt).includes(text) && item != null) {
      result = item;
      return;
    }
    for (const c of n.ch || []) walk(c, item);
  };
  walk(doc.root || doc, null);
  return result;
};
// The `name` of the input to "fill": the one whose placeholder contains `placeholder`, else the first input.
const findInputName = (docStr, placeholder) => {
  const doc = parse(docStr);
  if (!doc) return null;
  let result = null,
    first = null;
  const walk = (n) => {
    if (result != null || !n || typeof n !== "object") return;
    if (n.t === "input" || n.t === "textarea") {
      const a = n.a || {};
      if (first == null) first = a.name || null;
      if (placeholder && a.placeholder && String(a.placeholder).includes(placeholder)) {
        result = a.name || null;
        return;
      }
    }
    for (const c of n.ch || []) walk(c);
  };
  walk(doc.root || doc);
  return placeholder ? (result ?? first) : first;
};

/**
 * Convert an authored flows.json flow into a headless playtest script. Old DOM steps map faithfully:
 * {expect}→{expectText}; {wait:ms}→{ticks} for a tick-enabled app (headless has no wall clock — settling
 * is automatic, so a plain wait is dropped for non-tick apps); click/fill/expectGone and the new
 * ticks/act/tap/expect* vocab pass through. So an app's existing flows run headless with no re-authoring.
 */
export const flowToScript = (flow, { tickEnabled = false } = {}) => {
  const out = [];
  for (const s of (flow && flow.steps) || []) {
    if ("expect" in s && !("expectText" in s)) out.push({ expectText: s.expect });
    else if ("wait" in s && !("ticks" in s)) {
      if (tickEnabled) out.push({ ticks: Math.max(1, Math.round((Number(s.wait) || 0) / 1000)) });
    } else out.push(s);
  }
  return out;
};

/**
 * Run an app through a scripted playtest.
 * @param {Object} o
 * @param {string}   o.webDir      bundle web/ dir (contains app.js + any core wasm)
 * @param {Object}   o.caps        granted capabilities (gates which imports exist)
 * @param {Array}    [o.script]    the step list (see docs/playtest.md)
 * @param {Object}   [o.storage]   seed KV
 * @param {Array}    [o.entities]  entity snapshot the app may read
 * @param {Object}   [o.mocks]     { net:[{match,status,body}], ai:[{match,text}], files:[{match,ok,content,keys}], player:[{match,duration,timeupdates,error,noEnded}] }
 * @param {number}   [o.timeoutMs] wall-clock cap (default 15000)
 * @param {number}   [o.startEpoch]
 * @param {Object}   [o.decls]     the app's declared data types (default: read from the manifest.toml next to
 *                                 the bundle); a commit that does not fit is refused, as the real store does
 * @returns {Promise<{ok:boolean, steps:Array, trace:Array, panic:?string, timedOut:boolean}>}
 */
export const runPlaytest = async ({
  webDir,
  caps,
  script = [],
  storage = {},
  entities = [],
  mocks = {},
  timeoutMs = 15000,
  startEpoch = 1700000000000,
  context = "",
  decls = null,
}) => {
  if (!existsSync(join(webDir, "app.js")))
    return { ok: false, error: "missing bundle", steps: [], trace: [], panic: null, timedOut: false };

  const netMocks = [...(mocks.net || [])];
  const aiMocks = [...(mocks.ai || [])];
  const fileMocks = [...(mocks.files || [])];
  const bucketMocks = [...(mocks.bucket || [])];
  const connectorMocks = [...(mocks.connector || [])];
  const playerMocks = [...(mocks.player || [])];
  let playerRate = 1; // what the app last set with player::set-rate: every mocked player event carries it
  // One fixed place unless the script says otherwise ({ok:false,error} tries the refusal path).
  const locationMock = mocks.location || { ok: true, lat: 21.03, lon: 105.85, accuracy: 1000 };

  return await new Promise((resolve) => {
    const worker = new Worker(WORKER, {
      workerData: { webDir, caps, storage, entities, startEpoch, context, decls: decls || declsNear(webDir) },
      resourceLimits: { maxOldGenerationSizeMb: 128 },
    });

    const steps = []; // { step, pass, detail }
    const trace = []; // { step, view, frame, commits, logs, threw }
    const allCommits = []; // every create/patch/archive op across the run
    const allFrames = []; // every captured scene string (for expectMoved first↔last)
    const netCalls = []; // urls the app tried (for the "no real effects" check)
    const latest = { view: null, ui: null, frame: null };
    let curCommits = [],
      curLogs = [],
      curThrew = null;
    let bootLogs = []; // logs emitted during init() (before the first driven step)
    let pendingValues = {}; // inputs "filled" since the last action, applied to the next act/click (as the shell does)

    let settled = false,
      timedOut = false,
      panic = null;
    let resolveStep = null,
      resolveReady = null;

    const finish = (ok) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (resolveStep) {
        const r = resolveStep;
        resolveStep = null;
        r({ aborted: true });
      }
      if (resolveReady) {
        const r = resolveReady;
        resolveReady = null;
        r();
      }
      worker.terminate();
      resolve({ ok: ok && !panic && !timedOut, steps, trace, panic, timedOut, netCalls, view: latest.view, bootLogs });
    };
    const timer = setTimeout(() => {
      timedOut = true;
      finish(false);
    }, timeoutMs);

    const mediate = (m) => {
      if (m.type === "net-get") {
        netCalls.push(m.url);
        const mk = netMocks.find((x) => String(m.url).includes(x.match));
        worker.postMessage(
          mk
            ? { type: "net-result", id: m.id, status: mk.status ?? 200, body: mk.body ?? "", headers: mk.headers ?? {} }
            : { type: "net-result", id: m.id, status: 0, error: "no mock for " + m.url },
        );
      } else if (m.type === "net-request") {
        // The same mock table, matched on the URL inside the request (and nothing is ever sent).
        let url = "";
        try {
          url = String(JSON.parse(m.req).url || "");
        } catch {
          /* not JSON: no mock matches */
        }
        netCalls.push(url);
        const mk = netMocks.find((x) => url.includes(x.match));
        worker.postMessage(
          mk
            ? { type: "net-result", id: m.id, status: mk.status ?? 200, body: mk.body ?? "", headers: mk.headers ?? {} }
            : { type: "net-result", id: m.id, status: 0, error: "no mock for " + url },
        );
      } else if (m.type === "ai-ask") {
        const mk = aiMocks.find((x) => String(m.prompt).includes(x.match));
        worker.postMessage(
          mk ? { type: "ai-result", id: m.id, text: mk.text ?? "" } : { type: "ai-result", id: m.id, error: "no mock for prompt" },
        );
      } else if (m.type === "file-op") {
        const mk = fileMocks.find((x) => !x.match || String(m.key || m.prefix || "").includes(x.match));
        worker.postMessage(
          mk
            ? { type: "file-result", id: m.id, op: m.op, ok: mk.ok ?? true, content: mk.content ?? null, keys: mk.keys ?? null }
            : { type: "file-result", id: m.id, op: m.op, ok: false, error: "no mock" },
        );
      } else if (m.type === "bucket-op") {
        // External bucket (docs/design/external-bucket.md): answer from the mock table, else default to a benign
        // empty-but-OK result (list → [], get → "", put → ok) so the app leaves its loading state and the
        // flow can proceed. Without this the pending request never drains and every driven step times out.
        const mk = bucketMocks.find((x) => !x.match || String(m.key || m.prefix || "").includes(x.match));
        worker.postMessage(
          mk
            ? {
                type: "bucket-result",
                id: m.id,
                op: m.op,
                ok: mk.ok ?? true,
                body: mk.body ?? null,
                keys: mk.keys ?? null,
                items: mk.items ?? (Array.isArray(mk.keys) ? mk.keys.map((k) => ({ key: k, lastModified: null })) : null),
                key: m.key ?? null,
                prefix: m.prefix ?? null,
              }
            : {
                type: "bucket-result",
                id: m.id,
                op: m.op,
                ok: true,
                body: m.op === "get" ? "" : null,
                keys: m.op === "list" ? [] : null,
                items: m.op === "list" ? [] : null,
                key: m.key ?? null,
                prefix: m.prefix ?? null,
              },
        );
      } else if (m.type === "connector-op") {
        // Connector (docs/design/connector.md): answer from the mock table, else a benign OK with null result so the
        // pending request drains. Match by connector id + the op's tool/action/method (parsed from the JSON op).
        let opj = {};
        try {
          opj = JSON.parse(m.op || "{}");
        } catch {
          /* not there or not valid JSON: keep the default */
        }
        const key = String(m.connector || "") + ":" + String(opj.tool || opj.action || opj.method || "");
        const mk = connectorMocks.find((x) => !x.match || key.includes(x.match) || String(opj.tool || "").includes(x.match));
        worker.postMessage(
          mk
            ? { type: "connector-result", id: m.id, ok: mk.ok ?? true, result: mk.result ?? null, error: mk.error ?? null }
            : { type: "connector-result", id: m.id, ok: true, result: null, error: null },
        );
      } else if (m.type === "locate") {
        worker.postMessage({
          type: "location-result",
          id: m.id,
          ok: locationMock.ok ?? true,
          lat: locationMock.lat ?? null,
          lon: locationMock.lon ?? null,
          accuracy: locationMock.accuracy ?? null,
          error: locationMock.error ?? null,
        });
      } else if (m.type === "player-op") {
        // MOCK the media element: the real client drives a <video>/<audio> in-iframe, but headless has no DOM
        // media. On play(), synthesize the native event sequence a working player sees — loadedmetadata, a
        // few timeupdate events (virtual-clock positions stepping toward duration), then ended — so a player
        // app's flow (scrubber, save-position, auto-advance) is deterministically verifiable. pause/resume/
        // seek/stop emit the single matching event. The LAST play event carries done+id to drain the step.
        const ev = (event, extra, done) =>
          worker.postMessage({
            type: "player-event",
            event,
            key: m.key ?? null,
            id: m.id ?? null,
            done: !!done,
            rate: playerRate,
            ...extra,
          });
        if (m.op === "rate") playerRate = Number(m.rate) || 1;
        else if (m.op === "play") {
          const mk = playerMocks.find((x) => !x.match || String(m.key || "").includes(x.match)) || {};
          if (mk.error) {
            ev("error", { error: mk.error }, true);
            return;
          }
          const duration = Number(mk.duration ?? 100);
          const n = Math.max(1, Number(mk.timeupdates ?? 3));
          ev("loadedmetadata", { position: 0, duration, paused: false });
          ev("playing", { position: 0, duration, paused: false });
          for (let i = 1; i <= n; i++) ev("timeupdate", { position: Math.min(duration, (duration * i) / n), duration, paused: false });
          if (mk.noEnded)
            worker.postMessage({
              type: "player-event",
              event: "timeupdate",
              key: m.key ?? null,
              id: m.id,
              done: true,
              position: duration,
              duration,
              paused: false,
              rate: playerRate,
            });
          else ev("ended", { position: duration, duration, paused: true }, true);
        } else if (m.op === "pause") ev("paused", { paused: true });
        else if (m.op === "resume") ev("playing", { paused: false });
        else if (m.op === "seek") ev("timeupdate", { position: Number(m.seconds) || 0, paused: false });
        else if (m.op === "stop") ev("paused", { paused: true });
      }
    };

    worker.on("message", (m) => {
      if (settled || !m) return;
      switch (m.type) {
        case "ready":
          latest.view = m.view;
          latest.ui = m.ui;
          latest.frame = m.frame;
          if (m.frame) allFrames.push(m.frame);
          if (resolveReady) {
            const r = resolveReady;
            resolveReady = null;
            r();
          }
          break;
        case "error": // boot / instantiate failure = a hard panic
          panic = m.message;
          finish(false);
          break;
        case "data-commit":
          for (const op of m.ops || []) {
            allCommits.push(op);
            curCommits.push(op);
          }
          break;
        case "log":
          curLogs.push(m.message);
          break;
        case "notify":
          curLogs.push("notify: " + m.title);
          break;
        case "storage-write":
          break;
        case "net-get":
        case "net-request":
        case "ai-ask":
        case "file-op":
        case "bucket-op":
        case "player-op":
        case "connector-op":
        case "locate":
          mediate(m);
          break;
        case "step-done":
          latest.view = m.view;
          latest.ui = m.ui;
          latest.frame = m.frame;
          curThrew = m.threw || null;
          if (m.frame) allFrames.push(m.frame);
          if (resolveStep) {
            const r = resolveStep;
            resolveStep = null;
            r({ capped: m.capped });
          }
          break;
      }
    });
    worker.on("error", (e) => {
      panic = String((e && e.message) || e);
      finish(false);
    });
    worker.on("exit", () => {
      if (!settled) finish(false);
    });

    // Fire one driving step and wait for the app to go quiescent (its async round-trip drained).
    const drive = (msg) =>
      new Promise((res) => {
        resolveStep = res;
        curCommits = [];
        curLogs = [];
        curThrew = null;
        worker.postMessage(msg);
      });

    const text = () => viewText(latest.view) + " " + sceneText(latest.frame) + " " + (latest.ui ? viewText(latest.ui) : "");

    const evalAssert = (s) => {
      if ("expectText" in s) {
        const t = text();
        return { pass: t.includes(s.expectText), detail: t.slice(0, 160) };
      }
      if ("expectGone" in s) {
        const t = text();
        return { pass: !t.includes(s.expectGone), detail: "still present" };
      }
      if ("expectNode" in s) return { pass: hasNode(latest.view, s.expectNode), detail: "node not found" };
      if ("expectData" in s) {
        const want = s.expectData;
        const pass = allCommits.some(
          (op) =>
            op.kind === "create" && op.type === want.type && (!want.whereText || JSON.stringify(op.data || {}).includes(want.whereText)),
        );
        return { pass, detail: `commits: ${allCommits.map((o) => o.kind + ":" + o.type).join(",") || "none"}` };
      }
      if ("expectMoved" in s) {
        const op = s.expectMoved.op || "sprite",
          axis = s.expectMoved.axis || "x";
        if (allFrames.length < 2) return { pass: false, detail: "need >=2 frames" };
        const a = firstOp(allFrames[0], op),
          b = firstOp(allFrames[allFrames.length - 1], op);
        if (!a || !b) return { pass: false, detail: `no ${op} op` };
        return { pass: a[axis] !== b[axis], detail: `${axis}: ${a[axis]} -> ${b[axis]}` };
      }
      if ("expectNoPanic" in s) return { pass: !panic && !trace.some((t) => t.threw), detail: panic || "an onEvent threw" };
      return { pass: false, detail: "unknown assert" };
    };

    const traceEntry = (s, extra = {}) => ({
      step: s,
      view: latest.view ? viewText(latest.view).slice(0, 200) : null,
      screen: latest.view ? viewText(latest.view) : null, // all of the text on screen (`view` is its first 200 characters)
      frame: latest.frame ? { ops: (parse(latest.frame)?.ops || []).length } : null,
      commits: curCommits.map((o) => ({ kind: o.kind, type: o.type })),
      logs: curLogs.slice(),
      threw: curThrew,
      ...extra,
    });

    const run = async () => {
      await new Promise((res) => {
        resolveReady = res;
      }); // wait for boot (or finish() on boot error)
      if (settled) return;
      bootLogs = curLogs.slice();

      for (const s of script) {
        if (settled) break;
        if ("act" in s) {
          await drive({
            type: "fire",
            event: { source: "view", action: s.act, values: { ...pendingValues, ...(s.values || {}) }, key: s.key },
          });
          pendingValues = {};
          trace.push(traceEntry(s));
          steps.push({ step: s, pass: true });
        } else if ("fill" in s) {
          const name = findInputName(latest.view, s.placeholder);
          if (name) pendingValues[name] = String(s.fill);
          steps.push({ step: s, pass: true, detail: name ? "" : "no matching input (stashed nothing)" });
        } else if ("click" in s) {
          const action = findAction(latest.view, String(s.click));
          const opens = findOpen(latest.view, String(s.click));
          if (action == null && opens != null) {
            // Nothing runs in the tile: the shell opens the app's window, which is a separate mount.
            trace.push(traceEntry(s, { opens }));
            steps.push({ step: s, pass: true, detail: `the OS opens the app${opens ? ` at item "${opens.slice(0, 200)}"` : ""}` });
          } else if (action == null) {
            steps.push({ step: s, pass: false, detail: `no clickable element with text "${s.click}"` });
            trace.push(traceEntry(s, { assert: false }));
          } else {
            await drive({ type: "fire", event: { source: "view", action, values: { ...pendingValues } } });
            pendingValues = {};
            trace.push(traceEntry(s));
            steps.push({ step: s, pass: true });
          }
        } else if ("tap" in s) {
          await drive({ type: "fire", event: { source: "pointer", x: s.tap.x, y: s.tap.y } });
          trace.push(traceEntry(s));
          steps.push({ step: s, pass: true });
        } else if ("fire" in s) {
          await drive({ type: "fire", event: s.fire });
          trace.push(traceEntry(s));
          steps.push({ step: s, pass: true });
        } else if ("ticks" in s) {
          const n = Math.max(1, Number(s.ticks) || 1);
          for (let i = 0; i < n && !settled; i++) await drive({ type: "tick", ms: s.ms || 1000 });
          trace.push(traceEntry(s, { ticks: n }));
          steps.push({ step: s, pass: true });
        } else if ("net" in s) {
          netMocks.push(s.net);
          steps.push({ step: s, pass: true });
        } else if ("ai" in s) {
          aiMocks.push(s.ai);
          steps.push({ step: s, pass: true });
        } else if ("bucket" in s) {
          bucketMocks.push(s.bucket);
          steps.push({ step: s, pass: true });
        } else if ("connector" in s) {
          connectorMocks.push(s.connector);
          steps.push({ step: s, pass: true });
        } else if ("player" in s) {
          playerMocks.push(s.player);
          steps.push({ step: s, pass: true });
        } else if ("wait" in s) {
          steps.push({ step: s, pass: true });
        } // no-op: the clock is virtual, driven by ticks
        else {
          const r = evalAssert(s);
          steps.push({ step: s, pass: r.pass, detail: r.detail });
          trace.push(traceEntry(s, { assert: r.pass }));
        }
      }
      finish(steps.every((x) => x.pass));
    };
    run();
  });
};

/**
 * Derive a DETERMINISTIC smoke script for an app that ships no authored flows.json — independent of the
 * agent that wrote the app (so it can't be gamed by a matching lie). Renders the app, enumerates every
 * clickable action from its own view-tree, fires each once, ticks (if the app consumes the tick), and ends
 * with expectNoPanic. It asserts only the mechanical floor — the app doesn't crash/throw/freeze on basic
 * interaction — never correctness (that needs intent). Returns { crashed, script }.
 * @param {{webDir:string, caps:Object, tickEnabled?:boolean, timeoutMs?:number, maxActions?:number}} o
 */
export const deriveSmokeScript = async ({ webDir, caps, tickEnabled = false, timeoutMs = 8000, maxActions = 6 }) => {
  const r0 = await runPlaytest({ webDir, caps, script: [], timeoutMs });
  if (r0.panic) return { crashed: r0.panic, script: null };
  const acts = [];
  const walk = (n) => {
    if (!n || typeof n !== "object") return;
    if (n.x && typeof n.x === "object") {
      const a = n.x.click ?? Object.values(n.x)[0];
      if (typeof a === "string" && !acts.includes(a)) acts.push(a);
    }
    if (Array.isArray(n.ch)) for (const c of n.ch) walk(c);
  };
  try {
    const doc = parse(r0.view || "");
    if (doc) walk(doc.root);
  } catch {
    /* an unparsable view: nothing to walk */
  }
  const script = acts.slice(0, maxActions).map((a) => ({ act: a }));
  if (tickEnabled) script.push({ ticks: 10 });
  script.push({ expectNoPanic: true });
  return { crashed: null, script };
};
