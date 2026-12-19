// The shell's session with the orchestrator. Every request to the orchestrator carries a token that proves
// this browser is one of the owner's paired devices. There is no password: the device signs a challenge with
// the key it was paired with (device.js) and gets the token in return — done here, without the owner noticing.
//
// It works by wrapping `fetch` for the orchestrator's address, so no call site in the shell has to know: the
// token is added, and a 401 (no session yet, or the orchestrator was restarted) opens a session and repeats the
// request once. A device that is not paired is asked for the pairing code at that point.
// Images, the event stream and beacons cannot set a header: they ride on the `pai_session` cookie that opening
// a session also sets.
import { deviceSign, pairDevice } from "./device.js";

const ORCH_URL = localStorage.getItem("orchUrl") || `${location.protocol}//${location.hostname}:8790`;
const realFetch = window.fetch.bind(window);
const post = (path, body) =>
  realFetch(ORCH_URL + path, {
    method: "POST",
    credentials: "include",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body || {}),
  }).then((r) => r.json());

let token = null;
let opening = null;
// The owner is asked for the pairing code at most once per page load by a background request; after a cancel
// the shell stays signed out (and says nothing more) until an action that needs a signature asks again.
let asked = false;

const open = async ({ prompt }) => {
  for (let attempt = 0; attempt < 2; attempt++) {
    const { nonce } = await post("/session/challenge");
    const r = await post("/session/open", { nonce, signature: await deviceSign(`session:${nonce}`) });
    if (r.ok) {
      token = r.token;
      return true;
    }
    // Not one of the owner's devices yet: pair (asking for the code when allowed to), then try once more.
    if (!r.not_paired || attempt > 0 || !(await pairDevice(ORCH_URL, { prompt, fresh: true }))) return false;
  }
  return false;
};

/**
 * Make sure this page has a session. Safe to call often: one attempt runs at a time.
 * @param {{prompt?: boolean}} [opts] prompt: may ask the owner for the pairing code
 * @returns {Promise<boolean>}
 */
export const ensureSession = ({ prompt = false } = {}) => {
  if (!opening)
    opening = open({ prompt })
      .catch(() => false)
      .finally(() => {
        opening = null;
      });
  return opening;
};

/**
 * Where this page stands before the shell is drawn.
 * @returns {Promise<"ok"|"open"|"offline"|"locked">} ok: signed in. open: the orchestrator asks for no session
 *   (nothing paired yet, or the check is off). offline: it cannot be reached. locked: a session is needed and
 *   this device is not paired.
 */
export const sessionGate = async () => {
  let h;
  try {
    h = await (await realFetch(ORCH_URL + "/health")).json();
  } catch {
    return "offline";
  }
  if (!h || !h.ok) return "offline";
  // The requests of this page already carry a token the orchestrator accepts: a headless check it started
  // itself (e2e/browser.mjs adds the token to every request). Such a browser has no paired key to sign a
  // challenge with, and used to be stopped at the pairing screen — so every check of an installed app failed.
  if (h.session) return "ok";
  if (!h.paired) {
    // The very first device: pairing it is what closes the door behind the owner.
    await pairDevice(ORCH_URL, { fresh: true });
    await ensureSession();
    return "open";
  }
  if (await ensureSession()) return "ok";
  return h.auth === false ? "open" : "locked";
};

const isOrchestrator = (url) => url.startsWith(ORCH_URL + "/") && !/^\/(pair|session\/)/.test(url.slice(ORCH_URL.length));
const withToken = (init) => {
  if (!token) return init;
  const headers = new Headers((init && init.headers) || {});
  headers.set("authorization", `Bearer ${token}`);
  return { ...(init || {}), headers };
};

window.fetch = async (input, init) => {
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input && input.url;
  if (typeof url !== "string" || !isOrchestrator(url)) return realFetch(input, init);
  let res = await realFetch(input, withToken(init));
  if (res.status === 401) {
    const prompt = !asked;
    asked = true;
    if (await ensureSession({ prompt })) res = await realFetch(input, withToken(init));
  }
  return res;
};
