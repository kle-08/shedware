// The activity feed (what the OS did, kept in memory, in a log file and pushed live) and `sayDone`, the chat
// line that is also stored so it survives a reload. Moved out of server.mjs unchanged (AUDIT.md Phase 3).
import { log } from "../lib/log.ts";
import { appendFileSync, readFileSync } from "node:fs";
import { paths } from "../config/paths.ts";
import { ALL_GRANTS } from "../storage/entities.mjs";
import { MESSAGES } from "../i18n/messages/server.mjs";

type Deps = { broadcast: (event: any) => void; entities: any; tx: (key: string, vars?: Record<string, unknown>) => string };
/** `n`: how many times in a row this same line was logged (absent = once); `ts` is the last time. */
export type ActivityItem = { ts: string; kind: string; text: string; n?: number };

export const createActivity = ({ broadcast, entities, tx }: Deps) => {
  // Activity feed: a human-readable log of what the OS DID (builds, heals,
  // improves, renames, deletes) so the owner can see what the master has been up to —
  // especially once work runs in the background. Kept in a ring + a log file
  // (survives restart) + pushed live over SSE.
  // PAI_ACTIVITY_LOG: a throwaway orchestrator (tests) keeps its lines out of the owner's feed, and starts empty.
  const ACTIVITY_LOG = paths.state("PAI_ACTIVITY_LOG", "activity.log");
  const activityRing: ActivityItem[] = [];
  try {
    for (const l of readFileSync(ACTIVITY_LOG, "utf8").trim().split("\n").slice(-300)) {
      if (!l) continue;
      const item: ActivityItem = JSON.parse(l);
      const last = activityRing[activityRing.length - 1];
      // The file keeps every line; the feed shows a run of the same line once (see logActivity).
      if (last && last.kind === item.kind && last.text === item.text) {
        last.n = item.n && item.n > 1 ? item.n : (last.n || 1) + 1;
        last.ts = item.ts;
      } else activityRing.push(item);
    }
  } catch {
    /* not there or not valid JSON: keep the default */
  }
  const logActivity = (kind: string, text: string): void => {
    // The same line again, right after itself (an app that logs the same words on every scheduled run): one
    // entry with a count and the latest time, not a new one. On the first real install 60 of the last 100
    // entries were one app's "weather init", and the 14 lines the master is shown as "recent" were all that line.
    const last = activityRing[activityRing.length - 1];
    const repeat = !!last && last.kind === kind && last.text === text;
    const item: ActivityItem = repeat ? last : { ts: "", kind, text };
    item.ts = new Date().toISOString();
    if (repeat) item.n = (item.n || 1) + 1;
    else activityRing.push(item);
    if (activityRing.length > 300) activityRing.shift();
    try {
      appendFileSync(ACTIVITY_LOG, JSON.stringify(item) + "\n");
    } catch (e) {
      log.warn("activity/log", "appendFileSync failed", e);
    }
    broadcast({ type: "activity", item });
  };
  // A completion/report line: shown live AND persisted as an `os` utterance so it survives reload.
  // The chat history (/shell/history) loads only utterances; a build's "✓ xong" was broadcast-only,
  // so after a reload the chat kept the "đang dựng…" promise but never its resolution. Progress lines
  // (cargo running, "tự sửa lần N…") stay ephemeral — use plain broadcast for those.
  const sayDone = (text: string): void => {
    broadcast({ type: "reply", text });
    try {
      entities.commit({ actor: "master", grants: ALL_GRANTS, ops: [{ kind: "create", type: "utterance", data: { role: "os", text } }] });
    } catch (e) {
      log.warn("activity/log", "entities.commit failed", e);
    }
  };
  // A request status as a word for the activity log; a status without an entry is shown as is.
  const statusText = (status: string): string =>
    (MESSAGES as Record<string, unknown>)[`status.${status}`] ? tx(`status.${status}`) : status;
  return { activityRing, logActivity, sayDone, statusText };
};
