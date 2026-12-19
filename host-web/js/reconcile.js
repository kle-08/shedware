// Pure helpers for re-syncing the chat thread with the server after a missed live event. SSE has no
// replay: an event broadcast while the socket was down (tab in the background, a network blip, an
// orchestrator restart) is simply gone, while the thing it announced is safely in the stored history.
// These decide what the thread is missing; app.js does the fetching and the DOM. No DOM in here so it
// runs under node (host-web/e2e/reconcile-test.mjs).

const timeOf = (ts) => {
  const n = typeof ts === "number" ? ts : Date.parse(ts);
  return Number.isFinite(n) ? n : 0;
};

/**
 * Design cards the stored history has but the thread does not show.
 * @param {Array<{created_at?:string|number, data?:{design_id?:string, design_name?:string}}>} items history, any order
 * @param {(id:string) => boolean} isShown true when a card for that design is already on screen
 * @returns {Array<{id:string, name:string, ts:string|number|undefined}>} oldest first, one per design
 */
export const missingDesigns = (items, isShown) => {
  const out = [],
    seen = new Set();
  for (const e of [...(Array.isArray(items) ? items : [])].sort((a, b) => timeOf(a?.created_at) - timeOf(b?.created_at))) {
    const id = e && e.data && e.data.design_id;
    if (typeof id !== "string" || !id || seen.has(id)) continue;
    seen.add(id);
    if (!isShown(id)) out.push({ id, name: e.data.design_name || "", ts: e.created_at });
  }
  return out;
};

/**
 * Did one of these designs land at or after `since`? (The in-progress card started then, so such a
 * design is the one it was waiting for and the card can go.)
 * @param {Array<{ts:string|number|undefined}>} designs
 * @param {number} since epoch ms
 */
export const anySince = (designs, since) => designs.some((d) => timeOf(d.ts) >= since);
