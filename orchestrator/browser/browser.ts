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
// every other route. Only opening a window starts the browser, input and the buttons that drive it are refused
// while no window stream is open, and the browser closes PAI_BROWSER_IDLE_MS after the last stream closed.
//
// There are two of them, each with a profile of its own: the owner's, which only the owner drives, and the
// assistant's ("master"), which the browser agent drives during a run the owner started (browser/agent.ts) and
// which the owner signs in to the sites they choose. The assistant's has autofill and saved passwords off, and
// while the agent drives it the owner's window watches: its input waits until the run ends or hands over.
import { randomBytes } from "node:crypto";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import {
  chmodSync,
  existsSync,
  lchownSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { release, tmpdir } from "node:os";
import { join } from "node:path";
import type { Readable, Writable } from "node:stream";
import { settings } from "../config/settings.ts";
import { paths } from "../config/paths.ts";
import { readJsonOr, writeJsonAtomic } from "../lib/json-file.ts";
import { log } from "../lib/log.ts";
import { startEgressProxy } from "./egress-proxy.ts";

/** Where a Chromium-based browser is looked for, in this order: Brave (it blocks ads and trackers), Chrome, Chromium.
 *  The server is Linux (docs/install.md): the keys, the user agent and the process checks assume it. */
export const BROWSER_CANDIDATES = [
  "/usr/bin/brave-browser",
  "/usr/bin/brave-browser-stable",
  "/opt/brave.com/brave/brave",
  "/usr/bin/google-chrome",
  "/usr/bin/google-chrome-stable",
  "/usr/bin/chromium",
  "/usr/bin/chromium-browser",
  "/snap/bin/chromium",
];

/** The browser to run: PAI_BROWSER_PATH when set (and there), else the first candidate on this machine. */
export const findBrowser = (wanted: string = settings.str("PAI_BROWSER_PATH"), exists: (p: string) => boolean = existsSync) =>
  wanted ? (exists(wanted) ? wanted : null) : (BROWSER_CANDIDATES.find(exists) ?? null);

/** The ordinary user the browser runs as when the OS itself runs as root (the Docker image). */
export const BROWSER_USER = "pai-browser";
const idsOf = (name: string): { uid: number; gid: number } | null => {
  const id = (flag: string) => {
    const r = spawnSync("id", [flag, name], { encoding: "utf8" });
    return r.status === 0 ? Number(r.stdout.trim()) : NaN;
  };
  const uid = id("-u"),
    gid = id("-g");
  return Number.isInteger(uid) && uid > 0 && Number.isInteger(gid) && gid > 0 ? { uid, gid } : null;
};
/**
 * Who the browser runs as. A Chromium-based browser refuses to start as root with its sandbox on, and the sandbox
 * is never turned off for it: as root (the Docker image) it runs as BROWSER_USER, an ordinary user with nothing of
 * its own but the folders the browser writes, which are then outside the key folder (paths.browserOwn): the key
 * folder stays root's alone. Not root: as this process, with everything in the key folder.
 * @returns null: as this process; false: root, and there is no such user
 */
export const browserUserFor = (
  uid: number | undefined,
  lookup: (name: string) => { uid: number; gid: number } | null = idsOf,
): { uid: number; gid: number } | null | false => (uid !== 0 ? null : (lookup(BROWSER_USER) ?? false));
let _runAs: { uid: number; gid: number } | null | false | undefined;
const browserUser = () => (_runAs !== undefined ? _runAs : (_runAs = browserUserFor(process.getuid?.())));
/**
 * What a command run as the browser's user is started with: that user, and an environment of one variable. The
 * orchestrator's own holds keys, and a process can read the environment of another of the same user.
 */
const asBrowser = (as: { uid: number; gid: number }) => ({ uid: as.uid, gid: as.gid, env: { PATH: "/usr/bin:/bin" } });
/**
 * Remove things inside the folders the browser writes. Where they are another user's (browserUser), they are
 * removed as that user: root would follow a link left there, with root's rights.
 * @returns false when something could not be removed
 */
const removeOwn = (list: string[]): boolean => {
  const as = browserUser();
  if (as) return spawnSync("rm", ["-rf", "--", ...list], { ...asBrowser(as), stdio: "ignore", timeout: 120000 }).status === 0;
  for (const p of list) rmSync(p, { recursive: true, force: true });
  return true;
};
/** The lock a browser leaves in its profile, and what goes with it. */
const LOCK_FILES = ["SingletonLock", "SingletonSocket", "SingletonCookie"];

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

/**
 * The mouse pointers the window may show (CSS cursor keywords). The page is a picture in the window, so the
 * pointer the page asks for is looked up where the owner's mouse is and shown over the picture; anything else
 * (a custom picture, a value a page made up) is shown as the default pointer.
 */
export const CURSORS = new Set([
  "default",
  "pointer",
  "text",
  "vertical-text",
  "move",
  "grab",
  "grabbing",
  "crosshair",
  "not-allowed",
  "no-drop",
  "help",
  "wait",
  "progress",
  "copy",
  "alias",
  "cell",
  "context-menu",
  "col-resize",
  "row-resize",
  "n-resize",
  "e-resize",
  "s-resize",
  "w-resize",
  "ne-resize",
  "nw-resize",
  "se-resize",
  "sw-resize",
  "ew-resize",
  "ns-resize",
  "nesw-resize",
  "nwse-resize",
  "zoom-in",
  "zoom-out",
  "all-scroll",
  "none",
]);
/** The pointer for a computed cursor value: its last keyword ("url(hand.png), pointer" → "pointer"), else the default. */
export const cursorKind = (value: unknown): string => {
  const last =
    String(value ?? "")
      .split(",")
      .pop()
      ?.trim()
      .toLowerCase() || "";
  return CURSORS.has(last) ? last : "default";
};
/**
 * What the page shows under (x, y): the element's computed cursor; for "auto" (the browser decides), a text
 * pointer over a field or over text, the default elsewhere. Run in a world of its own: what the page could do to
 * it changes only which pointer is shown, and that is checked against CURSORS.
 */
const cursorProbe = (x: number, y: number) => `(() => {
  const x = ${x}, y = ${y};
  const el = document.elementFromPoint(x, y);
  if (!el) return "default";
  const c = getComputedStyle(el).cursor;
  if (c !== "auto") return c;
  const t = el.tagName;
  if (el.isContentEditable || t === "TEXTAREA" || (t === "INPUT" && !/^(button|submit|reset|checkbox|radio|range|color|file|image|hidden)$/i.test(el.type))) return "text";
  const r = document.caretRangeFromPoint && document.caretRangeFromPoint(x, y);
  if (r && r.startContainer.nodeType === 3) {
    const range = document.createRange();
    range.selectNodeContents(r.startContainer);
    for (const b of range.getClientRects()) if (x >= b.left && x <= b.right && y >= b.top && y <= b.bottom) return "text";
  }
  return "default";
})()`;
/** How often, at most, the pointer under the mouse is looked up while the owner moves it. */
const CURSOR_MS = 100;
/** How often the places where the page can be typed into are looked up, while a touch screen shows it. */
const FIELDS_MS = 400;
/**
 * Asked in the page, in a world of its own: where it can be typed into, as `[x, y, width, height]` on the screen,
 * where it has sliders (`s`: the same, and 1 for one that goes up and down), and whether a field has the keys (`on`; null when a frame of another site has them, which cannot be seen).
 * With `reveal`, the one that has them is scrolled into view (a phone's keyboard has just taken half the window).
 */
const fieldsProbe = (reveal: boolean) => `(() => {
  const TYPED = /^(text|search|url|tel|email|password|number|date|datetime-local|month|time|week|)$/;
  const typed = (n) => n.isContentEditable || ((n.localName === "textarea" || (n.localName === "input" && TYPED.test((n.getAttribute("type") || "").toLowerCase()))) && !n.disabled && !n.readOnly);
  const slides = (n) => (n.localName === "input" && n.type === "range" && !n.disabled) || (n.getAttribute("role") === "slider" && n.getAttribute("aria-disabled") !== "true");
  const f = [], s = [];
  let on = false, seen = 0;
  const look = (root, dx, dy) => {
    const has = root.activeElement;
    if (has && typed(has)) {
      on = true;
      if (${reveal}) { const r = has.getBoundingClientRect(); if (r.bottom > innerHeight || r.top < 0) has.scrollIntoView({ block: "center" }); }
    }
    for (const n of root.querySelectorAll("*")) {
      if (++seen > 20000) return;
      if (n.shadowRoot) look(n.shadowRoot, dx, dy);
      if (n.localName === "iframe") {
        let d = null;
        try { d = n.contentDocument; } catch { /* a frame of another site */ }
        const r = n.getBoundingClientRect();
        if (d) look(d, dx + r.left + n.clientLeft, dy + r.top + n.clientTop);
        else if (has === n) on = on || null;
        continue;
      }
      const slider = slides(n);
      if (!slider && (!typed(n) || (n.isContentEditable && n.parentElement && n.parentElement.isContentEditable))) continue;
      const r = n.getBoundingClientRect(), x = r.left + dx, y = r.top + dy;
      // A player hides its controls by making them see-through: a finger there is not on a slider.
      if (slider && n.checkVisibility && !n.checkVisibility({ opacityProperty: true, visibilityProperty: true })) continue;
      if (r.width < 4 || r.height < 4 || x > innerWidth || y > innerHeight || x + r.width < 0 || y + r.height < 0) continue;
      const place = [x, y, r.width, r.height].map(Math.round);
      if (slider) s.push([...place, n.getAttribute("aria-orientation") === "vertical" || r.height > r.width * 2 ? 1 : 0]);
      else f.push(place);
    }
  };
  look(document, 0, 0);
  return { f, s, on };
})()`;
/** What the page answered, as the windows get it: the page is not trusted with more than some numbers. */
export const fieldsOf = (value: any): { f: number[][]; s: number[][]; on: boolean | null } => {
  const places = (list: any, numbers: number): number[][] =>
    (Array.isArray(list) ? list : [])
      .filter((r: any) => Array.isArray(r) && r.length === numbers && r.every((n: any) => Number.isFinite(n) && Math.abs(n) < 100000))
      .slice(0, 60);
  return { f: places(value?.f, 4), s: places(value?.s, 5), on: value?.on === true ? true : value?.on === null ? null : false };
};

type Tab = { id: string; url: string; title: string; private?: boolean };
type Visit = { id: number; url: string; title: string; at: number };

/** The most pages the history keeps (newest first). */
export const HISTORY_MAX = 3000;
/** A longer address is not kept (a page can make its address megabytes long); a title is cut to TITLE_MAX. */
export const URL_MAX = 4096;
export const TITLE_MAX = 300;

/**
 * The history after a page was opened: newest first, at most HISTORY_MAX. Opening the page that is already
 * newest (a reload, a page that rewrote its address) only refreshes that entry. An address longer than URL_MAX
 * is left out.
 */
export const addVisit = (list: Visit[], url: string, title: string, at: number): Visit[] => {
  if (url.length > URL_MAX) return list;
  const name = String(title || "").slice(0, TITLE_MAX);
  if (list[0]?.url === url) return [{ ...list[0], title: name || list[0].title, at }, ...list.slice(1)];
  const id = Math.max(0, ...list.slice(0, 50).map((v) => v.id)) + 1;
  return [{ id, url, title: name, at }, ...list].slice(0, HISTORY_MAX);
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
/** The variables of the orchestrator's environment the browser may see: what it needs to run, find fonts and use
 *  a proxy. No key, token or setting of the orchestrator's. */
const ENV_NAMES = new Set([
  "PATH",
  "HOME",
  "USER",
  "LOGNAME",
  "SHELL",
  "LANG",
  "LANGUAGE",
  "TZ",
  "FONTCONFIG_PATH",
  "FONTCONFIG_FILE",
  "HTTP_PROXY",
  "HTTPS_PROXY",
  "NO_PROXY",
  "ALL_PROXY",
  "http_proxy",
  "https_proxy",
  "no_proxy",
  "all_proxy",
]);

/**
 * The browser's whole environment. Its configuration, cache and data folders are pointed into `dir` (the
 * browser's folder in the key folder), so nothing of the signed-in browsing lands in ~/.cache or ~/.local/share
 * (its certificate store), and Brave writes its crash folder there instead of into the owner's everyday browser
 * profile. Its temporary files go to `tmp`: a short folder of its own, as the browser makes a socket there and a
 * socket's path may not be longer than 107 bytes.
 */
export const browserEnv = (dir: string, tmp: string, base: NodeJS.ProcessEnv = process.env): Record<string, string> => {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(base)) if (v !== undefined && (ENV_NAMES.has(k) || k.startsWith("LC_"))) env[k] = v;
  env.XDG_CONFIG_HOME = join(dir, "config");
  env.XDG_CACHE_HOME = join(dir, "cache");
  env.XDG_DATA_HOME = join(dir, "data");
  env.TMPDIR = tmp;
  return env;
};

/**
 * A browser left from the last run of the orchestrator still holds the profile (it exits a moment after its pipe
 * closed, as on a restart), and a second one cannot open it. Wait for it, up to 5 s, then end it — only when the
 * process holding the lock really is a browser on this profile.
 *
 * Then the lock goes. A browser that was killed leaves it, and the next one believes it: a lock that names
 * another host (a container made again has a new name) reads as a profile in use on another computer, and one
 * that names a process number now used by something else as a browser to wait for. Nothing but this function
 * starts a browser on this profile, so once no browser of it runs here, the lock is stale.
 */
const freeProfile = async (dir: string) => {
  // Not when a browser of this profile is still there after all (it did not end): that lock is true.
  if (await endHolder(dir)) removeOwn(LOCK_FILES.map((f) => join(dir, f)));
};
/** @returns true once no browser of this profile runs here */
const endHolder = async (dir: string): Promise<boolean> => {
  let pid = 0;
  try {
    pid = Number(/-(\d+)$/.exec(readlinkSync(join(dir, "SingletonLock")))?.[1] || 0);
  } catch {
    return true; // no lock
  }
  const ours = () => {
    try {
      // The browser rewrites its own command line, joining the arguments with spaces instead of NULs.
      const args = readFileSync(`/proc/${pid}/cmdline`, "utf8");
      const flag = `--user-data-dir=${dir}`;
      return args.split("\0").includes(flag) || ` ${args.replace(/\0/g, " ")} `.includes(` ${flag} `);
    } catch {
      return false;
    }
  };
  if (!pid || pid === process.pid || !ours()) return true;
  for (let i = 0; i < 50 && ours(); i++) await new Promise((r) => setTimeout(r, 100));
  if (!ours()) return true;
  log.warn("browser", "a browser left from before still held the profile: ended");
  try {
    process.kill(pid, "SIGKILL");
  } catch {
    /* gone meanwhile */
  }
  for (let i = 0; i < 20 && ours(); i++) await new Promise((r) => setTimeout(r, 100));
  return !ours();
};

/** The browser's main version (150 for Brave 150.1.92.141 or Chrome 150.0.7871.5), from `--version`; 0 if unknown. */
const majorVersion = (bin: string, env: Record<string, string>, as: { uid?: number; gid?: number } = {}) => {
  try {
    // Brave's starter script exits 2 after printing it: the words count, not the code.
    const out = spawnSync(bin, ["--version"], { env, encoding: "utf8", timeout: 10000, ...as }).stdout || "";
    return Number(/(\d+)\.\d+\.\d+\.\d+/.exec(out)?.[1] || 0);
  } catch {
    return 0;
  }
};

/** The user agent a desktop Chrome of this version on this machine sends (Chrome gives only its main version). */
export const chromeUserAgent = (major: number, arch: string = process.arch) =>
  `Mozilla/5.0 (X11; Linux ${arch === "arm64" ? "aarch64" : "x86_64"}) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${major}.0.0.0 Safari/537.36`;

/**
 * The brands a Chromium of this version names in its client hints, in its order: Chromium, the browser's own name
 * (none for plain Chromium) and a made-up one whose spelling, version and place change with the version, as
 * Chromium computes them (embedder_support GetGreasedUserAgentBrandVersion), so that sites cannot rely on a list.
 */
export const greaseBrands = (major: number, name: string | null) => {
  const chars = [" ", "(", ":", "-", ".", "/", ")", ";", "=", "?", "_"];
  const grease = {
    brand: `Not${chars[major % chars.length]}A${chars[(major + 1) % chars.length]}Brand`,
    version: ["8", "99", "24"][major % 3],
  };
  const chromium = { brand: "Chromium", version: String(major) };
  if (!name) return major % 2 ? [chromium, grease] : [grease, chromium];
  const orders = [
    [0, 1, 2],
    [0, 2, 1],
    [1, 0, 2],
    [1, 2, 0],
    [2, 0, 1],
    [2, 1, 0],
  ];
  const order = orders[major % orders.length];
  const out: { brand: string; version: string }[] = [];
  out[order[0]] = grease;
  out[order[1]] = chromium;
  out[order[2]] = { brand: name, version: String(major) };
  return out;
};

/**
 * The client hints a browser of this kind sends (`Sec-CH-UA` and the rest), for the user agent override: brands
 * as the real Brave, Chrome or Chromium name them, the version from the browser itself, the platform and its
 * architecture from this machine.
 */
export const clientHints = (bin: string, product: string, arch: string = process.arch, osRelease: string = release()) => {
  const full = /\/(\d+\.\d+\.\d+\.\d+)/.exec(product)?.[1] || "0.0.0.0";
  const major = Number(full.split(".")[0]);
  const name = /brave/i.test(bin) ? "Brave" : /chrome/i.test(bin) ? "Google Chrome" : null;
  const brands = greaseBrands(major, name);
  const made = brands.find((b) => b.brand.startsWith("Not"));
  return {
    brands,
    fullVersionList: brands.map((b) => ({ brand: b.brand, version: b === made ? `${b.version}.0.0.0` : full })),
    fullVersion: full,
    platform: "Linux",
    platformVersion: /^\d+\.\d+\.\d+/.exec(osRelease)?.[0] ?? "",
    architecture: arch === "arm64" ? "arm" : "x86",
    model: "",
    mobile: false,
    bitness: "64",
    wow64: false,
  };
};

/** What Storage.setCookies takes back of a cookie Storage.getCookies gave. */
export const cookieParam = (c: any) => ({
  name: c.name,
  value: c.value,
  domain: c.domain,
  path: c.path,
  secure: c.secure,
  httpOnly: c.httpOnly,
  ...(c.sameSite ? { sameSite: c.sameSite } : {}),
  ...(c.priority ? { priority: c.priority } : {}),
  ...(c.sourceScheme ? { sourceScheme: c.sourceScheme } : {}),
  ...(c.partitionKey ? { partitionKey: c.partitionKey } : {}),
});

/** The files of the profile that hold addresses the owner visited, removed when the history is cleared. */
const VISITED_FILES = [
  "History",
  "History-journal",
  "Visited Links",
  "Favicons",
  "Favicons-journal",
  "Top Sites",
  "Top Sites-journal",
  "Shortcuts",
  "Shortcuts-journal",
  "Network Action Predictor",
  "Network Action Predictor-journal",
  "Sessions",
  "Cache",
  "Code Cache",
];
/** The browser's own record of the open tabs. The OS restores the tabs itself (tabs.json), so this goes at each start. */
const SESSION_FILES = ["Sessions", "Current Session", "Current Tabs", "Last Session", "Last Tabs"];

/**
 * Frames a second sent to a window, at most: each one is encoded, sent and decoded by the CPUs of both ends. While
 * the owner is using the page (input in the last ACTIVE_MS) it may move as fast as ACTIVE_FPS; a page that moves
 * by itself (an advert, an animation) gets IDLE_FPS. A window whose connection is slow gets fewer still (`write`).
 */
export const ACTIVE_FPS = 30;
/**
 * Pacing by what a window has SHOWN. A window that asks for it (`paced` in the stream's address) is given a token
 * and reports each frame it has drawn (`POST /browser/seen`); it is sent only so many frames it has not drawn yet.
 * The connection alone does not tell: behind a proxy on this machine (tailscale serve) it always takes everything
 * at once, and what a phone's link cannot carry piled up on the way. Seen with a link of 1.3 MB/s: the picture
 * was 1.2 s late while a finger scrolled (30 frames a second are 2 MB/s) and later still after it.
 *
 * How many frames may be out (`ahead`) is worked out from the reports. What a frame takes to be drawn is
 * `base + perFrame * (frames that were out when it was sent)`: distance shows as `base`, a queue as `perFrame`. A
 * straight line through the last seconds gives both, and from them the number that leaves a queue of QUEUE_MS. It starts with enough for a phone that answers after half a second: a swipe lasts a few seconds, and
 * finding the number by trying took longer than that (seen: 10 frames a second instead of 29).
 */
export const AHEAD_MIN = 2;
export const AHEAD_START = 8;
export const AHEAD_MAX = 40;
/** With no report for this long, one frame is sent anyway (a report was lost, or the page was hidden)… */
export const SEEN_WAIT_MS = 1000;
/** …then twice as long each time, up to this. (A link that takes 3 s or more for ONE frame still gets a pile of them:
 *  each report puts the wait back. The window is of no use over such a link anyway.) */
export const SEEN_WAIT_MAX_MS = 8000;
/** Reports this old no longer count: the link changes. */
const LEARN_MS = 8000;
/** While frames are held back their number is always the same, which tells nothing: halved for a moment, this often. */
const DIP_EVERY_MS = 4000;
const DIP_MS = 600;
export type Pace = {
  sent: Array<{ n: number; at: number; out: number }>; // out, not reported as drawn; `out`: how many were, before it
  owed: boolean; // a frame was held back: the newest one goes when a report comes, or when the wait is over
  ahead: number;
  heardAt: number; // the last report, or the last frame sent without one
  wait: number;
  learned: Array<{ at: number; out: number; took: number }>;
  dipAt: number;
  dipTill: number;
};
export const newPace = (now: number): Pace => ({
  sent: [],
  owed: false,
  ahead: AHEAD_START,
  heardAt: now,
  wait: SEEN_WAIT_MS,
  learned: [],
  dipAt: now + DIP_EVERY_MS,
  dipTill: 0,
});
/** What a frame takes to be drawn: `base`, and `perFrame` for each that is out before it. Null: the reports do not tell. */
const fitLink = (learned: Pace["learned"]): { base: number; perFrame: number } | null => {
  const n = learned.length;
  if (n < 6) return null;
  const out = learned.reduce((sum, q) => sum + q.out, 0) / n;
  const took = learned.reduce((sum, q) => sum + q.took, 0) / n;
  let spread = 0,
    together = 0;
  for (const q of learned) {
    spread += (q.out - out) ** 2;
    together += (q.out - out) * (q.took - took);
  }
  if (spread / n < 0.5) return null; // always about as many out: a line through one point
  const perFrame = Math.max(0, together / spread);
  return { base: Math.max(0, took - perFrame * out), perFrame };
};
/** A queue this long may stand: frames to go on with when the link answers late for a moment. */
const QUEUE_MS = 200;
const linkHolds = (link: { base: number; perFrame: number }): number => (link.base + QUEUE_MS) / Math.max(1, link.perFrame) + 1;
/** The last reports, all much later than the ones before them say: the link is another one now (a phone's Wi-Fi). */
const linkChanged = (learned: Pace["learned"]): boolean => {
  const LAST = 5;
  const link = fitLink(learned.slice(0, -LAST));
  return !!link && learned.slice(-LAST).every((q) => q.took > 1.5 * (link.base + link.perFrame * q.out) + 80);
};
/** May this window be sent another frame now? If not, it is owed the newest one (paceRetryIn says when at the latest). */
export const paceAllows = (p: Pace, now: number): boolean => {
  if (p.sent.length < (now < p.dipTill ? Math.max(AHEAD_MIN, Math.ceil(p.ahead / 2)) : p.ahead)) return true;
  if (now - p.heardAt >= p.wait) {
    // No report for the whole wait: one frame anyway, and a longer wait next time.
    p.heardAt = now;
    p.wait = Math.min(p.wait * 2, SEEN_WAIT_MAX_MS);
    return true;
  }
  p.owed = true;
  return false;
};
/** Frame `n` goes out to this window. */
export const paceSent = (p: Pace, n: number, now: number) => {
  if (!p.sent.length) p.heardAt = now; // the wait runs from the first frame that is out
  p.sent.push({ n, at: now, out: p.sent.length });
  p.owed = false;
  if (p.sent.length > 64) p.sent.shift();
};
/** How long until a held-back frame is sent with no report. */
export const paceRetryIn = (p: Pace, now: number): number => Math.max(0, p.heardAt + p.wait - now);
/** The window has drawn frame `n` (and so every earlier one). True when it is owed a newer frame. */
export const paceSeen = (p: Pace, n: number, now: number): boolean => {
  const it = p.sent.findLast((f) => f.n <= n);
  if (!it) return false; // nothing that is out: an old or a made-up report
  const took = now - it.at;
  p.learned = p.learned.filter((q) => now - q.at < LEARN_MS);
  p.learned.push({ at: now, out: it.out, took });
  if (p.learned.length > 240) p.learned.shift();
  p.sent = p.sent.filter((f) => f.n > n);
  p.heardAt = now;
  p.wait = SEEN_WAIT_MS;
  if (linkChanged(p.learned)) {
    // What was learned is about the link before: mixed with the new reports it would look like a queue.
    p.learned = p.learned.slice(-1);
    p.ahead = Math.max(p.ahead, AHEAD_START);
  }
  const link = fitLink(p.learned);
  if (link) p.ahead = Math.round(Math.min(AHEAD_MAX, Math.max(AHEAD_MIN, Math.min(linkHolds(link), p.ahead * 1.5 + 1))));
  if (p.owed && now > p.dipAt) {
    p.dipTill = now + Math.min(DIP_MS, took);
    p.dipAt = now + DIP_EVERY_MS;
  }
  const owed = p.owed;
  p.owed = false;
  return owed;
};
export const IDLE_FPS = 15;
const ACTIVE_MS = 2000;
/** Node fires a longer timer at once. */
export const MAX_TIMER_MS = 2 ** 31 - 1;
/** How often the session cookies are saved while the browser runs: an orchestrator restart does not close it first. */
const COOKIE_SAVE_MS = 60_000;
const BLANK = /^(about:blank|chrome:\/\/newtab\/?|brave:\/\/newtab\/?|chrome:\/\/new-tab-page\/?)$/i;
/** Which targets are attached: the browser's tabs, and under each tab its frames from other sites and its workers. */
const PAGE_FILTER = [{ type: "page" }];
const CHILD_FILTER = [{ type: "iframe" }, { type: "worker" }];
/** The buttons that do not touch the browser: allowed with no window open (the history panel after a failed start). */
const WITHOUT_WINDOW = new Set(["history", "history-remove", "history-clear", "scheme"]);

type View = { width: number; height: number; scale: number };
/** Who drives the assistant's browser now: the owner (no run, or a run that handed over), or the agent. */
export type Control = { by: "owner" | "agent"; run?: { id: string; task: string; reason?: string } | null };

/** The assistant's profile: no card, address or password is saved or filled (docs/browser.md). Merged into its
 *  Preferences before each start, so a change made in its settings page does not last. */
export const MASTER_PREFS = {
  autofill: { credit_card_enabled: false, profile_enabled: false, enabled: false },
  credentials_enable_service: false,
  credentials_enable_autosignin: false,
  profile: { password_manager_enabled: false },
  payments: { can_make_payment_enabled: false },
  // A PDF is downloaded, into the task's folder, and not opened in the viewer, from which no tool can save it.
  plugins: { always_open_pdf_externally: true },
};
/** `prefs` with `over` written into it, key by key (objects merged, anything else replaced). */
export const mergePrefs = (prefs: any, over: any): any => {
  const out = prefs && typeof prefs === "object" && !Array.isArray(prefs) ? { ...prefs } : {};
  for (const [k, v] of Object.entries(over)) out[k] = v && typeof v === "object" && !Array.isArray(v) ? mergePrefs(out[k], v) : v;
  return out;
};
type Res = { write: (s: string) => boolean; once: (ev: string, fn: () => void) => any };
type Dialog = { type: string; message: string; value: string };

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** The browser window's server side: one browser, its tabs, and the windows watching it. */
export const createBrowser = ({
  tx,
  profile = "owner",
  allowPrivate = settings.str("PAI_AGENT_BROWSER_LOCAL") === "1",
}: {
  tx: (key: string, vars?: Record<string, any>) => string;
  /** "owner": the owner's browser; "master": the assistant's (see the top of this file). */
  profile?: "owner" | "master";
  /** The assistant's browser may open this machine and private networks (tests only; browser/egress-proxy.ts). */
  allowPrivate?: boolean;
}) => {
  const MASTER = profile === "master";
  // The assistant's browser reaches only the public web, through this proxy (browser/egress-proxy.ts).
  let proxy: Awaited<ReturnType<typeof startEgressProxy>> | null = null;
  const dropProxy = () => {
    proxy?.close();
    proxy = null;
  };
  let proc: ChildProcess | null = null;
  let starting: Promise<void> | null = null;
  let pipeIn: Writable | null = null;
  let up = false; // started: its tabs are known and one is on screen
  let closing = false;
  let seq = 0;
  const pending = new Map<number, { ok: (v: any) => void; fail: (e: Error) => void; timer: NodeJS.Timeout }>();
  const tabs = new Map<string, Tab & { opener?: string }>();
  const sessions = new Map<string, string>(); // tab id → its attached session
  const prepared = new Map<string, Promise<void>>(); // tab id → its session made ready (user agent, scheme)
  const frames = new Set<string>(); // the sessions of frames from other sites, inside the tabs
  const dialogs = new Map<string, Dialog>(); // tab id → the dialog it shows now
  const closingTabs = new Map<string, () => void>(); // tab id → told when it is gone
  let active: string | null = null;
  let casting = false;
  /** `pace`: only for a window that reports what it has shown (it asked for it in the stream's address). */
  type Viewer = { busy: boolean; pace?: Pace; token?: string; retry?: NodeJS.Timeout; touch?: boolean };
  const viewers = new Map<Res, Viewer>();
  /** The token a paced stream was given → the stream. One stream, one token: a new connection is a new one. */
  const paced = new Map<string, Res>();
  let lastFrame = "";
  let frameNo = 0;
  // The size can be lost when a page moves to a new renderer process (seen: a frame at the browser's own size
  // after the first load of a site, then nothing, the page being still). A frame at another size than the window's
  // has the size applied again and the stream started again, at most once a second.
  let healedAt = 0;
  const heal = (w: number, h: number) => {
    if (Math.abs(w - view.width) <= 1 && Math.abs(h - view.height) <= 1) return;
    if (Date.now() - healedAt < 1000) return;
    healedAt = Date.now();
    applyView()
      .then(() => {
        stopCast();
        return startCast();
      })
      .catch(() => {});
  };
  let view: View = { width: 1280, height: 800, scale: 1 };
  // The density the browser draws at, set when it starts from the window that started it (1 for a regular screen,
  // 2 for a phone or a high-density one). A window of another density that opens later gets frames at that
  // density, which its device enlarges or shrinks. Drawing at 2x for a 1x screen costs four times the pixels.
  let renderScale = 1;
  // The OS's dark or light mode, given to every page as prefers-color-scheme: a site that has a dark look uses it.
  let dark = true;
  const scheme = () => ({ features: [{ name: "prefers-color-scheme", value: dark ? "dark" : "light" }] });
  const schemeOf = (s: string) => send("Emulation.setEmulatedMedia", scheme(), s);
  let idle: NodeJS.Timeout | null = null;
  let stderrTail = "";
  // The assistant's browser: who drives it, and how many runs keep it open with no window watching.
  let control: Control = { by: "owner", run: null };
  let holds = 0;
  // The assistant's browser during a task: where its downloads go (null: refused), and who hears its download events.
  let downloadDir: string | null = null;
  const listeners = new Set<(method: string, params: any) => void>();
  const allowDownloads = () =>
    send(
      "Browser.setDownloadBehavior",
      downloadDir ? { behavior: "allowAndName", downloadPath: downloadDir, eventsEnabled: true } : { behavior: "deny" },
    );
  const idleStop = () => {
    if (idle) clearTimeout(idle);
    idle = setTimeout(stop, Math.min(settings.num("PAI_BROWSER_IDLE_MS"), MAX_TIMER_MS));
    idle.unref();
  };

  // ── files beside the profile, in the key folder ──
  const home = () => (MASTER ? paths.keyDir("browser-master") : paths.keyDir("browser"));
  // What the browser itself writes: its profile, and its configuration, cache and data folders. In the key folder
  // — or, where the browser runs as a user of its own (browserUser), in that user's folder outside it.
  const ownHome = () => (browserUser() ? paths.browserOwn(MASTER ? "master" : "owner") : home());
  const profileDir = () =>
    browserUser() ? join(ownHome(), "profile") : MASTER ? paths.keyDir("browser-master", "profile") : paths.keyDir("browser", "owner");
  // The pages opened (not in a private tab).
  const historyFile = () => join(home(), "history.json");
  // Left while the browser runs when the owner cleared the history: its own files go once it has stopped, also
  // if the orchestrator stops first (checked at the next start).
  const wipeMark = () => join(home(), "wipe-history");
  // The open tabs (not private ones) and which one is on screen, restored at the next start.
  const tabsFile = () => join(home(), "tabs.json");
  // The session cookies, saved while the browser runs and given back when it starts again.
  const cookiesFile = () => join(home(), "session-cookies.json");
  // Where the short temporary folder of the browser running now is, so that the next start removes it if the
  // orchestrator stopped without doing so.
  const tmpMark = () => join(home(), "tmpdir");

  let history: Visit[] | null = null;
  const visits = (): Visit[] => (history ??= (readJsonOr(historyFile(), []) as Visit[]).filter((v) => v && typeof v.url === "string"));
  let saveTimer: NodeJS.Timeout | null = null;
  const saveHistoryNow = () => {
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = null;
    try {
      writeJsonAtomic(historyFile(), visits(), { mode: 0o600 });
    } catch (e) {
      log.warn("browser", "could not save the history", e);
    }
  };
  // A page that loads is written a second later (pages load in bursts); a removal or a clear at once.
  const saveHistory = () => {
    if (saveTimer) return;
    saveTimer = setTimeout(saveHistoryNow, 1000);
    saveTimer.unref?.();
  };
  /** The browser's own copies of the visited addresses, removed while it is not running. */
  const wipeBrowserHistory = () => {
    // The mark stays when something was left: the next start tries again.
    if (removeOwn([...VISITED_FILES.map((f) => join(profileDir(), "Default", f)), join(ownHome(), "cache")]))
      rmSync(wipeMark(), { force: true });
    else log.warn("browser", "the browser's own history files could not all be removed: tried again at the next start");
  };
  const dropTmp = () => {
    try {
      const t = readFileSync(tmpMark(), "utf8").trim();
      if (t.startsWith(join(tmpdir(), "pai-browser-"))) removeOwn([t]); // the browser's own user's, where there is one
    } catch {
      /* none */
    }
    rmSync(tmpMark(), { force: true });
  };
  /** Brave's crash handler cannot be turned off; what it wrote of a crash goes (it is never sent: uploads are off). */
  const dropCrashReports = () => {
    const walk = (dir: string, depth: number) => {
      let names: string[] = [];
      try {
        if (!lstatSync(dir).isDirectory()) return; // a link is not walked into
        names = readdirSync(dir);
      } catch {
        return;
      }
      for (const n of names) {
        if (n === "Crash Reports") removeOwn([join(dir, n)]);
        else if (depth > 0) walk(join(dir, n), depth - 1);
      }
    };
    walk(join(ownHome(), "config"), 2);
    walk(profileDir(), 0);
  };

  // Private tabs share one browser context, like an incognito window: its cookies, storage and history live in
  // memory only and are thrown away when its last tab closes. Two private tabs asked for at once share it.
  let privateContext: string | null = null;
  let privateCreating: Promise<string> | null = null;
  const privateCtx = (): Promise<string> => {
    if (privateContext) return Promise.resolve(privateContext);
    privateCreating ??= send("Target.createBrowserContext", { disposeOnDetach: false })
      .then((r) => {
        privateContext = r.browserContextId as string;
        sendQuiet("Browser.setDownloadBehavior", { behavior: "deny", browserContextId: privateContext });
        return privateContext;
      })
      .finally(() => {
        privateCreating = null;
      });
    return privateCreating;
  };
  // Headless, the browser names itself "HeadlessChrome", which some sites refuse. It is started with the user agent
  // of a plain Chrome (--user-agent: every request, workers and restored tabs included), but that flag turns its
  // client hints off (`Sec-CH-UA`, navigator.userAgentData), which no real browser does, and Google's sign-in
  // refuses such a browser. So every tab, and every frame and worker in it, is given both before it runs
  // (Target.setAutoAttach waits for that).
  let userAgent = "";
  let userAgentMetadata: Record<string, any> | null = null;
  const uaParams = () => ({ userAgent, ...(userAgentMetadata ? { userAgentMetadata } : {}) });

  const sse = (event: string, data: any) => {
    const line = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const r of viewers.keys()) r.write(line);
  };
  /** `opened`: by a page, not by the owner. Such a tab can be blank by its address and hold what that page wrote. */
  const tabList = () =>
    [...tabs.values()].map(({ opener, ...t }) => ({ ...t, active: t.id === active, ...(opener ? { opened: true } : {}) }));
  /** The open tabs that come back at the next start: not private ones, not blank ones. */
  const saveTabs = () => {
    const keep = [...tabs.values()].filter((t) => !t.private && /^https?:/i.test(t.url) && t.url.length <= URL_MAX);
    try {
      writeJsonAtomic(
        tabsFile(),
        {
          tabs: keep.map((t) => t.url),
          active: Math.max(
            0,
            keep.findIndex((t) => t.id === active),
          ),
        },
        { mode: 0o600 },
      );
    } catch (e) {
      log.warn("browser", "could not save the open tabs", e);
    }
  };
  let tabsTimer: NodeJS.Timeout | null = null;
  const emitTabs = () => {
    if (tabsTimer) return;
    tabsTimer = setTimeout(() => {
      tabsTimer = null;
      sse("tabs", { tabs: tabList() });
      if (up && !closing) saveTabs();
    }, 50);
  };
  const tabOfSession = (session: string) => [...sessions].find(([, s]) => s === session)?.[0];

  /** One browser command; `session` addresses a tab. */
  const send = (method: string, params: Record<string, any> = {}, session?: string): Promise<any> =>
    new Promise((ok, fail) => {
      if (!pipeIn) return fail(new Error(tx("browser.closed")));
      const id = ++seq;
      const timer = setTimeout(() => {
        pending.delete(id);
        fail(new Error(tx("browser.noAnswer")));
      }, 15000);
      pending.set(id, { ok, fail, timer });
      pipeIn.write(JSON.stringify({ id, method, params, ...(session ? { sessionId: session } : {}) }) + "\0");
    });
  const sendQuiet = (method: string, params: Record<string, any> = {}, session?: string) => {
    send(method, params, session).catch(() => {});
  };

  const activeSession = () => (active ? sessions.get(active) : undefined);
  /** The tab on screen shows a dialog: it answers nothing else (its size, its frames) until the dialog is answered. */
  const held = () => !!active && dialogs.has(active);
  /** The tab on screen; while one replaces another (the last tab closed), wait a little for it. */
  const activeSoon = async () => {
    for (let i = 0; i < 30 && !activeSession() && up; i++) await sleep(100);
    return activeSession();
  };

  const startCast = async () => {
    const s = activeSession();
    if (!s || !viewers.size || held()) return;
    casting = true;
    // The page is drawn at renderScale; the frames are scaled to the density of the window that asked last.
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
  const sizeOf = (s: string) =>
    send(
      "Emulation.setDeviceMetricsOverride",
      { width: view.width, height: view.height, deviceScaleFactor: renderScale, mobile: false },
      s,
    );
  // One size change at a time, each with the size asked for last. Only the tab on screen is sized (sizing tabs in
  // the background made the browser crash at start on some restored sessions), and not while it shows a dialog.
  let viewChain: Promise<void> = Promise.resolve();
  const applyView = () => {
    const run = async () => {
      const s = activeSession();
      if (s && !held()) await sizeOf(s);
    };
    const next = viewChain.then(run, run);
    viewChain = next.catch(() => {});
    return next;
  };

  /** A session to a page: its events, user agent, color scheme and what is attached under it; then the page may go on loading. */
  // Sent together, not one after another's answer: a paused new tab answers only once it runs again. The browser
  // carries out a session's commands in order, so all is set before the page goes on loading. A popup is also
  // given the window's size now, as it comes on screen at once.
  const prepare = (id: string, s: string, waiting: boolean, size: boolean) => {
    const steps = [
      send("Page.enable", {}, s),
      ...(userAgent ? [send("Emulation.setUserAgentOverride", uaParams(), s)] : []),
      ...(size ? [sizeOf(s)] : []),
      schemeOf(s),
      send("Target.setAutoAttach", { autoAttach: true, waitForDebuggerOnStart: true, flatten: true, filter: CHILD_FILTER }, s),
    ];
    if (waiting) sendQuiet("Runtime.runIfWaitingForDebugger", {}, s);
    const ready = Promise.all(steps).then(
      () => {},
      () => {},
    );
    prepared.set(id, ready);
    return ready;
  };
  /** A tab's session, made ready: the browser attaches a new tab by itself (setAutoAttach); else it is attached here. */
  const attached = async (id: string) => {
    for (let i = 0; i < 20 && !sessions.has(id); i++) await sleep(50);
    if (!sessions.has(id)) {
      const s = (await send("Target.attachToTarget", { targetId: id, flatten: true })).sessionId as string;
      if (!sessions.has(id)) {
        sessions.set(id, s);
        prepare(id, s, false, false);
      }
    }
    await prepared.get(id);
    return sessions.get(id);
  };

  /** Show a tab: give it the window's size, and stream it to the viewers. */
  const activate = async (id: string) => {
    if (!tabs.has(id)) return;
    if (active && active !== id) stopCast();
    active = id;
    await attached(id);
    if (active !== id) return;
    sendQuiet("Target.activateTarget", { targetId: id });
    // Its dialog and the tabs first: a tab held by a dialog answers nothing else until the dialog is answered.
    // Its size and frames follow then (Page.javascriptDialogClosed).
    sse("dialog", dialogs.get(id) ?? null);
    emitTabs();
    if (dialogs.has(id)) return;
    await applyView();
    if (viewers.size && active === id) await startCast();
  };
  /** Open a tab at `url`: blank first, so that its first request already carries the user agent, then the address. */
  /** `wait`: answer once the page has started to come; else as soon as it was asked for (the tabs restored at a start load side by side). */
  const openTab = async (url: string, priv: boolean, show: boolean, wait = true) => {
    const ctx = priv ? await privateCtx() : null;
    const { targetId } = await send("Target.createTarget", {
      url: "about:blank",
      ...(ctx ? { browserContextId: ctx } : {}),
      ...(show ? {} : { background: true }),
    });
    const known = tabs.get(targetId);
    tabs.set(targetId, { id: targetId, url: known?.url ?? "about:blank", title: known?.title ?? "", ...(priv ? { private: true } : {}) });
    if (show) await activate(targetId);
    const s = show ? sessions.get(targetId) : await attached(targetId);
    if (url !== "about:blank" && s) {
      const going = send("Page.navigate", { url }, s);
      if (wait) await going;
      else going.catch((e) => log.warn("browser", "a restored tab did not open its page", e));
    }
    return targetId;
  };

  /**
   * Close a tab, and answer once it is gone. A close asked for while another tab of the same window is still
   * closing is answered but not done (seen with two private tabs closed one after the other): it is asked again.
   */
  const closeTab = async (id: string) => {
    for (let i = 0; i < 3 && tabs.has(id); i++) {
      const gone = new Promise<void>((ok) => closingTabs.set(id, ok));
      await send("Target.closeTarget", { targetId: id });
      await Promise.race([gone, sleep(1500)]);
    }
    closingTabs.delete(id);
  };

  /**
   * A frame of the tab on screen goes to every viewer that has taken in the last one. A viewer still sending the
   * last one, or one that has not yet drawn the frames it was sent (`Pace`), is skipped, and gets the newest
   * frame once it has caught up: it gets fewer frames, never a backlog, and it does not slow the others down.
   */
  const write = (r: Res, line: string) => {
    const st = viewers.get(r);
    if (!st || st.busy) return;
    if (st.pace && line === lastFrame) {
      const now = Date.now();
      if (!paceAllows(st.pace, now)) {
        // Held back. A page that stands still sends no further frame to try again with, and the report that would
        // release this one may be lost: it goes out by itself when the wait is over.
        st.retry ??= setTimeout(
          () => {
            st.retry = undefined;
            if (viewers.get(r) === st && st.pace?.owed && lastFrame) write(r, lastFrame);
          },
          paceRetryIn(st.pace, now) + 5,
        );
        return;
      }
      paceSent(st.pace, frameNo, now);
    }
    if (r.write(line)) return;
    st.busy = true;
    r.once("drain", () => {
      st.busy = false;
      if (lastFrame && lastFrame !== line) write(r, lastFrame);
    });
  };
  let inputAt = 0;
  const fps = () => (Date.now() - inputAt < ACTIVE_MS ? ACTIVE_FPS : IDLE_FPS);
  // At most fps() frames a second go out: a frame that comes sooner waits, and a newer one replaces it, so the
  // last frame of a change is always sent (a still page shows how it ended). The browser itself does not wait for
  // the acknowledgement before it draws the next one, so the cap is kept here.
  let sentAt = 0;
  let waiting: NodeJS.Timeout | null = null;
  const flushFrame = () => {
    waiting = null;
    sentAt = Date.now();
    for (const r of viewers.keys()) write(r, lastFrame);
  };
  const onFrame = (p: any, session: string) => {
    sendQuiet("Page.screencastFrameAck", { sessionId: p.sessionId }, session);
    if (session !== activeSession()) return;
    heal(Number(p.metadata?.deviceWidth), Number(p.metadata?.deviceHeight));
    frameNo++;
    lastFrame = `event: frame\ndata: ${JSON.stringify({ w: p.metadata?.deviceWidth, h: p.metadata?.deviceHeight, n: frameNo, d: p.data })}\n\n`;
    if (waiting) return;
    const wait = sentAt + 1000 / fps() - Date.now();
    if (wait <= 0) flushFrame();
    else waiting = setTimeout(flushFrame, wait);
  };

  /** A frame from another site or a worker, attached paused under a tab: given the user agent (and the scheme), then let run. */
  const onChild = (p: any) => {
    const s = p.sessionId as string;
    const type = p.targetInfo?.type;
    if (type === "iframe") {
      frames.add(s);
      if (userAgent) sendQuiet("Emulation.setUserAgentOverride", uaParams(), s);
      sendQuiet("Emulation.setEmulatedMedia", scheme(), s);
      sendQuiet("Target.setAutoAttach", { autoAttach: true, waitForDebuggerOnStart: true, flatten: true, filter: CHILD_FILTER }, s);
    } else if (type === "worker" && userAgent) sendQuiet("Network.setUserAgentOverride", uaParams(), s);
    // Anything else is let go once it runs again: detached before that, it would stay paused for good.
    const keep = type === "iframe" || type === "worker";
    const run = p.waitingForDebugger ? send("Runtime.runIfWaitingForDebugger", {}, s) : Promise.resolve();
    run
      .catch(() => {})
      .then(() => {
        if (!keep) sendQuiet("Target.detachFromTarget", { sessionId: s });
      });
  };

  const onEvent = (method: string, p: any, session?: string) => {
    if (method === "Target.attachedToTarget") {
      const info = p.targetInfo;
      if (session || info?.type !== "page") return onChild(p);
      if (sessions.has(info.targetId)) {
        if (p.waitingForDebugger) sendQuiet("Runtime.runIfWaitingForDebugger", {}, p.sessionId);
        return;
      }
      sessions.set(info.targetId, p.sessionId);
      prepare(info.targetId, p.sessionId, !!p.waitingForDebugger, up && !!info.openerId);
    } else if (method === "Target.targetCreated" || method === "Target.targetInfoChanged") {
      const info = p.targetInfo;
      if (info?.type !== "page") return;
      const had = tabs.get(info.targetId);
      const priv = !!privateContext && info.browserContextId === privateContext;
      tabs.set(info.targetId, {
        id: info.targetId,
        url: info.url,
        title: info.title,
        ...(priv || had?.private ? { private: true } : {}),
        ...(had?.opener || info.openerId ? { opener: had?.opener || info.openerId } : {}),
      });
      // A page opened by a page (a link to a new tab, a sign-in popup) comes on screen, as in a browser.
      if (!had && up && info.openerId) activate(info.targetId).catch((e) => log.warn("browser", "could not show the new tab", e));
      emitTabs();
    } else if (method === "Target.targetDestroyed" || method === "Target.detachedFromTarget") {
      if (method === "Target.detachedFromTarget") {
        frames.delete(p.sessionId);
        const id = p.sessionId && tabOfSession(p.sessionId);
        if (id) {
          sessions.delete(id);
          prepared.delete(id);
        }
        return;
      }
      const id = p.targetId;
      closingTabs.get(id)?.();
      const gone = tabs.get(id);
      if (!gone) return;
      tabs.delete(id);
      sessions.delete(id);
      prepared.delete(id);
      dialogs.delete(id);
      // The last private tab closed: its context, and everything the sites put in it, is thrown away.
      if (privateContext && ![...tabs.values()].some((t) => t.private)) {
        const ctx = privateContext;
        privateContext = null;
        sendQuiet("Target.disposeBrowserContext", { browserContextId: ctx });
      }
      if (id === active && !closing) {
        active = null;
        // Back to the tab that opened it (a sign-in popup that closed itself), else the newest.
        const next = gone.opener && tabs.has(gone.opener) ? gone.opener : [...tabs.keys()].at(-1);
        (next ? activate(next) : openTab("about:blank", false, true)).catch((e) => log.warn("browser", "could not show another tab", e));
      }
      emitTabs();
    } else if (method === "Page.screencastFrame" && session) onFrame(p, session);
    else if ((method === "Page.loadEventFired" || method === "Page.domContentEventFired") && session) {
      // A page's title is not always announced when it loads: ask for it. A page that loaded in a tab that is not
      // private goes into the history.
      const id = tabOfSession(session);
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
    } else if (method === "Page.javascriptDialogOpening" && session) {
      // Kept until it is answered: a window that opens later, or that comes to this tab, is shown it too.
      const id = tabOfSession(session);
      if (!id) return;
      dialogs.set(id, { type: word(p.type, 20), message: word(p.message, 2000), value: word(p.defaultPrompt, 500) });
      if (id === active) sse("dialog", dialogs.get(id));
    } else if (method === "Page.javascriptDialogClosed" && session) {
      const id = tabOfSession(session);
      if (!id) return;
      dialogs.delete(id);
      if (id !== active) return;
      sse("dialog", null);
      // Its size and frames, held back while the dialog was open.
      applyView()
        .then(() => {
          if (!viewers.size || active !== id) return;
          stopCast();
          return startCast();
        })
        .catch(() => {});
    }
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
    } else if (msg.method) {
      if (msg.method.startsWith("Browser.download"))
        for (const fn of listeners) {
          try {
            fn(msg.method, msg.params || {});
          } catch (e) {
            log.warn("browser", "a download listener failed", e);
          }
        }
      onEvent(msg.method, msg.params || {}, msg.sessionId);
    }
  };

  /** End the browser and every process it started: Brave's command is a script that runs the browser as a child. */
  const killAll = (p: ChildProcess | null, signal: NodeJS.Signals = "SIGKILL") => {
    if (!p?.pid) return;
    try {
      process.kill(-p.pid, signal); // its own process group (spawned detached)
    } catch {
      try {
        p.kill(signal);
      } catch {
        /* already gone */
      }
    }
  };

  let cookieTimer: NodeJS.Timeout | null = null;
  let cookiesSaved = "";
  // The cookies that last only while a browser runs: headless, the browser does not keep them itself, whatever its
  // settings, so a site that keeps its sign-in in one would sign the owner out each time the browser closes. Those of
  // the normal tabs (not of private tabs: they are in another context) are saved now and then, and at the close.
  const saveCookies = async () => {
    const { cookies } = await send("Storage.getCookies");
    const session = (cookies || []).filter((c: any) => c.session);
    const text = JSON.stringify(session);
    if (text === cookiesSaved) return;
    cookiesSaved = text;
    if (session.length) writeJsonAtomic(cookiesFile(), session, { mode: 0o600 });
    else rmSync(cookiesFile(), { force: true });
  };

  const reset = () => {
    for (const p of pending.values()) {
      clearTimeout(p.timer);
      p.fail(new Error(tx("browser.closed")));
    }
    pending.clear();
    tabs.clear();
    sessions.clear();
    prepared.clear();
    frames.clear();
    dialogs.clear();
    cursorWorlds.clear();
    if (cookieTimer) clearInterval(cookieTimer);
    cookieTimer = null;
    cookiesSaved = "";
    active = null;
    up = false;
    closing = false;
    casting = false;
    lastFrame = "";
    userAgent = "";
    userAgentMetadata = null;
    privateContext = null;
    privateCreating = null;
    viewChain = Promise.resolve();
    pipeIn = null;
    proc = null;
  };

  const launch = async (scale: number) => {
    renderScale = scale;
    const bin = findBrowser();
    if (!bin) throw new Error(tx("browser.none"));
    const dir = profileDir();
    // As root, the browser runs as a user of its own (browserUser), in folders of its own outside the key folder.
    // Root makes that user's folder and hands it over; everything inside is made, read and removed as that user,
    // so a link left there is never followed with root's rights.
    const as = browserUser();
    if (as === false) throw new Error(tx("browser.asRoot"));
    const runAs = as ? { uid: as.uid, gid: as.gid } : {};
    const helper = as ? asBrowser(as) : {};
    mkdirSync(home(), { recursive: true, mode: 0o700 });
    if (as) {
      mkdirSync(paths.browserOwn(), { recursive: true, mode: 0o711 });
      chmodSync(paths.browserOwn(), 0o711); // root's; the browser's user only passes through
      if (!existsSync(ownHome())) mkdirSync(ownHome(), { mode: 0o700 });
      if (!lstatSync(ownHome()).isDirectory()) throw new Error(tx("browser.failed"));
      lchownSync(ownHome(), as.uid, as.gid);
      const made = spawnSync("mkdir", ["-p", "-m", "700", dir, ...["config", "cache", "data"].map((d) => join(ownHome(), d))], {
        ...helper,
        encoding: "utf8",
      });
      if (made.status !== 0) {
        // Most often: a folder on the way (the home folder, mounted from the machine) that other users may not pass.
        log.warn(
          "browser",
          `the ${BROWSER_USER} user could not make its folders in ${ownHome()}: ${String(made.stderr || made.error || "").trim()}`,
        );
        throw new Error(tx("browser.failed"));
      }
    } else mkdirSync(dir, { recursive: true, mode: 0o700 });
    await freeProfile(dir);
    if (MASTER) {
      const into = join(dir, "Default");
      const file = join(into, "Preferences");
      if (!as) {
        mkdirSync(into, { recursive: true, mode: 0o700 });
        writeJsonAtomic(file, mergePrefs(readJsonOr(file, {}), MASTER_PREFS), { mode: 0o600 });
      } else {
        // Read and written as the browser's user (see above); written whole, then moved into place.
        let had = {};
        try {
          had = JSON.parse(spawnSync("cat", [file], { ...helper, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 }).stdout || "{}");
        } catch {
          /* none yet, or not JSON: written anew */
        }
        // Here a PDF opens in the viewer: it cannot be a download, which this user has no folder for (driver.downloads).
        const prefs = mergePrefs(mergePrefs(had, MASTER_PREFS), { plugins: { always_open_pdf_externally: false } });
        const write = 'umask 077 && mkdir -p "$1" && cat > "$1/Preferences.new" && mv "$1/Preferences.new" "$1/Preferences"';
        const put = spawnSync("sh", ["-c", write, "sh", into], { ...helper, input: JSON.stringify(prefs) });
        if (put.status !== 0) throw new Error(tx("browser.failed"));
      }
    }
    // What the last browser left: its temporary folder, a crash report, the history the owner cleared while it ran,
    // and its own record of the tabs (the OS restores them itself, below).
    dropTmp();
    dropCrashReports();
    if (existsSync(wipeMark())) wipeBrowserHistory();
    removeOwn(SESSION_FILES.map((f) => join(dir, "Default", f)));
    const tmp = mkdtempSync(join(tmpdir(), "pai-browser-"));
    if (as) lchownSync(tmp, as.uid, as.gid);
    writeFileSync(tmpMark(), tmp, { mode: 0o600 });
    const env = browserEnv(ownHome(), tmp);
    // Its own user has no home folder: what a browser writes there goes beside its data.
    if (as) Object.assign(env, { HOME: join(ownHome(), "data"), USER: BROWSER_USER, LOGNAME: BROWSER_USER });
    const major = majorVersion(bin, env, runAs);
    if (MASTER) {
      dropProxy();
      proxy = await startEgressProxy({ allowPrivate });
    }
    const args = [
      `--user-data-dir=${dir}`,
      "--remote-debugging-pipe",
      "--no-first-run",
      "--no-default-browser-check",
      "--password-store=basic", // no keyring prompt that nobody could answer
      "--disable-breakpad", // Chrome's crash reports; Brave's own crash handler still runs (dropCrashReports)
      // navigator.webdriver stays false: it says "driven by a program", and sites (Google's sign-in) refuse that.
      "--disable-blink-features=AutomationControlled",
      ...(major ? [`--user-agent=${chromeUserAgent(major)}`] : []),
      // Headless: a browser with a real window (on a virtual display) keeps part of the page's size to itself —
      // it is never narrower than about 500 px, and a bar it shows above the page shrinks it — so a phone's view
      // cannot be matched and clicks land off. The new headless mode is the same browser, drawn off screen.
      "--headless=new",
      // The assistant's: every request through the proxy that refuses this machine and private networks, localhost
      // included (<-loopback>); QUIC and WebRTC's own UDP, which would go around it, off.
      ...(MASTER && proxy
        ? [
            `--proxy-server=http://127.0.0.1:${proxy.port}`,
            "--proxy-bypass-list=<-loopback>",
            "--disable-quic",
            "--force-webrtc-ip-handling-policy=disable_non_proxied_udp",
          ]
        : []),
      `--force-device-scale-factor=${renderScale}`, // a size override alone does not change the frames' density
      "--window-size=1280,800",
      "about:blank",
    ];
    // Its own process group, so that a kill reaches the browser and not only Brave's starter script.
    // At a low priority (nice 10): a heavy page must not make the owner's own desktop stall.
    const nice = existsSync("/usr/bin/nice") ? ["/usr/bin/nice", "-n", "10"] : [];
    const [cmd, ...pre] = [...nice, bin];
    const p = spawn(cmd, [...pre, ...args], { env, detached: true, stdio: ["ignore", "ignore", "pipe", "pipe", "pipe"], ...runAs });
    proc = p;
    pipeIn = p.stdio[3] as Writable;
    stderrTail = "";
    // As text decoded across chunks: a letter of several bytes cut between two chunks would become two "�".
    (p.stdio[2] as Readable).setEncoding("utf8");
    (p.stdio[4] as Readable).setEncoding("utf8");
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
      const wasUp = up;
      killAll(p); // what it started, if it is still there
      reset();
      dropProxy();
      if (existsSync(wipeMark())) wipeBrowserHistory();
      dropTmp();
      dropCrashReports();
      // During a start the start's own error is what the windows are told (ensureStarted), not "closed": a window
      // told "closed" starts the browser again, and a browser that cannot start would be started every second.
      if (wasUp) {
        log.info("browser", `the browser stopped (code ${code})`);
        sse("state", { status: "closed", error: tx("browser.closed") });
      }
    });
    p.on("error", (e) => log.warn("browser", "could not run the browser", e));
    const version = await send("Browser.getVersion");
    userAgent = String(version.userAgent || "").replace(/HeadlessChrome/g, "Chrome");
    userAgentMetadata = clientHints(bin, String(version.product || ""));
    // Downloads are refused, rather than written to a folder on this machine (docs/browser.md); the assistant's
    // browser, during a task, writes them into the task's folder (driver.downloads).
    allowDownloads().catch(() => {});
    // The session cookies saved while the last browser ran (saveCookies).
    const kept = readJsonOr(cookiesFile(), []);
    if (Array.isArray(kept) && kept.length) await send("Storage.setCookies", { cookies: kept.map(cookieParam) }).catch(() => {});
    await send("Target.setDiscoverTargets", { discover: true });
    await send("Target.setAutoAttach", { autoAttach: true, waitForDebuggerOnStart: true, flatten: true, filter: PAGE_FILTER });
    const { targetInfos } = await send("Target.getTargets");
    const pages = (targetInfos || []).filter((t: any) => t.type === "page");
    for (const t of pages) tabs.set(t.targetId, { id: t.targetId, url: t.url, title: t.title });
    // The tabs open at the last close come back, in their order, with the one that was on screen.
    const saved = readJsonOr(tabsFile(), {});
    const urls: string[] = (Array.isArray(saved.tabs) ? saved.tabs : []).filter((u: any) => typeof u === "string" && toAddress(u) === u);
    const opened: string[] = [];
    // Made one after the other (their order is kept), each left to load by itself: a slow or silent site neither
    // holds the others back nor loses its tab.
    for (const u of urls) opened.push(await openTab(u, false, false, false).catch(() => ""));
    // The blank page of the command line goes when there is anything else; one blank tab stays when there is not.
    const real = [...tabs.values()].filter((t) => !BLANK.test(t.url) || opened.includes(t.id));
    const blanks = [...tabs.values()].filter((t) => !real.includes(t));
    for (const t of real.length ? blanks : blanks.slice(1)) {
      tabs.delete(t.id);
      sendQuiet("Target.closeTarget", { targetId: t.id });
    }
    // `opened` keeps a place ("") for a tab that could not be opened, so the index still names the right one.
    const first = opened[int(saved.active, 0, 1000, 0)] || opened.find(Boolean) || real[0]?.id || blanks[0]?.id;
    if (first) await activate(first);
    else await openTab("about:blank", false, true);
    up = true;
    cookieTimer = setInterval(() => saveCookies().catch(() => {}), COOKIE_SAVE_MS);
    cookieTimer.unref();
    log.info("browser", `started ${bin.split("/").pop()}`);
  };

  const ensureStarted = async (scale = 1) => {
    if (proc && pipeIn && up) return;
    if (!starting)
      starting = launch(scale)
        .catch((e) => {
          const p = proc;
          reset();
          killAll(p);
          dropProxy();
          dropTmp();
          if (stderrTail) log.warn("browser", `start failed; its last words: ${stderrTail.slice(-400)}`);
          sse("state", { status: "error", error: String(e?.message || e) });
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
    if (up) saveTabs();
    closing = true;
    saveCookies()
      .catch(() => {})
      .finally(() => sendQuiet("Browser.close"));
    setTimeout(() => {
      if (p.exitCode === null) killAll(p);
    }, 3000).unref();
  };
  process.on("exit", () => {
    killAll(proc);
    if (saveTimer) saveHistoryNow();
  });

  /** GET /browser/stream: frames, the tab list and dialogs, as server-sent events, while the window is open. */
  const handleStream = (req: any, res: any) => {
    res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive" });
    res.write(": connected\n\n");
    // A window that will report the frames it draws says so (`paced`), and is given the token its reports carry.
    // The token is in the stream, not in an address, where any code of the shell's page could list it. It is this
    // connection's alone: a window that connects again gets a new one, and its reports never go to a dead one.
    const asked = new URL(String(req.url || "/"), "http://x").searchParams;
    const viewer: Viewer = { busy: false, touch: asked.has("touch") };
    if (asked.has("paced")) {
      viewer.pace = newPace(Date.now());
      viewer.token = randomBytes(18).toString("base64url");
      paced.set(viewer.token, res);
      res.write(`event: pace\ndata: ${JSON.stringify({ token: viewer.token })}\n\n`);
    }
    viewers.set(res, viewer);
    if (viewer.touch) {
      fields = ""; // told again: this window has not heard them
      watchFields();
    }
    if (idle) clearTimeout(idle);
    idle = null;
    const ping = setInterval(() => res.write(": ping\n\n"), 20000);
    req.on("close", () => {
      clearInterval(ping);
      if (viewer.retry) clearTimeout(viewer.retry);
      if (viewer.token) paced.delete(viewer.token);
      viewers.delete(res);
      if (viewers.size) return;
      stopCast();
      if (!holds) idleStop();
    });
    res.write(`event: state\ndata: ${JSON.stringify({ status: "starting" })}\n\n`);
    if (MASTER) res.write(`event: control\ndata: ${JSON.stringify(control)}\n\n`);
    res.write(`event: cursor\ndata: ${JSON.stringify({ c: cursor })}\n\n`);
    // The window says its density in the address (?scale=2); the browser is drawn at it if this window starts it.
    // The assistant's is always drawn at 1x and its size never follows a window: the agent's coordinates are in
    // the pixels of its screenshots, which must not change under it.
    const scale = !MASTER && Number(new URL(String(req.url || "/"), "http://x").searchParams.get("scale")) >= 1.5 ? 2 : 1;
    ensureStarted(scale)
      .then(async () => {
        if (!viewers.has(res)) return;
        res.write(`event: state\ndata: ${JSON.stringify({ status: "ready" })}\n\n`);
        res.write(`event: tabs\ndata: ${JSON.stringify({ tabs: tabList() })}\n\n`);
        res.write(`event: dialog\ndata: ${JSON.stringify((active && dialogs.get(active)) ?? null)}\n\n`);
        if (!casting) await startCast();
        else if (lastFrame) write(res, lastFrame);
      })
      .catch(() => {
        /* ensureStarted told every window */
      });
  };

  // Input and the buttons that drive the browser need an open window stream: a stray call, from a window that is
  // minimised or from a page that is not the window, does nothing, and nothing keeps the browser running with no
  // stream open. It counts streams, not eyes: a model-written skin holds the session and could open a stream of
  // its own that nobody sees (docs/security-claims.md).
  const noWindow = () => ({ ok: false, error: tx("browser.noWindow") });

  // ── the page's mouse pointer, looked up where the owner's mouse is ──
  let cursor = "default";
  const cursorWorlds = new Map<string, number>(); // tab session → the isolated world the lookup runs in
  let cursorAt = 0;
  let cursorTimer: NodeJS.Timeout | null = null;
  let cursorPoint: { x: number; y: number } | null = null;
  /** Ask the page on screen something, in a world of its own that its scripts do not see. Undefined: no answer. */
  const askPage = async (s: string, expression: string): Promise<any> => {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        let ctx = cursorWorlds.get(s);
        if (!ctx || attempt) {
          const { frameTree } = await send("Page.getFrameTree", {}, s);
          ctx = (await send("Page.createIsolatedWorld", { frameId: frameTree.frame.id, worldName: "pai-cursor" }, s))
            .executionContextId as number;
          cursorWorlds.set(s, ctx);
        }
        const r = await send("Runtime.evaluate", { expression, contextId: ctx, returnByValue: true }, s);
        if (r.exceptionDetails) throw new Error("lookup failed");
        return r.result?.value ?? null;
      } catch {
        /* the world went with its page: made again once */
      }
    }
  };
  const lookCursor = async () => {
    cursorTimer = null;
    cursorAt = Date.now();
    const s = activeSession();
    const p = cursorPoint;
    if (!s || !p) return;
    const value = await askPage(s, cursorProbe(Math.round(p.x), Math.round(p.y)));
    if (value === undefined) return;
    const kind = cursorKind(value);
    if (kind !== cursor) {
      cursor = kind;
      sse("cursor", { c: cursor });
    }
  };

  // ── where the page can be typed into, for touch screens ──
  // A phone opens its keyboard only for a page that asks while the finger is there. Asking the server whether a tap
  // is on a field takes a round trip, which is too late: the window is told beforehand where the fields are.
  let fields = "";
  let fieldsTimer: NodeJS.Timeout | null = null;
  let revealField = false;
  const watchFields = () => {
    if (fieldsTimer) return;
    fieldsTimer = setTimeout(async () => {
      const s = activeSession();
      const reveal = revealField;
      revealField = false;
      const value = s && control.by !== "agent" ? await askPage(s, fieldsProbe(reveal)).catch(() => undefined) : undefined;
      if (value !== undefined && s === activeSession()) {
        const now = JSON.stringify(fieldsOf(value));
        if (now !== fields) {
          fields = now;
          for (const [r, st] of viewers) if (st.touch) r.write(`event: fields\ndata: ${now}\n\n`);
        }
      }
      fieldsTimer = null;
      if ([...viewers.values()].some((st) => st.touch)) watchFields();
    }, FIELDS_MS);
  };
  /** The owner moved the mouse to (x, y): its pointer is looked up, at most every CURSOR_MS, at the last place. */
  const cursorAtPoint = (x: number, y: number) => {
    cursorPoint = { x, y };
    if (cursorTimer) return;
    cursorTimer = setTimeout(() => lookCursor().catch(() => {}), Math.max(0, cursorAt + CURSOR_MS - Date.now()));
  };

  /** While the agent drives the assistant's browser, the owner's window only watches. */
  const agentDriving = () => ({ ok: false, error: tx("browser.agentDriving") });

  /** POST /browser/seen: the window that holds this token has shown frame `n`. It is sent the newest one if it was held back for this. */
  const handleSeen = (body: any) => {
    const r = paced.get(String(body?.token || ""));
    const st = r && viewers.get(r);
    const n = Number(body?.n);
    // Only a frame that exists: a number past the last one would count every frame, now and later, as shown.
    if (!r || !st?.pace || !Number.isInteger(n) || n < 1 || n > frameNo) return { ok: false };
    if (paceSeen(st.pace, n, Date.now()) && lastFrame) write(r, lastFrame);
    return { ok: true };
  };

  /** POST /browser/input: the owner's mouse, wheel, keys and typed text, replayed in order on the tab on screen. */
  const handleInput = (body: any) => {
    if (!viewers.size) return noWindow();
    if (control.by === "agent") return agentDriving();
    const s = activeSession();
    if (!s) return { ok: false, error: tx("browser.closed") };
    const events = Array.isArray(body?.events) ? body.events.slice(0, 200) : [];
    inputAt = Date.now();
    let sent = 0;
    let mouse: { x: number; y: number } | null = null;
    for (const e of events) {
      const c = toCommand(e);
      if (!c) continue;
      sendQuiet(c.method, c.params, s);
      if (c.method === "Input.dispatchMouseEvent" && c.params.type !== "mouseWheel") mouse = { x: c.params.x, y: c.params.y };
      sent++;
    }
    if (mouse) cursorAtPoint(mouse.x, mouse.y);
    return { ok: true, sent };
  };

  /** POST /browser/do: the window's buttons (address, back, forward, reload, tabs, history, a page's dialog) and its size. */
  const handleDo = async (body: any) => {
    const op = String(body?.op || "");
    if (!viewers.size && !WITHOUT_WINDOW.has(op)) return noWindow();
    if (control.by === "agent" && !WITHOUT_WINDOW.has(op) && op !== "view") return agentDriving();
    // The history is the OS's own list: it is read and cleared without the browser.
    if (op === "history") return { ok: true, visits: searchVisits(visits(), String(body.q || ""), int(body.limit, 1, 500, 100)) };
    if (op === "history-remove") {
      history = visits().filter((v) => v.id !== Number(body.id));
      saveHistoryNow();
      return { ok: true };
    }
    if (op === "history-clear") {
      history = [];
      saveHistoryNow();
      if (proc) {
        writeFileSync(wipeMark(), "", { mode: 0o600 });
        sendQuiet("Network.clearBrowserCache", {}, activeSession());
      } else wipeBrowserHistory();
      return { ok: true };
    }
    if (op === "scheme") {
      dark = body.dark !== false;
      if (proc) await Promise.all([...sessions.values(), ...frames].map((x) => schemeOf(x).catch(() => {})));
      return { ok: true };
    }
    try {
      const s = await activeSoon();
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
        if (MASTER) return { ok: true }; // its size is fixed (handleStream)
        revealField = true; // smaller, perhaps: the field being typed into stays in sight
        view = {
          width: int(body.width, 200, 3840, 1280),
          height: int(body.height, 150, 2160, 800),
          scale: num(body.scale, 1, 2) || 1,
        };
        await applyView();
        if (viewers.size && !held()) {
          stopCast();
          await startCast();
        }
      } else if (op === "tab-new") await openTab(toAddress(body.url || "") || "about:blank", body.private === true, true);
      else if (op === "tab-switch") await activate(String(body.id || ""));
      else if (op === "tab-close") {
        const id = String(body.id || "");
        if (tabs.has(id)) await closeTab(id);
      } else if (op === "dialog") {
        if (!dialogs.has(active as string)) return { ok: true }; // already answered (by another window)
        await send(
          "Page.handleJavaScriptDialog",
          { accept: !!body.accept, ...(typeof body.text === "string" ? { promptText: body.text.slice(0, 2000) } : {}) },
          s,
        );
      } else return { ok: false, error: tx("browser.failed") };
      return { ok: true };
    } catch (e: any) {
      // The browser's own words are for the log; the owner is told in their language.
      log.warn("browser", `${op} failed`, e);
      return { ok: false, error: tx("browser.failed") };
    }
  };

  /** Who drives the assistant's browser; every window watching it is told. */
  const setControl = (c: Control) => {
    control = c;
    sse("control", control);
  };

  /**
   * What the browser agent drives the assistant's browser through (browser/page-tools.ts): the same browser
   * commands the window's buttons use, on the tab on screen. `hold` keeps the browser open while no window
   * watches; `release` lets it close again after PAI_BROWSER_IDLE_MS.
   */
  const driver = {
    start: async () => {
      if (idle) clearTimeout(idle);
      idle = null;
      await ensureStarted(1);
    },
    hold: () => {
      holds++;
      if (idle) clearTimeout(idle);
      idle = null;
    },
    release: () => {
      holds = Math.max(0, holds - 1);
      if (!holds && !viewers.size && proc) idleStop();
    },
    send,
    session: activeSoon,
    activeId: () => active,
    tabs: tabList,
    activate,
    openTab: (url: string) => openTab(url, false, true),
    closeTab,
    dialog: () => (active ? (dialogs.get(active) ?? null) : null),
    view: () => ({ width: view.width, height: view.height }),
    /**
     * Downloads go into `dir` (the task's folder, named by the browser's id for each), or are refused again (null).
     * Only the assistant's browser takes a folder. The browser's own private context keeps refusing them.
     */
    downloads: async (dir: string | null) => {
      if (!MASTER) return;
      // Where the browser runs as a user of its own (the Docker image), downloads stay refused: the task's folder
      // is in the key folder, which that user cannot enter, and a file it wrote would be read back by root.
      downloadDir = browserUser() ? null : dir;
      if (pipeIn) await allowDownloads().catch(() => {});
    },
    /** Hear the browser's download events (Browser.downloadWillBegin, Browser.downloadProgress); returns the way to stop. */
    onDownload: (fn: (method: string, params: any) => void) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    cancelDownload: (guid: string) => sendQuiet("Browser.cancelDownload", { guid }),
    /** The page is being used: frames go out at the faster rate for a moment, for the owner watching. */
    touch: () => {
      inputAt = Date.now();
    },
  };

  return {
    handleStream,
    handleSeen,
    handleInput,
    handleDo,
    stop,
    setControl,
    control: () => control,
    driver,
    running: () => !!proc,
    /** The process the browser was started as (tests look at its arguments and environment). */
    pid: () => proc?.pid ?? null,
  };
};
