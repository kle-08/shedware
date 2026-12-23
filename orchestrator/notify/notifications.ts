// Everything that tells the owner something when they are not looking: presence, the notice for a new chat
// message, per-source switches, quiet hours and the gap between sends, the held queue, the inbox, and the
// one entry point `notifyOwner`. Moved out of server.mjs unchanged (AUDIT.md Phase 3). See docs/push.md.
import { rowCaps } from "../lib/app-caps.ts";
import { writeJsonAtomic } from "../lib/json-file.ts";
import { log } from "../lib/log.ts";
import { readFileSync, writeFileSync } from "node:fs";
import { paths } from "../config/paths.ts";
import { settings } from "../config/settings.ts";
import { okAppId } from "../lib/app-id.ts";
import { createPush } from "./push.mjs";

type Deps = {
  /** The orchestrator database (app list, names, capabilities). */
  db: any;
  /** The entity store (only for new ids). */
  entities: any;
  /** Sends an event to every open page. */
  broadcast: (event: any) => void;
  /** The server's translator. */
  tx: (key: string, vars?: Record<string, unknown>) => string;
};

type Quiet = { from: string; to: string };
type Prefs = { muted?: string[]; quiet?: Quiet | null; gap?: number };
/** What goes to a device. */
type Note = { title: string; body?: string; app?: string | null; tag?: string | null; os?: boolean };
/** One line of the inbox. */
type InboxItem = {
  id: string;
  ts: string;
  source: string;
  app: string | null;
  title: string;
  body: string;
  read: boolean;
  /** What the notice is about ("approval-<app id>"), so it can be settled when that thing is over. */
  tag?: string | null;
};
type Source = { id: string; kind: string; name: string; on: boolean };
type NotifyArgs = Note & {
  source: string;
  push?: boolean;
  unbounded?: boolean;
  /** Set for a time the owner chose (a reminder): quiet hours and the gap do not hold it. */
  timed?: boolean;
  perHour?: number;
  perDay?: number;
};
type NotifyResult = {
  ok: boolean;
  id?: string;
  muted?: boolean;
  limited?: boolean;
  held?: boolean;
  sent?: number;
  failed?: number;
  devices?: number;
};
const message = (e: unknown): string => String((e && (e as Error).message) || e);

export const createNotifications = ({ db, entities, broadcast, tx }: Deps) => {
  // Is the owner looking at an OS page right now? Each visible page says so every 20s (POST /presence) and
  // says when it is hidden or closed; a page not heard from for 45s no longer counts.
  const presence = new Map<string, number>(); // page id -> last "visible" (ms)
  const ownerWatching = () => {
    const now = Date.now();
    for (const [id, ts] of presence) if (now - ts > 45000) presence.delete(id);
    return presence.size > 0;
  };
  const setPresence = ({ id, visible }: { id?: unknown; visible?: unknown } = {}) => {
    const k = String(id || "").slice(0, 40);
    if (!k) return { ok: false };
    if (visible) presence.set(k, Date.now());
    else presence.delete(k);
    return { ok: true };
  };
  const chatNotice = (text: unknown): void => {
    if (ownerWatching()) return;
    const plain = String(text)
      .replace(/```[\s\S]*?```/g, " ")
      .replace(/[*_`>#]/g, "")
      .replace(/\s+/g, " ")
      .trim();
    if (plain)
      notifyOwner({
        source: "os:chat",
        os: true,
        tag: "chat",
        perHour: 30,
        perDay: 120,
        title: tx("push.chat.title"),
        body: plain.slice(0, 200),
      });
  };
  // Notifications to the owner's devices when no page is open (push.mjs, docs/push.md). An app is untrusted,
  // so what it may send is bounded per source: a few an hour, a couple of dozen a day; the rest are dropped
  // (and say so in the activity feed once). `os` marks the OS's own notices (approval waiting, build failed).
  const push = createPush();
  const pushSent = new Map<string, number[]>(); // source -> send times (ms)
  const PUSH_PER_HOUR = settings.num("PAI_PUSH_PER_HOUR"),
    PUSH_PER_DAY = settings.num("PAI_PUSH_PER_DAY");
  // What the owner switched off (Settings → Notifications, or the master's set_notifications): a list of
  // sources — "app:<id>", "os:approval", "os:failed". Off = nothing from that source reaches any device.
  const NOTIFY_PREFS = paths.state("PAI_NOTIFY_PREFS", "notify-prefs.json");
  const readNotifyPrefs = (): Prefs => {
    try {
      const p = JSON.parse(readFileSync(NOTIFY_PREFS, "utf8"));
      return p && typeof p === "object" ? p : {};
    } catch {
      return {};
    }
  };
  const writeNotifyPrefs = (patch: Prefs) => writeJsonAtomic(NOTIFY_PREFS, { ...readNotifyPrefs(), ...patch });
  const notifyMuted = () => {
    const m = readNotifyPrefs().muted;
    return new Set(Array.isArray(m) ? m : []);
  };
  // WHEN the owner's devices may be reached (the inbox is not affected — everything is still kept there):
  //   quiet {from,to} "HH:MM" in the orchestrator's local time (may wrap midnight) — nothing is sent between;
  //   gap   minutes — at most one send per gap; what arrives meanwhile is held.
  // What was held goes out as ONE notification as soon as sending is allowed again (flushHeld, every minute).
  const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
  const notifyTiming = () => {
    const p = readNotifyPrefs();
    const q =
      p.quiet && HHMM.test(p.quiet.from) && HHMM.test(p.quiet.to) && p.quiet.from !== p.quiet.to
        ? { from: p.quiet.from, to: p.quiet.to }
        : null;
    return { quiet: q, gap: Math.min(Math.max(Math.round(Number(p.gap) || 0), 0), 240) };
  };
  const setNotifyTiming = ({ quiet, gap }: { quiet?: Quiet | string | false | null; gap?: unknown } = {}) => {
    const patch: Prefs = {};
    if (quiet !== undefined) {
      if (quiet === null || quiet === "off" || quiet === false) patch.quiet = null;
      else {
        const q = typeof quiet === "string" ? { from: quiet.split("-")[0], to: quiet.split("-")[1] } : quiet;
        if (!q || !HHMM.test(String(q.from)) || !HHMM.test(String(q.to)) || q.from === q.to)
          return { ok: false, error: tx("push.timing.badQuiet") };
        patch.quiet = { from: q.from, to: q.to };
      }
    }
    if (gap !== undefined) {
      const g = Math.round(Number(gap));
      if (!Number.isFinite(g) || g < 0 || g > 240) return { ok: false, error: tx("push.timing.badGap") };
      patch.gap = g;
    }
    try {
      writeNotifyPrefs(patch);
    } catch (e) {
      return { ok: false, error: message(e) };
    }
    return { ok: true, ...notifyTiming() };
  };
  const inQuiet = (ms: number): boolean => {
    const { quiet } = notifyTiming();
    if (!quiet) return false;
    const d = new Date(ms),
      cur = d.getHours() * 60 + d.getMinutes();
    const m = (s: string) => Number(s.slice(0, 2)) * 60 + Number(s.slice(3));
    const a = m(quiet.from),
      b = m(quiet.to);
    return a < b ? cur >= a && cur < b : cur >= a || cur < b;
  };
  let lastPushAt = 0;
  let held: Note[] = []; // sends waiting for quiet hours / the gap to pass
  const canPushNow = (ms: number): boolean => !inQuiet(ms) && ms - lastPushAt >= notifyTiming().gap * 60000;
  const flushHeld = async (ms = Date.now()) => {
    if (!held.length || !canPushNow(ms)) return 0;
    const batch = held;
    held = [];
    lastPushAt = ms;
    const note: Note =
      batch.length === 1
        ? batch[0]
        : {
            title: tx("push.held.title", { n: batch.length }),
            body: batch
              .slice(-3)
              .map((b) => b.title)
              .join(" · "),
            tag: "held",
            os: false,
            app: null,
          };
    try {
      await push.send(note);
    } catch (e) {
      log.warn("notify/notifications", "push.send failed", e);
    }
    return batch.length;
  };
  const OS_SOURCES = ["os:chat", "os:tasks", "os:reminders", "os:approval", "os:failed"];
  /** Every source that can reach a device, with its switch: the OS's own notices, then each app that can
   *  notify while closed (notify + schedule). */
  const notifySources = (): Source[] => {
    const muted = notifyMuted();
    const out: Source[] = OS_SOURCES.map((id) => ({ id, kind: "os", name: tx("push.src." + id.slice(3)), on: !muted.has(id) }));
    for (const a of db.allApps()) {
      let caps: Record<string, unknown> = {};
      try {
        caps = JSON.parse(a.caps);
      } catch {
        /* not there or not valid JSON: keep the default */
      }
      if (caps.notify === true && caps.schedule)
        out.push({ id: "app:" + a.app_id, kind: "app", name: a.name || a.app_id, on: !muted.has("app:" + a.app_id) });
    }
    return out;
  };
  const setNotifySource = (source: string, on: unknown) => {
    const src = notifySources().find((s) => s.id === source);
    if (!src) return { ok: false, error: tx("push.src.unknown") };
    const muted = notifyMuted();
    if (on) muted.delete(source);
    else muted.add(source);
    try {
      writeNotifyPrefs({ muted: [...muted] });
    } catch (e) {
      return { ok: false, error: message(e) };
    }
    return { ok: true, source, name: src.name, on: !!on };
  };
  // The INBOX: every notification that got through (not muted, within its source's bound) is kept here,
  // read or unread, so it is still there after the toast or the device's banner is gone. One list for all
  // devices; the newest NOTIF_KEEP are kept.
  const NOTIF_FILE = paths.state("PAI_NOTIF_FILE", "notifications.json");
  const NOTIF_KEEP = 200;
  const loadNotifs = (): InboxItem[] => {
    try {
      const a = JSON.parse(readFileSync(NOTIF_FILE, "utf8"));
      return Array.isArray(a) ? a : [];
    } catch {
      return [];
    }
  };
  const saveNotifs = (list: InboxItem[]) => {
    try {
      writeJsonAtomic(NOTIF_FILE, list.slice(0, NOTIF_KEEP));
    } catch (e) {
      log.warn("notify/notifications", "writeFileSync failed", e);
    }
  };
  const notifState = () => {
    const items = loadNotifs();
    return { ok: true, items, unread: items.filter((n) => !n.read).length };
  };
  const markNotifsRead = (ids?: unknown) => {
    const list = loadNotifs(),
      only = Array.isArray(ids) ? new Set(ids.map(String)) : null;
    let changed = 0;
    for (const n of list)
      if (!n.read && (!only || only.has(n.id))) {
        n.read = true;
        changed++;
      }
    if (changed) {
      saveNotifs(list);
      broadcast({ type: "notifications" });
    }
    return { ok: true, changed, unread: list.filter((n) => !n.read).length };
  };
  /**
   * The thing a notice asked for is done (the approval it announced was given or refused): every unread notice
   * with that tag becomes read. Without this the bell kept saying "Approval needed" after the owner had approved.
   */
  const settleNotifs = (tag: string) => {
    const list = loadNotifs();
    let changed = 0;
    for (const n of list)
      if (!n.read && tag && n.tag === tag) {
        n.read = true;
        changed++;
      }
    if (changed) {
      saveNotifs(list);
      broadcast({ type: "notifications" });
    }
    return { ok: true, changed };
  };
  /**
   * One notification for the owner: kept in the inbox, shown on any open page, and — unless `push` is false
   * (the owner is looking at the app that raised it) — sent to their devices.
   */
  const notifyOwner = async ({
    source,
    title,
    body = "",
    app = null,
    tag = null,
    os = false,
    push: toDevices = true,
    unbounded = false,
    timed = false,
    perHour = PUSH_PER_HOUR,
    perDay = PUSH_PER_DAY,
  }: NotifyArgs): Promise<NotifyResult> => {
    if (notifyMuted().has(source)) return { ok: false, muted: true };
    const now = Date.now();
    if (!unbounded) {
      // the owner's own test button is not an app: no bound
      const times = (pushSent.get(source) || []).filter((ts) => now - ts < 86400000);
      if (times.length >= perDay || times.filter((ts) => now - ts < 3600000).length >= perHour) {
        pushSent.set(source, times);
        return { ok: false, limited: true };
      }
      times.push(now);
      pushSent.set(source, times);
    }
    const item: InboxItem = {
      id: "n-" + entities.ulid().slice(0, 12),
      ts: new Date(now).toISOString(),
      source,
      app: app || null,
      title: String(title || "").slice(0, 120),
      body: String(body || "").slice(0, 600),
      read: false,
      ...(tag ? { tag: String(tag).slice(0, 120) } : {}),
    };
    saveNotifs([item, ...loadNotifs()]);
    broadcast({ type: "notification", item });
    if (!toDevices) return { ok: true, id: item.id };
    // Quiet hours / the gap: kept in the inbox above, sent later as one (the owner's own test goes now).
    // A reminder goes at the time the owner asked for, and does not push what is held further back.
    if (!unbounded && !timed && !canPushNow(now)) {
      held.push({ title, body, app, tag, os });
      if (held.length > 50) held.shift();
      return { ok: true, id: item.id, held: true };
    }
    if (!timed) lastPushAt = now;
    try {
      return await push.send({ title, body, app, tag, os });
    } catch {
      return { ok: false };
    }
  };
  /** An app on screen (window or widget) raised a notification: same switch and bound as a background one,
   *  kept in the inbox, but not pushed to devices — the owner is in front of it. */
  const handleAppNotify = async ({ app_id, title, body }: { app_id?: unknown; title?: unknown; body?: unknown } = {}) => {
    const row = okAppId(app_id) ? db.latestVersion(app_id) : null;
    let caps: Record<string, unknown> = {};
    try {
      caps = rowCaps(row);
    } catch {
      /* not there or not valid JSON: keep the default */
    }
    if (!row || caps.notify !== true) return { ok: false, error: tx("err.cap.notify") };
    const name = db.appName(app_id) || app_id;
    const r = await notifyOwner({
      source: "app:" + app_id,
      app: app_id as string,
      title: `${name}: ${String(title || "").slice(0, 100)}`,
      body: String(body || ""),
      push: false,
    });
    return { ok: !!r.ok, muted: !!r.muted, limited: !!r.limited };
  };
  return {
    push,
    setPresence,
    chatNotice,
    notifyTiming,
    setNotifyTiming,
    flushHeld,
    notifySources,
    setNotifySource,
    notifState,
    markNotifsRead,
    settleNotifs,
    notifyOwner,
    handleAppNotify,
  };
};
