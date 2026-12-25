// Build control: the ledger of builds in flight + the three things an owner (through the master or the
// build card) can do to one while it runs — CANCEL it, AMEND it ("while you're at it, also move that
// button"), or queue a follow-up for when it lands.
//
// The record travels with the build through AsyncLocalStorage, so the pipeline and the shared agent spawn
// (builder.mjs runAgentPrompt) reach it without threading a parameter through every call. Code running
// outside a tracked build (nightly improve, tests, file agents) sees `currentBuild() === null` and every
// helper here is a no-op.
//
// Cancel is cooperative + one hard edge: it marks the record, kills the live agent process (bwrap takes
// the whole process tree with it), and the pipeline's checkpoints throw at the next step. The single
// point of no return is `commitPoint()`, called synchronously right before a bundle is published — a
// cancel either lands before it (nothing installed, previous version untouched) or after (installed).
import { AsyncLocalStorage } from "node:async_hooks";
import { amendmentPrompt } from "../prompts/build/rounds.ts";

const scope = new AsyncLocalStorage();

export const CANCELLED = "BUILD_CANCELLED";
export const cancelledError = () => Object.assign(new Error("build cancelled"), { code: CANCELLED });
export const isCancelled = (e) => !!e && e.code === CANCELLED;

/** @returns {BuildRecord|null} the build this async context belongs to. */
export const currentBuild = () => scope.getStore() || null;

/** Pipeline checkpoint: stop here if the owner cancelled this build. */
export const throwIfCancelled = () => {
  const b = currentBuild();
  if (b && b.cancelled) throw cancelledError();
};

/** Last cancellable instant before a publish. Call it SYNCHRONOUSLY right before the install. */
export const commitPoint = (version) => {
  const b = currentBuild();
  if (!b) return;
  if (b.cancelled) throw cancelledError();
  b.phase = "installed";
  if (version) b.published.push(String(version));
};

/** A new attempt inside the same build (e.g. an auto-fix round after publish) starts cancellable again. */
export const beginAttempt = () => {
  const b = currentBuild();
  if (!b) return;
  if (b.cancelled) throw cancelledError();
  b.phase = "starting";
};

/**
 * Open the window in which an owner amendment can still be folded into the agent's CURRENT pass.
 * `onAmend(text)` lets the caller keep its own copy of the request in step (so later checks and fix
 * rounds judge the build against the amended request, not the original one).
 * @returns {() => void} close the window
 */
export const openAmendWindow = (onAmend) => {
  const b = currentBuild();
  if (!b) return () => {};
  b.injectable = true;
  b.onAmend = onAmend || null;
  return () => {
    b.injectable = false;
    b.onAmend = null;
  };
};

/**
 * @typedef {Object} BuildRecord
 * @property {string} id
 * @property {"app"|"service"} kind
 * @property {string} name
 * @property {string} text the original request
 * @property {number} startedAt
 * @property {"starting"|"agent"|"checking"|"installed"} phase
 * @property {boolean} cancelled
 * @property {boolean} watched the owner asked for this build and can see and stop it (not a self-repair, not a
 *   nightly pass): its agent is given no limit on its whole time, only on silence (build/agent-runner.ts)
 * @property {boolean} injectable
 * @property {string[]} published versions installed by this build so far
 * @property {string[]} amendments folded into the running agent
 * @property {string[]} queued amendments that arrived too late for the agent; run as a follow-up build
 * @property {{send:(text:string)=>boolean, kill:()=>void}|null} agent
 * @property {((text:string)=>void)|null} onAmend
 */

export const createBuildControl = () => {
  /** @type {Map<string, BuildRecord>} */
  const builds = new Map();
  const keyOf = (kind, id) => `${kind}:${id}`;

  /** @returns {BuildRecord} */
  const begin = ({ id, kind = "app", name = "", text = "", watched = false }) => {
    const b = {
      id,
      kind,
      name: name || id,
      text,
      startedAt: Date.now(),
      phase: "starting",
      cancelled: false,
      watched: !!watched,
      injectable: false,
      published: [],
      amendments: [],
      queued: [],
      agent: null,
      onAmend: null,
    };
    builds.set(keyOf(kind, id), b);
    return b;
  };
  const end = (b) => {
    if (builds.get(keyOf(b.kind, b.id)) === b) builds.delete(keyOf(b.kind, b.id));
  };
  const run = (b, fn) => scope.run(b, fn);
  const find = (id, kind) =>
    (kind ? builds.get(keyOf(kind, id)) : builds.get(keyOf("app", id)) || builds.get(keyOf("service", id))) || null;

  const summary = (b) => ({
    id: b.id,
    kind: b.kind,
    name: b.name,
    phase: b.phase,
    cancelled: b.cancelled,
    seconds: Math.round((Date.now() - b.startedAt) / 1000),
    amendable: b.injectable && !!b.agent && !b.cancelled,
    amendments: b.amendments.length,
    queued: b.queued.length,
    published: b.published.slice(),
  });
  const list = () => [...builds.values()].map(summary);

  /**
   * Stop a build. Nothing is installed unless it already was: `published` names the version this build
   * had installed before the cancel (the caller offers a revert), null when the previous version stands.
   */
  const cancel = (id, kind) => {
    const b = find(id, kind);
    if (!b) return { ok: false, status: "none" };
    if (b.cancelled) return { ok: true, status: "cancelled", published: b.published.at(-1) || null, kind: b.kind, name: b.name };
    b.cancelled = true;
    b.queued.length = 0; // a cancelled build takes its pending follow-ups with it
    try {
      b.agent?.kill();
    } catch {
      /* best effort: the build may already have ended */
    }
    return { ok: true, status: "cancelled", published: b.published.at(-1) || null, kind: b.kind, name: b.name };
  };

  /**
   * Add to a running build. "injected" = the working agent got it and does it in the same pass;
   * "queued" = too late for that (checks/install under way), so it runs as its own build right after.
   */
  const amend = (id, text, kind) => {
    const t = String(text || "").trim();
    const b = find(id, kind);
    if (!b || !t) return { ok: false, status: "none" };
    if (b.cancelled) return { ok: false, status: "cancelled" };
    if (b.injectable && b.agent) {
      let sent = false;
      try {
        sent = b.agent.send(amendmentPrompt(t), t);
      } catch {
        /* best effort: the build may already have ended */
      }
      if (sent) {
        b.amendments.push(t);
        try {
          b.onAmend?.(t);
        } catch {
          /* best effort: the build may already have ended */
        }
        return { ok: true, status: "injected", kind: b.kind, name: b.name };
      }
    }
    b.queued.push(t);
    return { ok: true, status: "queued", kind: b.kind, name: b.name };
  };

  return { begin, end, run, find, list, cancel, amend };
};
