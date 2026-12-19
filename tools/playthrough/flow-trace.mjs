// Records what the shell would see from one orchestrator — the owner's /say calls + the SSE stream — as a
// trace for orchestrator/flow-check.mjs. Used by the playthrough harness; works against any orchestrator URL.
import { writeFileSync } from "node:fs";
import { createPrivateKey, sign as edSign } from "node:crypto";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * A device's signature, as the orchestrator checks it since 2026-12-12: `<time>.<signature>` over
 * `<message>\n<time>` — it is accepted for five minutes and only once, so sign right before each use.
 * @param {string} privateKeyPem the device's Ed25519 private key (PKCS#8 PEM)
 * @returns {(message: string) => string}
 */
export const deviceSigner = (privateKeyPem) => {
  const key = createPrivateKey(privateKeyPem);
  return (message) => {
    const ts = Date.now();
    return `${ts}.${edSign(null, Buffer.from(`${message}\n${ts}`), key).toString("base64")}`;
  };
};

/**
 * Sign in as a paired device: ask for a challenge, sign it, get the session token every other route needs.
 * @param {string} base orchestrator URL
 * @param {(message: string) => string} sign from deviceSigner
 * @returns {Promise<string>} the session token (throws when the orchestrator refuses)
 */
export const openSession = async (base, sign) => {
  const post = async (path, body) =>
    (await fetch(base + path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) })).json();
  const { nonce } = await post("/session/challenge", {});
  const r = await post("/session/open", { nonce, signature: sign(`session:${nonce}`) });
  if (!r.ok || !r.token) throw new Error(`could not sign in: ${r.error || "no token"}`);
  return r.token;
};

/**
 * @param {string} base orchestrator URL, e.g. http://127.0.0.1:8791
 * @param {{headers?: () => Record<string, string>}} [opts] headers for every request (the session token)
 * @returns {{trace: Array<Object>, rec: Function, api: Function, follow: Function, say: Function, waitEvent: Function, snapshot: Function, save: Function}}
 */
export const createFlowTrace = (base, { headers = () => ({}) } = {}) => {
  const trace = [];
  const rec = (e) => {
    trace.push({ t: Date.now(), ...e });
  };
  const api = async (path, body) => {
    const r = await fetch(
      base + path,
      body
        ? { method: "POST", headers: { "content-type": "application/json", ...headers() }, body: JSON.stringify(body) }
        : { headers: headers() },
    );
    return r.json();
  };

  /** Follow GET /events for as long as the server lives, exactly like the shell does. Resolves once connected. */
  const follow = async () => {
    const res = await fetch(base + "/events", { headers: headers() });
    if (!res.ok) throw new Error(`the event stream answered ${res.status}`);
    const dec = new TextDecoder();
    let buf = "";
    const pump = async () => {
      try {
        for await (const chunk of res.body) {
          buf += dec.decode(chunk, { stream: true });
          let i;
          while ((i = buf.indexOf("\n\n")) >= 0) {
            const block = buf.slice(0, i);
            buf = buf.slice(i + 2);
            const data = block
              .split("\n")
              .filter((l) => l.startsWith("data: "))
              .map((l) => l.slice(6))
              .join("");
            if (!data) continue;
            try {
              rec({ k: "sse", ev: JSON.parse(data) });
            } catch {
              /* not an event */
            }
          }
        }
      } catch {
        /* the server went away */
      }
    };
    pump();
  };

  /** The owner speaks. Recorded before and after, so a /say that never returns shows in the trace. */
  const say = async (body) => {
    const files = Array.isArray(body.files) ? body.files.length : body.file ? 1 : 0;
    rec({ k: "say", text: body.text, open: body.open_app || null, ...(files ? { files } : {}) });
    const res = await api("/say", body);
    rec({
      k: "said",
      reply: res.reply || "",
      actions: (res.actions || []).map((a) => a.tool),
      results: (res.results || []).map((r) => ({ tool: r.tool, status: r.status })),
    });
    return res;
  };

  /** Wait up to `secs` for an SSE event recorded at or after index `from` that matches. */
  const waitEvent = async (pred, secs, from = 0) => {
    for (let i = 0; i <= secs * 4; i++) {
      const hit = trace.slice(from).find((e) => e.k === "sse" && pred(e.ev));
      if (hit) return hit.ev;
      await sleep(250);
    }
    return null;
  };

  /** Record the state the run was left in (builds in flight, widgets, installed apps, the stored chat). */
  const snapshot = async () => {
    const [b, st, reg, hist] = await Promise.all([api("/building"), api("/shell/state"), api("/registry"), api("/shell/history")]);
    rec({
      k: "state",
      building: b.building || [],
      workspaces: (st.workspaces || []).map((w) => ({ name: w.name, panels: w.panels || [] })),
      apps: (Array.isArray(reg) ? reg : []).map((a) => a.app_id),
      history: (hist.items || []).map((u) => ({ role: u.data?.role, text: u.data?.text })),
    });
  };

  const save = (file) => writeFileSync(file, trace.map((e) => JSON.stringify(e)).join("\n") + "\n");

  return { trace, rec, api, follow, say, waitEvent, snapshot, save };
};
