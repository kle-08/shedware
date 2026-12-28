// What a headless check of an INSTALLED app may do to the owner's instance: nothing. The check opens the real
// shell against the real orchestrator, so every request the page makes goes through this guard:
//   - a POST that only READS is passed on (with the probe token, see browser.mjs);
//   - a network or AI call is answered from a recorded fixture when there is a fresh one, else asked for real
//     once and recorded (no quota burnt on every run);
//   - net::request with any method but GET is NEVER sent — it would really happen at the other end. The app
//     is told it went through, with an empty answer;
//   - a connector call is tried (POST /connector/try) by the one check that asks for it (`connectors`), for its own app: the
//     orchestrator refuses a wrong call as it would for real, and sends only a call that just reads, for an app the
//     owner approved. Its answers are kept for this run only, never written down;
//   - every other POST (storage, data commits, files, connectors, chat, pairing…) is answered with a fake OK
//     and never reaches the orchestrator.
// `blank: true` also answers the app's own READS of its data and storage with "nothing there": the app starts
// empty. That is what a recorded flow needs — it was written against a new app ("add the first item from the
// empty state"), and run against the owner's data it failed as soon as there was any, and its writes went
// into that data.
import { probeHeaders } from "./browser.mjs";

// POSTs that only READ — forwarded to the real orchestrator. Every other POST is faked.
export const READ_PATHS = [
  "/app/kv/get",
  "/data/query",
  "/data/list",
  "/data/catalog",
  "/context/get",
  "/shell/query",
  "/shell/history",
  "/skins",
  "/settings/models",
  "/settings/provider",
  "/pending",
  "/building",
  "/approvals",
  "/activity",
  "/design/get",
  "/app-media-url",
  "/bucket-media-url",
];
const REPLAY_PATHS = ["/net/get", "/ai/ask"];
// The app's own state, as an app that was just installed would find it.
const BLANK = {
  "/app/kv/get": { ok: true, kv: {} },
  "/data/query": { ok: true, items: [], cursor: null },
  "/data/list": { ok: true, items: [] },
};
const FIX_TTL_MS = 24 * 60 * 60 * 1000;
const json = (route, obj) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(obj) });

/**
 * @param {Object} o
 * @param {Record<string, {ts:number, res:any}>} [o.fixtures] recorded answers; new ones are added to it
 * @param {boolean} [o.blank] answer the app's reads of its own data and storage with "nothing there"
 * @param {() => void} [o.onRecord] called when a new answer was recorded into `fixtures`
 * @param {{appId: string, onCall: (trial: Object, answer: Object) => void}} [o.connectors] try the connector calls of
 *   this app, and be told how each one went (orchestrator/integrations/connector-trial.ts). Without it, and for every
 *   other app on the page (the owner's widgets), they are faked like any other POST
 * @returns {(route: import("playwright").Route) => Promise<void>}
 */
export const createProbeGuard = ({ fixtures = {}, blank = false, onRecord = () => {}, connectors = null } = {}) => {
  const tried = new Map(); // a connector call that was read for real → its answer, for the rest of this run
  let heard = false; // the app has the words of a connected service: what it asks from then on may quote the owner's data
  const afterwards = {}; // …so those answers are kept for this run only, not in `fixtures`, which is a file
  // From its first connector call on, what the app being tried has asked for real and has no answer to yet, and when it
  // last got one. An answer given again (from a recording, or from this run) is not new and does not count.
  const pending = { connector: 0, other: 0 };
  let answeredAt = 0;
  const known = new Set(); // what it asked before: asking again (at every tick, say) is nothing new to wait for
  const asked = async (kind, key, request) => {
    pending[kind]++;
    try {
      return await request();
    } finally {
      pending[kind]--;
      if (!known.has(key)) answeredAt = Date.now();
      known.add(key);
    }
  };
  const guard = async (route) => {
    const req = route.request();
    // fallback, not continue: the next handler (browser.mjs) adds the probe token the orchestrator asks for.
    if (req.method() !== "POST") return route.fallback();
    let path = "";
    try {
      path = new URL(req.url()).pathname;
    } catch {}
    const hit = (list) => list.find((p) => path.endsWith(p));
    if (blank) {
      const b = Object.keys(BLANK).find((p) => path.endsWith(p));
      if (b) return json(route, BLANK[b]);
    }
    if (hit(READ_PATHS)) return route.fallback();
    // Answer from the recorded fixture when there is a fresh one, else ask for real once and record it.
    const replay = async (key, isNet) => {
      const fx = afterwards[key] || fixtures[key];
      if (fx && Date.now() - (fx.ts || 0) < FIX_TTL_MS) return json(route, fx.res);
      try {
        const ask = async () => (await route.fetch({ headers: probeHeaders(req.url(), req.headers()) })).json();
        const ofApp = connectors && body.app_id === connectors.appId && (answeredAt || pending.connector);
        const res = await (ofApp ? asked("other", key, ask) : ask());
        if (res && res.ok && (!isNet || (res.status >= 200 && res.status < 300))) {
          (heard ? afterwards : fixtures)[key] = { ts: Date.now(), res };
          if (!heard) onRecord();
        }
        return json(route, res);
      } catch (e) {
        return json(route, { ok: false, error: String(e).slice(0, 120) });
      }
    };
    let body = {};
    try {
      body = JSON.parse(req.postData() || "{}");
    } catch {}
    if (path.endsWith("/net/request")) {
      let q = {};
      try {
        q = JSON.parse(body.req || "{}");
      } catch {}
      if (String(q.method || "GET").toUpperCase() !== "GET") return json(route, { ok: true, status: 200, body: "{}", probe: true });
      return replay("/net/request|GET " + (q.url || ""), true);
    }
    const rp = hit(REPLAY_PATHS);
    if (rp) return replay(rp + "|" + (body.url || body.prompt || ""), rp === "/net/get");
    if (connectors && body.app_id === connectors.appId && path.endsWith("/connector/op")) {
      const key = JSON.stringify([body.app_id, body.connector, body.op]);
      let answer = tried.get(key);
      if (!answer) {
        try {
          const url = req.url().replace(/\/connector\/op$/, "/connector/try");
          answer = await asked("connector", key, async () =>
            (await route.fetch({ url, headers: probeHeaders(url, req.headers()) })).json(),
          );
        } catch {
          answer = { ok: false, error: "the check could not reach the orchestrator", trial: { outcome: "unavailable" } };
        }
        if (answer.trial?.outcome === "read") tried.set(key, answer);
      }
      const { trial, ...rest } = answer;
      if (trial?.heard) heard = true;
      connectors.onCall(trial || { outcome: "unavailable" }, rest);
      return json(route, rest);
    }
    return json(route, { ok: true, results: [], probe: true }); // a write → never reaches the orchestrator
  };
  /** How many connector calls have no answer yet. A tool server is started for each, which can take seconds. */
  guard.waiting = () => pending.connector;
  /** Has an app that uses a connector had all its answers, the last of them `ms` ago? */
  guard.settled = (ms) => !pending.connector && !pending.other && Date.now() - answeredAt >= ms;
  return guard;
};
