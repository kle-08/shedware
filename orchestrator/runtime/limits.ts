// Bounds on untrusted or metered traffic: an app's data commits per second, the master's web lookups per day,
// and one coalesced "data changed" event instead of one per commit. Moved out of server.mjs unchanged
// (AUDIT.md Phase 3).
import { settings } from "../config/settings.ts";

type Deps = { broadcast: (event: any) => void };

export const createLimits = ({ broadcast }: Deps) => {
  // ── App→shell hardening ──────────────────────────────────────────────────────────────────────
  // An app can't break isolation (opaque iframe + CSP + caps), but it CAN spam legitimate mediated
  // events; the shell must treat those as untrusted input. Two bounds on the DATA channel (the only
  // app event that writes the DB AND fans out to every connected device):
  //
  // (1) Per-app commit token-bucket — generous enough that human autosave never trips it, tight
  //     enough that a runaway/malicious loop can't bloat the DB with thousands of writes/sec.
  const commitBuckets = new Map<string, { tokens: number; last: number }>(); // app_id -> { tokens, last }
  const COMMIT_BURST = 100,
    COMMIT_REFILL = 50; // tokens, refilled per second
  const allowCommit = (appId: string): boolean => {
    const now = Date.now();
    let b = commitBuckets.get(appId);
    if (!b) {
      b = { tokens: COMMIT_BURST, last: now };
      commitBuckets.set(appId, b);
    }
    b.tokens = Math.min(COMMIT_BURST, b.tokens + ((now - b.last) / 1000) * COMMIT_REFILL);
    b.last = now;
    if (b.tokens < 1) return false;
    b.tokens -= 1;
    return true;
  };
  // Research daily cap — the master's web-lookup channel is metered (cost + abuse) like the net cap.
  let researchDay = "",
    researchN = 0;
  const allowResearch = () => {
    const today = new Date().toISOString().slice(0, 10);
    if (today !== researchDay) {
      researchDay = today;
      researchN = 0;
    }
    if (researchN >= settings.num("PAI_RESEARCH_DAILY")) return false;
    researchN += 1;
    return true;
  };
  // (2) Coalesce data-change notifications — rapid commits (autosave per keystroke, or a loop) must
  //     NOT fan out one SSE message per commit to every client. Buffer the changed types briefly and
  //     emit a single data-change carrying their union (the client only needs the type set).
  let dcTypes: Set<string> | null = null,
    dcTimer: ReturnType<typeof setTimeout> | null = null;
  const broadcastDataChange = (ops?: Array<{ type?: string } | null> | null): void => {
    if (!dcTypes) dcTypes = new Set();
    for (const o of ops || []) if (o && o.type) dcTypes.add(o.type);
    if (dcTimer) return;
    dcTimer = setTimeout(() => {
      const types = [...(dcTypes as Set<string>)];
      dcTypes = null;
      dcTimer = null;
      broadcast({ type: "data-change", ops: types.map((type) => ({ type })) });
    }, 150);
  };
  return { allowCommit, allowResearch, broadcastDataChange };
};
