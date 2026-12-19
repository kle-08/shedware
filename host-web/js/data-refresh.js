// Who is told when shared data changes. A window of an app was always told; a home tile that runs an app was
// not, so a tile never saw what the app's own window (or another app) had just written — a player on the home
// screen could not follow the window it opened (AUDIT.md B67).

/**
 * The running apps to hand fresh data to after a change: those whose app reads one of the changed types. A
 * change that does not say which types it touched goes to every app that reads any data.
 * @template {{dataTypes?: Array<string>}} H
 * @param {Iterable<H>} handles running apps (windows or tiles), each with the data types its app may read
 * @param {Array<{type?: string}>|undefined} ops the change's operations, as the orchestrator announces them
 * @returns {Array<H>}
 */
export const appsForChange = (handles, ops) => {
  const changed = Array.isArray(ops) ? new Set(ops.map((o) => o && o.type).filter(Boolean)) : null;
  const out = [];
  for (const h of handles) {
    const reads = Array.isArray(h?.dataTypes) ? h.dataTypes : [];
    if (!reads.length) continue;
    if (!changed || !changed.size || reads.some((t) => changed.has(t))) out.push(h);
  }
  return out;
};
