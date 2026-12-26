// The built-in browser (issue #137, docs/browser.md). A Chromium-based browser runs on this machine with a
// profile of its own; the shell's browser window shows a stream of the tab on screen and sends the owner's
// mouse, keys and touches back. Real sites cannot be shown in a frame of the shell (most refuse it, and their
// cookies do not work there), so the page is drawn here and only its picture travels.
//
// The browser is driven over a pipe (--remote-debugging-pipe), never a debugging port: a port on 127.0.0.1 can
// be reached by every program on the machine, the caged build agent included, and whoever reaches it drives a
// browser signed in to the owner's accounts. The profile lives in the key folder, which the cage hides and the
// backup does not copy.
//
// Frames go to the shell as server-sent events, input comes back as POSTs: both behind the session check of
// every other route. The browser starts when a window opens and closes after PAI_BROWSER_IDLE_MS with none.
// Only the owner drives it in this first version: nothing gives the master or an app a way in.
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { Readable, Writable } from "node:stream";
import { settings } from "../config/settings.ts";
import { paths } from "../config/paths.ts";
import { agentEnv } from "../lib/child-env.ts";
import { readJsonOr, writeJsonAtomic } from "../lib/json-file.ts";
import { log } from "../lib/log.ts";

/** Where a Chromium-based browser is looked for, in this order: Brave (it blocks ads and trackers), Chrome, Chromium. */
export const BROWSER_CANDIDATES = [
  "/usr/bin/brave-browser",
  "/usr/bin/brave-browser-stable",
  "/opt/brave.com/brave/brave",
  "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser",
  "/usr/bin/google-chrome",
  "/usr/bin/google-chrome-stable",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/usr/bin/chromium",
  "/usr/bin/chromium-browser",
  "/snap/bin/chromium",
];

/** The browser to run: PAI_BROWSER_PATH when set (and there), else the first candidate on this machine. */
export const findBrowser = (wanted: string = settings.str("PAI_BROWSER_PATH"), exists: (p: string) => boolean = existsSync) =>
  wanted ? (exists(wanted) ? wanted : null) : (BROWSER_CANDIDATES.find(exists) ?? null);

const SEARCH = "https://www.google.com/search?q=";

/**
 * What the owner typed in the address bar, as an address to open: a web address as it is, a host name with
 * https in front (http for localhost), anything else as a search. Other schemes (file:, chrome:, javascript:)
 * are refused: null.
 */
export const toAddress = (typed: string): string | null => {
  const s = String(typed || "").trim();
  if (!s) return null;
  if (/^about:blank$/i.test(s)) return "about:blank";
  const web = (text: string) => {
    try {
      const u = new URL(text);
      return u.protocol === "http:" || u.protocol === "https:" ? u.href : null;
    } catch {
      return null;
    }
  };
  if (/^https?:\/\//i.test(s)) return web(s);
  if (!/\s/.test(s)) {
    if (/^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?([/?#]|$)/i.test(s)) return web("http://" + s);
    if (/^[^/?#:]+\.[a-z]{2,}(:\d+)?([/?#]|$)/i.test(s) || /^\d{1,3}(\.\d{1,3}){3}(:\d+)?([/?#]|$)/.test(s)) return web("https://" + s);
    if (/^[a-z][a-z0-9+.-]*:/i.test(s)) return null;
  }
  return SEARCH + encodeURIComponent(s);
};

const int = (v: any, lo: number, hi: number, dflt = lo) => {
  const n = Math.round(Number(v));
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : dflt;
};
const num = (v: any, lo: number, hi: number) => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : 0;
};
const word = (v: any, max: number) => String(v ?? "").slice(0, max);

const MOUSE_TYPES = new Set(["mousePressed", "mouseReleased", "mouseMoved"]);
const BUTTONS = new Set(["none", "left", "middle", "right"]);

/**
 * One input event from the shell, as the browser command that replays it, or null when it is not one the
 * window sends. Only these four kinds pass, every field is bounded, and nothing else of the event is kept.
 */
export const toCommand = (e: any): { method: string; params: Record<string, any> } | null => {
  if (!e || typeof e !== "object") return null;
  const modifiers = int(e.modifiers, 0, 15, 0);
  if (e.t === "mouse" && MOUSE_TYPES.has(e.type)) {
    return {
      method: "Input.dispatchMouseEvent",
      params: {
        type: e.type,
        x: num(e.x, 0, 10000),
        y: num(e.y, 0, 10000),
        button: BUTTONS.has(e.button) ? e.button : "none",
        buttons: int(e.buttons, 0, 7, 0),
        clickCount: int(e.clickCount, 0, 3, 0),
        modifiers,
      },
    };
  }
  if (e.t === "wheel") {
    return {
      method: "Input.dispatchMouseEvent",
      params: {
        type: "mouseWheel",
        x: num(e.x, 0, 10000),
        y: num(e.y, 0, 10000),
        deltaX: num(e.dx, -5000, 5000),
        deltaY: num(e.dy, -5000, 5000),
        modifiers,
      },
    };
  }
  if (e.t === "key" && (e.type === "down" || e.type === "up")) {
    const key = word(e.key, 32);
    // Enter types a line break; any other key with no text of its own only presses (puppeteer does the same).
    const text = e.type === "down" ? (key === "Enter" ? "\r" : modifiers & 6 ? "" : word(e.text, 8)) : "";
    const code = int(e.keyCode, 0, 255, 0);
    return {
      method: "Input.dispatchKeyEvent",
      params: {
        type: e.type === "up" ? "keyUp" : text ? "keyDown" : "rawKeyDown",
        key,
        code: word(e.code, 32),
        windowsVirtualKeyCode: code,
        nativeVirtualKeyCode: code,
        modifiers,
        ...(text ? { text, unmodifiedText: text } : {}),
      },
    };
  }
  // Finished text: what an input method composed (Vietnamese Telex, a phone keyboard) or what was pasted.
  if (e.t === "text" && typeof e.text === "string" && e.text) {
    return { method: "Input.insertText", params: { text: e.text.slice(0, 5000) } };
  }
  return null;
};

type Tab = { id: string; url: string; title: string; private?: boolean };
type Visit = { id: number; url: string; title: string; at: number };

/** The most pages the history keeps (newest first). */
export const HISTORY_MAX = 3000;

/**
 * The history after a page was opened: newest first, at most HISTORY_MAX. Opening the page that is already
 * newest (a reload, a page that rewrote its address) only refreshes that entry.
 */
export const addVisit = (list: Visit[], url: string, title: string, at: number): Visit[] => {
  if (list[0]?.url === url) return [{ ...list[0], title: title || list[0].title, at }, ...list.slice(1)];
  const id = Math.max(0, ...list.slice(0, 50).map((v) => v.id)) + 1;
  return [{ id, url, title, at }, ...list].slice(0, HISTORY_MAX);
};

/** The visits whose address or title holds every word of `q` (any case), newest first, at most `limit`. */
export const searchVisits = (list: Visit[], q: string, limit: number): Visit[] => {
  const words = String(q || "")
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean);
  const out: Visit[] = [];
  for (const v of list) {
    const hay = (v.url + " " + v.title).toLowerCase();
    if (words.every((w) => hay.includes(w))) out.push(v);
    if (out.length >= limit) break;
  }
  return out;
};
type View = { width: number; height: number; scale: number };
type Res = { write: (s: string) => boolean; once: (ev: string, fn: () => void) => any };

/** The browser window's server side: one browser, its tabs, and the windows watching it. */
export const createBrowser = ({ tx }: { tx: (key: string, vars?: Record<string, any>) => string }) => {
  let proc: ChildProcess | null = null;
  let starting: Promise<void> | null = null;
  let pipeIn: Writable | null = null;
  let seq = 0;
  const pending = new Map<number, { ok: (v: any) => void; fail: (e: Error) => void; timer: NodeJS.Timeout }>();
  const tabs = new Map<string, Tab>();
  const sessions = new Map<string, string>(); // tab id → its attached session
  let active: string | null = null;
  let ready = false; // the tabs the browser opened with are known: a page made after this is a new tab to show
  let casting = false;
  const viewers = new Set<Res>();
  let view: View = { width: 1280, height: 800, scale: 1 };
  let idle: NodeJS.Timeout | null = null;
  let stderrTail = "";
  // The pages the owner opened (not in a private tab): kept beside the profile, in the key folder.
  const historyFile = () => paths.keyDir("browser", "history.json");
  let history: Visit[] | null = null;
  const visits = (): Visit[] => (history ??= (readJsonOr(historyFile(), []) as Visit[]).filter((v) => v && typeof v.url === "string"));
  let saveTimer: NodeJS.Timeout | null = null;
  const saveHistory = () => {
    if (saveTimer) return;
    saveTimer = setTimeout(() => {
      saveTimer = null;
      try {
        writeJsonAtomic(historyFile(), visits(), { mode: 0o600 });
      } catch (e) {
        log.warn("browser", "could not save the history", e);
      }
    }, 1000);
    saveTimer.unref?.();
  };
  // The browser keeps a history of its own in the profile; when the owner clears the history, that file goes too,
  // the next time the browser is not running.
  let wipeOwn = false;
  const wipeBrowserHistory = () => {
    for (const f of ["History", "History-journal", "Visited Links"])
      rmSync(join(paths.keyDir("browser", "owner"), "Default", f), { force: true });
    wipeOwn = false;
  };
  // Private tabs share one browser context, like an incognito window: its cookies, storage and history live in
  // memory only and are thrown away when its last tab closes.
  let privateContext: string | null = null;
  // Headless, the browser names itself "HeadlessChrome", which some sites refuse; each tab says "Chrome" instead.
  let userAgent = "";

  const sse = (event: string, data: any) => {
    const line = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const r of viewers) r.write(line);
  };
  const tabList = () => [...tabs.values()].map((t) => ({ ...t, active: t.id === active }));
  let tabsTimer: NodeJS.Timeout | null = null;
  const emitTabs = () => {
    if (tabsTimer) return;
    tabsTimer = setTimeout(() => {
      tabsTimer = null;
      sse("tabs", { tabs: tabList() });
    }, 50);
  };

  /** One browser command; `session` addresses a tab. */
  const send = (method: string, params: Record<string, any> = {}, session?: string): Promise<any> =>
    new Promise((ok, fail) => {
      if (!pipeIn) return fail(new Error(tx("browser.closed")));
      const id = ++seq;
      const timer = setTimeout(() => {
        pending.delete(id);
        fail(new Error(`${method}: no answer`));
      }, 15000);
      pending.set(id, { ok, fail, timer });
      pipeIn.write(JSON.stringify({ id, method, params, ...(session ? { sessionId: session } : {}) }) + "\0");
    });
  const sendQuiet = (method: string, params: Record<string, any> = {}, session?: string) => {
    send(method, params, session).catch(() => {});
  };

  const activeSession = () => (active ? sessions.get(active) : undefined);

  const startCast = async () => {
    const s = activeSession();
    if (!s || !viewers.size) return;
    casting = true;
    await send(
      "Page.startScreencast",
      {
        format: "jpeg",
        quality: 60,
        maxWidth: Math.round(view.width * view.scale),
        maxHeight: Math.round(view.height * view.scale),
        everyNthFrame: 1,
      },
      s,
    );
  };
  const stopCast = () => {
    const s = activeSession();
    casting = false;
    if (s) sendQuiet("Page.stopScreencast", {}, s);
  };
  // One size change at a time, each with the size asked for last.
  let viewChain: Promise<void> = Promise.resolve();
  const applyView = () => {
    const run = async () => {
      const s = activeSession();
      if (s)
        await send(
          "Emulation.setDeviceMetricsOverride",
          { width: view.width, height: view.height, deviceScaleFactor: view.scale, mobile: false },
          s,
        );
    };
    const next = viewChain.then(run, run);
    viewChain = next.catch(() => {});
    return next;
  };

  /** Show a tab: attach to it, give it the window's size, and stream it to the viewers. */
  const activate = async (id: string) => {
    if (!tabs.has(id)) return;
    if (active && active !== id) stopCast();
    active = id;
    let s = sessions.get(id);
    if (!s) {
      s = (await send("Target.attachToTarget", { targetId: id, flatten: true })).sessionId as string;
      sessions.set(id, s);
      await send("Page.enable", {}, s);
      if (userAgent) await send("Emulation.setUserAgentOverride", { userAgent }, s);
    }
    sendQuiet("Target.activateTarget", { targetId: id });
    await applyView();
    if (viewers.size) await startCast();
    emitTabs();
  };
  const newTab = async (url = "about:blank", priv = false) => {
    if (priv && !privateContext) {
      privateContext = (await send("Target.createBrowserContext", { disposeOnDetach: false })).browserContextId as string;
      sendQuiet("Browser.setDownloadBehavior", { behavior: "deny", browserContextId: privateContext });
    }
    const { targetId } = await send("Target.createTarget", { url, ...(priv ? { browserContextId: privateContext } : {}) });
    const known = tabs.get(targetId);
    tabs.set(targetId, { id: targetId, url: known?.url ?? url, title: known?.title ?? "", ...(priv ? { private: true } : {}) });
    await activate(targetId);
  };

  /** A frame of the tab on screen goes to every viewer; the next one is asked for once they have taken it in. */
  const onFrame = (p: any, session: string) => {
    if (session !== activeSession()) return;
    const line = `event: frame\ndata: ${JSON.stringify({ w: p.metadata?.deviceWidth, h: p.metadata?.deviceHeight, d: p.data })}\n\n`;
    const slow: Promise<void>[] = [];
    for (const r of viewers) {
      if (!r.write(line))
        slow.push(
          new Promise((done) => {
            const t = setTimeout(done, 3000);
            r.once("drain", () => {
              clearTimeout(t);
              done();
            });
          }),
        );
    }
    Promise.all(slow).then(() => sendQuiet("Page.screencastFrameAck", { sessionId: p.sessionId }, session));
  };

  const onEvent = (method: string, p: any, session?: string) => {
    if (method === "Target.targetCreated" || method === "Target.targetInfoChanged") {
      const info = p.targetInfo;
      if (info?.type !== "page") return;
      const fresh = !tabs.has(info.targetId);
      const priv = !!privateContext && info.browserContextId === privateContext;
      tabs.set(info.targetId, { id: info.targetId, url: info.url, title: info.title, ...(priv ? { private: true } : {}) });
      // A page opened by a page (a link to a new tab, a sign-in popup) comes on screen, as in a browser.
      if (fresh && ready && info.openerId) activate(info.targetId).catch((e) => log.warn("browser", "could not show the new tab", e));
      emitTabs();
    } else if (method === "Target.targetDestroyed" || method === "Target.detachedFromTarget") {
      const id = p.targetId;
      if (method === "Target.targetDestroyed") {
        tabs.delete(id);
        // The last private tab closed: its context, and everything the sites put in it, is thrown away.
        if (privateContext && ![...tabs.values()].some((t) => t.private)) {
          const ctx = privateContext;
          privateContext = null;
          sendQuiet("Target.disposeBrowserContext", { browserContextId: ctx });
        }
      }
      for (const [tid, s] of sessions) if (s === p.sessionId || tid === id) sessions.delete(tid);
      if (id === active && method === "Target.targetDestroyed") {
        active = null;
        const next = [...tabs.keys()].at(-1);
        (next ? activate(next) : newTab()).catch((e) => log.warn("browser", "could not show another tab", e));
      }
      emitTabs();
    } else if (method === "Page.screencastFrame" && session) onFrame(p, session);
    else if ((method === "Page.loadEventFired" || method === "Page.domContentEventFired") && session) {
      // A page's title is not always announced when it loads: ask for it. A page that loaded in a tab that is not
      // private goes into the history.
      const id = [...sessions].find(([, s]) => s === session)?.[0];
      if (id)
        send("Target.getTargetInfo", { targetId: id })
          .then(({ targetInfo: info }) => {
            const tab = tabs.get(id);
            if (info && tab) {
              tabs.set(id, { ...tab, url: info.url, title: info.title });
              if (!tab.private && /^https?:/i.test(info.url)) {
                history = addVisit(visits(), info.url, info.title, Date.now());
                saveHistory();
              }
            }
            emitTabs();
          })
          .catch(() => {});
    } else if (method === "Page.javascriptDialogOpening" && session === activeSession()) {
      sse("dialog", { type: p.type, message: word(p.message, 2000), value: word(p.defaultPrompt, 500) });
    } else if (method === "Page.javascriptDialogClosed" && session === activeSession()) sse("dialog", null);
  };

  const onMessage = (text: string) => {
    let msg: any;
    try {
      msg = JSON.parse(text);
    } catch {
      return;
    }
    if (typeof msg.id === "number") {
      const p = pending.get(msg.id);
      if (!p) return;
      pending.delete(msg.id);
      clearTimeout(p.timer);
      if (msg.error) p.fail(new Error(String(msg.error.message || "browser error")));
      else p.ok(msg.result || {});
    } else if (msg.method) onEvent(msg.method, msg.params || {}, msg.sessionId);
  };

  const reset = () => {
    for (const p of pending.values()) {
      clearTimeout(p.timer);
      p.fail(new Error(tx("browser.closed")));
    }
    pending.clear();
    tabs.clear();
    sessions.clear();
    active = null;
    ready = false;
    casting = false;
    userAgent = "";
    privateContext = null;
    viewChain = Promise.resolve();
    pipeIn = null;
    proc = null;
  };

  const launch = async () => {
    const bin = findBrowser();
    if (!bin) throw new Error(tx("browser.none"));
    const dir = paths.keyDir("browser", "owner");
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    if (wipeOwn) wipeBrowserHistory();
    const args = [
      `--user-data-dir=${dir}`,
      "--remote-debugging-pipe",
      "--no-first-run",
      "--no-default-browser-check",
      "--password-store=basic", // no keyring prompt that nobody could answer
      // Headless: a browser with a real window (on a virtual display) keeps part of the page's size to itself —
      // it is never narrower than about 500 px, and a bar it shows above the page shrinks it — so a phone's view
      // cannot be matched and clicks land off. The new headless mode is the same browser, drawn off screen.
      "--headless=new",
      "--window-size=1280,800",
      "about:blank",
    ];
    // The browser gets no secret of the orchestrator's environment (provider keys and the like).
    const p = spawn(bin, args, { env: agentEnv(), stdio: ["ignore", "ignore", "pipe", "pipe", "pipe"] });
    proc = p;
    pipeIn = p.stdio[3] as Writable;
    stderrTail = "";
    (p.stdio[2] as Readable).on("data", (c) => (stderrTail = (stderrTail + c).slice(-1500)));
    let buf = "";
    (p.stdio[4] as Readable).on("data", (c) => {
      buf += c;
      let end;
      while ((end = buf.indexOf("\0")) >= 0) {
        onMessage(buf.slice(0, end));
        buf = buf.slice(end + 1);
      }
    });
    pipeIn.on("error", () => {});
    p.on("exit", (code) => {
      if (proc !== p) return;
      log.info("browser", `the browser stopped (code ${code})`);
      reset();
      if (wipeOwn) wipeBrowserHistory();
      sse("state", { status: "closed", error: tx("browser.closed") });
    });
    p.on("error", (e) => log.warn("browser", "could not run the browser", e));
    userAgent = String((await send("Browser.getVersion")).userAgent || "").replace(/HeadlessChrome/g, "Chrome");
    // Downloads have nowhere to go yet (docs/browser.md): refused, rather than written to a folder on this machine.
    sendQuiet("Browser.setDownloadBehavior", { behavior: "deny" });
    await send("Target.setDiscoverTargets", { discover: true });
    const { targetInfos } = await send("Target.getTargets");
    for (const t of targetInfos || []) if (t.type === "page") tabs.set(t.targetId, { id: t.targetId, url: t.url, title: t.title });
    ready = true;
    const first = [...tabs.keys()][0];
    if (first) await activate(first);
    else await newTab();
    log.info("browser", `started ${bin.split("/").pop()}`);
  };

  const ensureStarted = async () => {
    if (proc && pipeIn && active) return;
    if (!starting)
      starting = launch()
        .catch((e) => {
          const p = proc;
          reset();
          p?.kill();
          if (stderrTail) log.warn("browser", `start failed; its last words: ${stderrTail.slice(-400)}`);
          throw e;
        })
        .finally(() => {
          starting = null;
        });
    return starting;
  };

  const stop = () => {
    const p = proc;
    if (!p) return;
    sendQuiet("Browser.close");
    setTimeout(() => {
      if (p.exitCode === null) p.kill("SIGKILL");
    }, 3000).unref();
  };
  process.on("exit", () => {
    proc?.kill("SIGKILL");
  });

  /** GET /browser/stream: frames, the tab list and dialogs, as server-sent events, while the window is open. */
  const handleStream = (req: any, res: any) => {
    res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive" });
    res.write(": connected\n\n");
    viewers.add(res);
    if (idle) clearTimeout(idle);
    idle = null;
    const ping = setInterval(() => res.write(": ping\n\n"), 20000);
    req.on("close", () => {
      clearInterval(ping);
      viewers.delete(res);
      if (viewers.size) return;
      stopCast();
      idle = setTimeout(stop, settings.num("PAI_BROWSER_IDLE_MS"));
      idle.unref();
    });
    res.write(`event: state\ndata: ${JSON.stringify({ status: "starting" })}\n\n`);
    ensureStarted()
      .then(async () => {
        res.write(`event: state\ndata: ${JSON.stringify({ status: "ready" })}\n\n`);
        res.write(`event: tabs\ndata: ${JSON.stringify({ tabs: tabList() })}\n\n`);
        if (!casting) await startCast();
      })
      .catch((e) => res.write(`event: state\ndata: ${JSON.stringify({ status: "error", error: String(e.message || e) })}\n\n`));
  };

  /** POST /browser/input: the owner's mouse, wheel, keys and typed text, replayed in order on the tab on screen. */
  const handleInput = (body: any) => {
    const s = activeSession();
    if (!s) return { ok: false, error: tx("browser.closed") };
    const events = Array.isArray(body?.events) ? body.events.slice(0, 200) : [];
    let sent = 0;
    for (const e of events) {
      const c = toCommand(e);
      if (!c) continue;
      sendQuiet(c.method, c.params, s);
      sent++;
    }
    return { ok: true, sent };
  };

  /** POST /browser/do: the window's buttons (address, back, forward, reload, tabs, a page's dialog) and its size. */
  const handleDo = async (body: any) => {
    const op = String(body?.op || "");
    // The history is the OS's own list: it is read and cleared without starting the browser.
    if (op === "history") return { ok: true, visits: searchVisits(visits(), String(body.q || ""), int(body.limit, 1, 500, 100)) };
    if (op === "history-remove") {
      history = visits().filter((v) => v.id !== Number(body.id));
      saveHistory();
      return { ok: true };
    }
    if (op === "history-clear") {
      history = [];
      saveHistory();
      wipeOwn = true;
      if (!proc) wipeBrowserHistory();
      return { ok: true };
    }
    try {
      await ensureStarted();
      const s = activeSession();
      if (!s) return { ok: false, error: tx("browser.closed") };
      if (op === "go") {
        const url = toAddress(body.url);
        if (!url) return { ok: false, error: tx("browser.badAddress") };
        await send("Page.navigate", { url }, s);
      } else if (op === "back" || op === "forward") {
        const h = await send("Page.getNavigationHistory", {}, s);
        const entry = h.entries?.[h.currentIndex + (op === "back" ? -1 : 1)];
        if (entry) await send("Page.navigateToHistoryEntry", { entryId: entry.id }, s);
      } else if (op === "reload") await send("Page.reload", {}, s);
      else if (op === "stop") await send("Page.stopLoading", {}, s);
      else if (op === "view") {
        view = { width: int(body.width, 200, 3840, 1280), height: int(body.height, 150, 2160, 800), scale: num(body.scale, 1, 3) || 1 };
        await applyView();
        if (viewers.size) {
          stopCast();
          await startCast();
        }
      } else if (op === "tab-new") await newTab(toAddress(body.url || "") || "about:blank", body.private === true);
      else if (op === "tab-switch") await activate(String(body.id || ""));
      else if (op === "tab-close") {
        const id = String(body.id || "");
        if (tabs.has(id)) await send("Target.closeTarget", { targetId: id });
      } else if (op === "dialog") {
        await send(
          "Page.handleJavaScriptDialog",
          { accept: !!body.accept, ...(typeof body.text === "string" ? { promptText: body.text.slice(0, 2000) } : {}) },
          s,
        );
      } else return { ok: false, error: "unknown op" };
      return { ok: true };
    } catch (e: any) {
      return { ok: false, error: String(e?.message || e) };
    }
  };

  return { handleStream, handleInput, handleDo, stop, running: () => !!proc };
};
