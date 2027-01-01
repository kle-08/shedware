// The built-in browser (browser/browser.ts, issue #137) with a real Chromium-based browser, on a throwaway
// profile (test-env's key folder). What the docs and the security-claims rows promise, each checked here:
// nothing is driven while no window is open; the browser is driven over a pipe and listens on no port; it holds
// none of the orchestrator's secrets; its profile is in the key folder, mode 700; frames come at the window's
// size and density; a stalled window does not slow another; clicks, keys, composed text; tabs, popups and their
// user agent, also in frames from other sites and workers; service workers run; dialogs, also for a window that
// opens later or switches to the tab; history and private tabs; idle close; the tabs come back in their order,
// with no extra one; session cookies are kept; a browser that cannot start is reported once, not started again
// and again, and leaves no process. In the --local set: it needs a browser on this machine and takes about a
// minute. Skips (and says so) without one.
import { cleanupTestDirs } from "./test-env.mjs"; // FIRST: throwaway folders + the write guard
import { EventEmitter } from "node:events";
import { createServer } from "node:http";
import { spawn } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { browserEnv, createBrowser, findBrowser } from "../browser/browser.ts";

let pass = 0,
  total = 0;
const ok = (cond, name, extra = "") => {
  total++;
  if (cond) pass++;
  console.log(`${cond ? "ok  " : "FAIL"}  ${name}${cond || !extra ? "" : "  — " + extra}`);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const wait = async (cond, ms = 15000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await cond()) return true;
    await sleep(50);
  }
  return false;
};

const bin = findBrowser();
if (!bin) {
  console.log("skip  no Chromium-based browser on this machine: nothing ran");
  process.exit(0);
}
const KEYS = process.env.PAI_KEY_DIR;
// A secret in the orchestrator's environment that the browser must not get.
process.env.ANTHROPIC_API_KEY = "sk-must-not-reach-the-browser";

// ── processes ──
/** Every process started under `root` (its children, theirs, …), with the root. */
const tree = (root) => {
  const kids = new Map();
  for (const d of readdirSync("/proc")) {
    if (!/^\d+$/.test(d)) continue;
    try {
      const stat = readFileSync(`/proc/${d}/stat`, "utf8");
      const ppid = Number(stat.slice(stat.lastIndexOf(")") + 2).split(" ")[1]);
      if (!kids.has(ppid)) kids.set(ppid, []);
      kids.get(ppid).push(Number(d));
    } catch {
      /* gone meanwhile */
    }
  }
  const out = [];
  const walk = (p) => {
    out.push(p);
    for (const k of kids.get(p) || []) walk(k);
  };
  walk(root);
  return out;
};
const read = (path) => {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return "";
  }
};
const alive = (pid) => existsSync(`/proc/${pid}`) && !/^\S+ \(.*\) Z/.test(read(`/proc/${pid}/stat`));
/** The inodes of the sockets listening on TCP on this machine. */
const listening = () => {
  const out = new Set();
  for (const f of ["/proc/net/tcp", "/proc/net/tcp6"])
    for (const line of read(f).split("\n").slice(1)) {
      const c = line.trim().split(/\s+/);
      if (c[3] === "0A") out.add(c[9]);
    }
  return out;
};
const socketsOf = (pid) => {
  const out = new Set();
  try {
    for (const fd of readdirSync(`/proc/${pid}/fd`)) {
      const m = /^socket:\[(\d+)\]$/.exec(readlinkSync(`/proc/${pid}/fd/${fd}`));
      if (m) out.add(m[1]);
    }
  } catch {
    /* not ours to read, or gone */
  }
  return out;
};

// ── a test site ──
const got = [];
const agents = new Map(); // path → user agent
const hints = new Map(); // path → Sec-CH-UA
const cookies = [];
const PAGE = `<!doctype html><meta charset="utf-8"><title>T</title><body style="margin:0">
<input id="i" style="position:absolute;left:10px;top:10px;width:300px;height:40px;font-size:20px">
<a id="pop" href="/popup" target="_blank" style="position:absolute;left:10px;top:80px;width:200px;height:40px;display:block">popup</a>
<script>i.addEventListener("keydown",e=>{if(e.key==="Enter")fetch("/enter?v="+encodeURIComponent(i.value))});
i.addEventListener("focus",()=>fetch("/focus"));fetch("/ua?u="+encodeURIComponent(navigator.userAgent));
fetch("/fp?w="+navigator.webdriver+"&b="+encodeURIComponent((navigator.userAgentData?.brands||[]).map(x=>x.brand).join("|")));</script>`;
// A frame from another site (localhost is another site than 127.0.0.1), a worker and a service worker.
const OOP = (port) => `<!doctype html><title>O</title><iframe src="http://localhost:${port}/frame"></iframe>
<script>new Worker("/w.js");navigator.serviceWorker.register("/sw.js").then(()=>navigator.serviceWorker.ready).then(()=>fetch("/swok"))</script>`;
const REPORT = (what) =>
  `fetch("/${what}?u="+encodeURIComponent(navigator.userAgent)+"&b="+encodeURIComponent((navigator.userAgentData?.brands||[]).map(x=>x.brand).join("|")))`;
const ANIM = `<!doctype html><body><div id="d" style="font-size:60px"></div>
<script>let n=0;(function f(){d.textContent=n++;requestAnimationFrame(f)})()</script>`;
const site = createServer((req, res) => {
  const path = req.url.split("?")[0];
  got.push(req.url);
  agents.set(path, String(req.headers["user-agent"] || ""));
  hints.set(path, String(req.headers["sec-ch-ua"] || ""));
  if (path === "/c") cookies.push(String(req.headers.cookie || ""));
  res.writeHead(200, {
    "content-type": path.endsWith(".js") ? "text/javascript" : "text/html; charset=utf-8",
    ...(path === "/setn" ? { "set-cookie": "n=1; Path=/" } : path === "/setp" ? { "set-cookie": "p=1; Path=/" } : {}),
  });
  res.end(
    path === "/alert"
      ? `<script>alert("xin chao")</script>`
      : path === "/"
        ? PAGE
        : path === "/anim"
          ? ANIM
          : path === "/scheme"
            ? `<script>fetch("/is?dark="+matchMedia("(prefers-color-scheme: dark)").matches)</script>`
            : path === "/popup"
              ? `<script>fetch("/popua?u="+encodeURIComponent(navigator.userAgent))</script>`
              : path === "/oop"
                ? OOP(port)
                : path === "/frame"
                  ? `<script>${REPORT("frameua")}</script>`
                  : path === "/w.js"
                    ? REPORT("wua")
                    : path === "/sw.js"
                      ? `self.addEventListener("install",()=>self.skipWaiting());${REPORT("swua")}`
                      : path === "/two"
                        ? "<title>Two</title>two"
                        : "",
  );
});
await new Promise((r) => site.listen(0, "127.0.0.1", r));
const port = site.address().port;
const at = (path) => `http://127.0.0.1:${port}${path}`;

// ── a window (a fake response the stream writes to) ──
const viewer = ({ stalled = false, scale = 1, paced = "" } = {}) => {
  const address = `/browser/stream?scale=${scale}${paced ? `&paced=${paced}` : ""}`;
  const v = { req: Object.assign(new EventEmitter(), { url: address }), text: "", frames: 0 };
  v.res = {
    writeHead: () => {},
    write: (s) => {
      if (s.startsWith("event: frame")) v.frames++;
      v.text += s;
      return !stalled;
    },
    once: () => {},
  };
  v.events = (name) =>
    v.text
      .split("\n\n")
      .filter((x) => x.startsWith(`event: ${name}\n`))
      .map((x) => JSON.parse(x.slice(x.indexOf("data: ") + 6)));
  v.close = () => v.req.emit("close");
  return v;
};
/** The pixel size of a JPEG. */
const jpegSize = (b64) => {
  const b = Buffer.from(b64, "base64");
  for (let i = 2; i < b.length;) {
    if (b[i] !== 0xff) {
      i++;
      continue;
    }
    const m = b[i + 1];
    if (m >= 0xc0 && m <= 0xc2) return [b.readUInt16BE(i + 7), b.readUInt16BE(i + 5)];
    i += 2 + b.readUInt16BE(i + 2);
  }
  return [0, 0];
};

const b = createBrowser({ tx: (k) => k });
let left = null; // a browser started here to stand for one left from before: always ended, whatever fails
try {
  // ── nothing without a window ──
  ok(
    (await b.handleDo({ op: "go", url: at("/") })).error === "browser.noWindow" &&
      (await b.handleDo({ op: "tab-new" })).error === "browser.noWindow" &&
      b.handleInput({ events: [{ t: "text", text: "x" }] }).error === "browser.noWindow",
    "with no window open, input and the buttons that drive the browser are refused",
  );
  ok(
    (await b.handleDo({ op: "history" })).ok && (await b.handleDo({ op: "scheme", dark: true })).ok,
    "the history and the color scheme, which do not touch the browser, are not",
  );
  ok(!b.running(), "and the browser is not started by any of them");

  const w = viewer({ scale: 2 }); // a 2x window starts it: the browser draws at 2x
  b.handleStream(w.req, w.res);
  ok(
    await wait(() => w.events("state").some((s) => s.status === "ready")),
    `a window starts the browser (${bin.split("/").pop()})`,
    JSON.stringify(w.events("state")),
  );

  // ── the process ──
  const pids = tree(b.pid());
  const cmdlines = pids.map((p) => read(`/proc/${p}/cmdline`).split("\0"));
  ok(
    cmdlines.some((c) => c.includes("--remote-debugging-pipe")) &&
      !cmdlines.some((c) => c.some((a) => a.startsWith("--remote-debugging-port"))),
    "the browser is driven over a pipe, with no debugging port",
  );
  const niceOf = (pid) => Number(read(`/proc/${pid}/stat`).split(") ")[1]?.split(" ")[16]);
  ok(
    pids.slice(1).length > 0 && pids.every((p) => !alive(p) || niceOf(p) >= 10),
    "the browser runs at a low priority (nice 10 or more)",
    pids.map(niceOf).join(","),
  );
  const listen = listening();
  const theirs = pids.flatMap((p) => [...socketsOf(p)]).filter((i) => listen.has(i));
  ok(theirs.length === 0, "no process of the browser listens on a TCP port", theirs.join(","));
  const envs = pids.map((p) => read(`/proc/${p}/environ`)).filter(Boolean);
  ok(
    envs.length > 0 && envs.every((e) => !e.includes("sk-must-not-reach-the-browser")),
    "none of its processes has the orchestrator's secrets",
  );
  ok(
    envs.some((e) => e.includes(`XDG_CACHE_HOME=${join(KEYS, "browser", "cache")}`)),
    "its cache folder is in the key folder, not in ~/.cache",
  );
  ok(
    envs.some((e) => e.includes(`XDG_DATA_HOME=${join(KEYS, "browser", "data")}`)),
    "its data folder (its certificate store) is in the key folder, not in ~/.local/share",
  );
  const tmpOf = /(?:^|\0)TMPDIR=([^\0]*)/.exec(envs[0])?.[1] || "";
  ok(tmpOf.startsWith(join(tmpdir(), "pai-browser-")) && tmpOf.length < 60, "its temporary folder is a short one of its own", tmpOf);
  const profile = join(KEYS, "browser", "owner");
  ok(existsSync(join(profile, "Default")) || existsSync(join(profile, "Local State")), "its profile is in the key folder");
  ok((statSync(profile).mode & 0o777) === 0o700, "and only its owner can open it (mode 700)");

  // ── frames ──
  ok((await b.handleDo({ op: "view", width: 800, height: 600, scale: 1 })).ok, "the window's size is applied");
  ok((await b.handleDo({ op: "go", url: `127.0.0.1:${port}` })).ok && (await wait(() => got.includes("/"))), "an address opens the page");
  await wait(() => w.events("tabs").some((e) => e.tabs.some((t) => t.active && t.url.includes(String(port)))));
  ok(
    await wait(() => w.events("frame").some((f) => f.w === 800 && f.h === 600 && jpegSize(f.d)[0] === 800)),
    "frames come at the window's size",
    JSON.stringify(
      w
        .events("frame")
        .slice(-2)
        .map((f) => [f.w, f.h, ...jpegSize(f.d)]),
    ),
  );
  w.text = "";
  await b.handleDo({ op: "view", width: 400, height: 300, scale: 2 });
  ok(
    await wait(() => w.events("frame").some((f) => f.w === 400 && jpegSize(f.d)[0] === 800 && jpegSize(f.d)[1] === 600)),
    "and at its density: a 2x window gets twice the pixels",
    JSON.stringify(
      w
        .events("frame")
        .slice(-2)
        .map((f) => [f.w, f.h, ...jpegSize(f.d)]),
    ),
  );
  await b.handleDo({ op: "view", width: 800, height: 600, scale: 1 });
  ok(
    !agents.get("/").includes("Headless") && !decodeURIComponent(got.find((u) => u.startsWith("/ua?")) || "").includes("Headless"),
    "the page and its requests see a plain Chrome, not HeadlessChrome",
    agents.get("/"),
  );

  ok(await wait(() => got.some((u) => u.startsWith("/fp?"))), "the page reports what it sees of the browser");
  const fp = new URLSearchParams(got.find((u) => u.startsWith("/fp?")).split("?")[1]);
  ok(fp.get("w") === "false", "navigator.webdriver is false (the browser does not say it is driven by a program)");
  ok(
    fp.get("b").includes("Chromium") && !fp.get("b").includes("Headless"),
    "navigator.userAgentData names the browser, not headless",
    fp.get("b"),
  );
  ok(
    hints.get("/").includes("Chromium") && !hints.get("/").includes("Headless"),
    "requests carry Sec-CH-UA as a real browser's do",
    hints.get("/"),
  );

  // ── frames from other sites, workers and service workers: plain Chrome too, and service workers run ──
  await b.handleDo({ op: "go", url: at("/oop") });
  ok(await wait(() => got.some((u) => u.startsWith("/frameua?"))), "a frame from another site loads");
  const frameSaw = new URLSearchParams(got.find((u) => u.startsWith("/frameua?")).split("?")[1]);
  ok(
    !agents.get("/frame").includes("Headless") && !frameSaw.get("u").includes("Headless") && frameSaw.get("b").includes("Chromium"),
    "a frame from another site sees a plain Chrome, with client hints",
    `${agents.get("/frame")} | ${frameSaw.get("b")}`,
  );
  ok(
    hints.get("/frame").includes("Chromium") && !hints.get("/frame").includes("Headless"),
    "and its requests carry Sec-CH-UA",
    hints.get("/frame"),
  );
  ok(await wait(() => got.some((u) => u.startsWith("/wua?"))), "a worker runs");
  ok(!decodeURIComponent(got.find((u) => u.startsWith("/wua?"))).includes("Headless"), "and sees a plain Chrome");
  ok(await wait(() => got.includes("/swok"), 10000), "a service worker registers and becomes ready (it is not left paused)");
  ok(
    !agents.get("/sw.js").includes("Headless") &&
      !decodeURIComponent(got.find((u) => u.startsWith("/swua?")) || "Headless").includes("Headless"),
    "its script is fetched as plain Chrome, and it sees one",
    agents.get("/sw.js"),
  );

  // ── the OS's dark or light mode reaches the pages ──
  const schemeSeen = async () => {
    const n = got.length;
    await b.handleDo({ op: "go", url: at("/scheme") });
    await wait(() => got.slice(n).some((u) => u.startsWith("/is?")));
    return got.slice(n).find((u) => u.startsWith("/is?"));
  };
  await b.handleDo({ op: "scheme", dark: true });
  ok((await schemeSeen()) === "/is?dark=true", "in dark mode, pages see prefers-color-scheme: dark");
  await b.handleDo({ op: "scheme", dark: false });
  ok((await schemeSeen()) === "/is?dark=false", "in light mode, light");
  await b.handleDo({ op: "scheme", dark: true });
  const loads = got.filter((u) => u.startsWith("/fp?")).length;
  await b.handleDo({ op: "go", url: `127.0.0.1:${port}` });
  await wait(() => got.filter((u) => u.startsWith("/fp?")).length > loads); // the page's own script has run
  await sleep(300);

  // ── input ──
  b.handleInput({
    events: [
      { t: "mouse", type: "mousePressed", x: 60, y: 30, button: "left", buttons: 1, clickCount: 1 },
      { t: "mouse", type: "mouseReleased", x: 60, y: 30, button: "left", buttons: 0, clickCount: 1 },
    ],
  });
  ok(await wait(() => got.includes("/focus")), "a click lands where it was made (the input got focus)");
  b.handleInput({
    events: [
      { t: "text", text: "Xin chào " },
      { t: "key", type: "down", key: "a", code: "KeyA", keyCode: 65, text: "a" },
      { t: "key", type: "up", key: "a", code: "KeyA", keyCode: 65 },
      { t: "text", text: "ệ" },
      { t: "key", type: "down", key: "Backspace", code: "Backspace", keyCode: 8 },
      { t: "key", type: "up", key: "Backspace", code: "Backspace", keyCode: 8 },
      { t: "text", text: "ê" },
      { t: "key", type: "down", key: "Enter", code: "Enter", keyCode: 13 },
      { t: "key", type: "up", key: "Enter", code: "Enter", keyCode: 13 },
    ],
  });
  ok(
    await wait(() => got.includes("/enter?v=" + encodeURIComponent("Xin chào aê"))),
    "typed keys, composed text and Backspace arrive in order",
    got.filter((u) => u.startsWith("/enter")).join(" "),
  );

  // ── a popup: a tab, with the plain user agent from its first request ──
  // A third tab, newer than the one the popup comes from: closing the popup must go back to its opener, not to it.
  const mainId = w
    .events("tabs")
    .at(-1)
    .tabs.find((t) => t.active).id;
  await b.handleDo({ op: "tab-new", url: at("/two") });
  await wait(() => w.events("tabs").some((e) => e.tabs.length === 2));
  ok(
    !agents.get("/two").includes("Headless"),
    "a new tab opened with an address is plain Chrome from its first request",
    agents.get("/two"),
  );
  await b.handleDo({ op: "tab-switch", id: mainId });
  await wait(() => w.events("tabs").some((e) => e.tabs.find((t) => t.active)?.id === mainId));
  await sleep(300);
  w.text = "";
  b.handleInput({
    events: [
      { t: "mouse", type: "mousePressed", x: 50, y: 100, button: "left", buttons: 1, clickCount: 1 },
      { t: "mouse", type: "mouseReleased", x: 50, y: 100, button: "left", buttons: 0, clickCount: 1 },
    ],
  });
  ok(await wait(() => got.some((u) => u.startsWith("/popua?"))), "a link to a new tab opens it");
  ok(
    !agents.get("/popup").includes("Headless") && !decodeURIComponent(got.find((u) => u.startsWith("/popua?"))).includes("Headless"),
    "a new tab is plain Chrome from its first request",
    agents.get("/popup"),
  );
  ok(
    await wait(() => w.events("tabs").some((e) => e.tabs.length === 3 && e.tabs.find((t) => t.active)?.url.endsWith("/popup"))),
    "and comes on screen",
  );
  const popId = w
    .events("tabs")
    .at(-1)
    .tabs.find((t) => t.active).id;
  w.text = "";
  await b.handleDo({ op: "tab-close", id: popId });
  ok(
    await wait(() => w.events("tabs").some((e) => e.tabs.length === 2 && e.tabs.find((t) => t.active)?.id === mainId)),
    "closing it goes back to the tab that opened it, not to the newest",
    JSON.stringify(
      w
        .events("tabs")
        .at(-1)
        ?.tabs.map((t) => [t.url, t.active]),
    ),
  );

  // ── a stalled window does not slow another ──
  await b.handleDo({ op: "go", url: at("/anim") });
  await wait(() => got.includes("/anim"));
  const stuck = viewer({ stalled: true });
  b.handleStream(stuck.req, stuck.res);
  await sleep(2500); // past the 2 s after the last input (the popup click): the page moves by itself now
  const before = w.frames;
  await sleep(2000);
  const fps = (w.frames - before) / 2;
  ok(fps >= 5, `a window that stopped reading does not slow the others down (${fps} frames/s)`);
  ok(fps <= 17, `a page that moves by itself is sent about 15 frames a second (${fps})`);
  // While the owner uses the page, up to 30.
  const pokes = setInterval(
    () => b.handleInput({ events: [{ t: "mouse", type: "mouseMoved", x: 5, y: 5, button: "none", buttons: 0 }] }),
    200,
  );
  await sleep(500);
  const busy0 = w.frames;
  await sleep(2000);
  clearInterval(pokes);
  const busyFps = (w.frames - busy0) / 2;
  ok(busyFps > 20 && busyFps <= 32, `while the owner uses it, it moves faster, up to 30 frames a second (${busyFps})`);
  ok(stuck.frames <= 2, "and it is not sent a backlog", String(stuck.frames));
  stuck.close();

  // ── a window that reports what it has shown is sent no more than it shows, whatever its connection takes ──
  const slow = viewer({ paced: "1" });
  b.handleStream(slow.req, slow.res);
  await sleep(300);
  const slow0 = slow.frames;
  await sleep(2000); // it reports nothing: two frames ahead, then one a second
  const unreported = slow.frames - slow0;
  ok(unreported >= 1 && unreported <= 5, `a window that shows nothing is not sent the page's 15 a second (${unreported} in 2 s)`);
  const last = () => slow.events("frame").at(-1).n;
  // It reports twice a second, each time the newest frame it has.
  const token = slow.events("pace")[0]?.token;
  ok(/^[A-Za-z0-9_-]{20,}$/.test(token || ""), "a paced window is given a token for its reports, in the stream");
  const report = setInterval(() => b.handleSeen({ token, n: last() }), 500);
  await sleep(300);
  const slow1 = slow.frames;
  await sleep(2000);
  clearInterval(report);
  const reported = (slow.frames - slow1) / 2;
  ok(
    reported >= 3 && reported > unreported / 2,
    `…and gets frames as it reports them drawn, more at a time while the reports are on time (${reported} a second)`,
  );
  ok(b.handleSeen({ token: "nobody", n: 1 }).ok === false, "a report with another token changes nothing");
  ok(
    b.handleSeen({ token, n: 1e300 }).ok === false &&
      b.handleSeen({ token, n: last() + 1000 }).ok === false &&
      b.handleSeen({ token, n: 1.5 }).ok === false,
    "nor one of a frame that does not exist (it would count every later frame as drawn)",
  );
  // A page that stands still, and the report that would release its last frame never comes.
  await b.handleDo({ op: "go", url: at("/") });
  await sleep(1500);
  const still = last();
  const stillFrames = slow.frames;
  await b.handleDo({ op: "go", url: at("/anim") });
  await sleep(400);
  await b.handleDo({ op: "go", url: at("/") }); // …it stands still again, on another picture, with frames held back
  await sleep(2600);
  ok(
    last() > still && slow.frames > stillFrames,
    "a frame held back goes out by itself when no report comes: the picture does not stay on an old one",
  );
  const other = viewer({ paced: "1" });
  b.handleStream(other.req, other.res);
  ok(other.events("pace")[0].token !== token, "a second stream has a token of its own");
  other.close();
  slow.close();
  ok(b.handleSeen({ token, n: 1 }).ok === false, "a closed stream's token is gone");

  // ── dialogs ──
  w.text = "";
  await b.handleDo({ op: "go", url: at("/alert") });
  ok(await wait(() => w.events("dialog").some((d) => d && d.message === "xin chao")), "a page's dialog is handed to the window");
  const late = viewer();
  b.handleStream(late.req, late.res);
  ok(await wait(() => late.events("dialog").some((d) => d && d.message === "xin chao")), "a window that opens later is shown it too");
  late.close();
  // To another tab and back: the tab held by its dialog is shown at once, with the dialog.
  const twoId = w
    .events("tabs")
    .at(-1)
    .tabs.find((t) => t.url.endsWith("/two"))?.id;
  ok((await b.handleDo({ op: "tab-switch", id: twoId })).ok, "another tab can be shown meanwhile");
  ok(await wait(() => w.events("dialog").at(-1) === null, 3000), "without the first tab's dialog");
  const t0 = Date.now();
  w.text = "";
  const backTo = await b.handleDo({ op: "tab-switch", id: mainId });
  ok(
    backTo.ok && Date.now() - t0 < 3000 && w.events("dialog").some((d) => d && d.message === "xin chao"),
    "switching back to the tab shows its dialog at once",
    `${JSON.stringify(backTo)} after ${Date.now() - t0} ms`,
  );
  ok((await b.handleDo({ op: "dialog", accept: true })).ok, "it is answered from the window");
  ok(await wait(() => w.events("dialog").at(-1) === null), "and goes away");
  w.text = "";
  ok(await wait(() => w.events("frame").length > 0, 5000), "and the tab's frames come again");
  await b.handleDo({ op: "tab-close", id: twoId });
  await wait(() => w.events("tabs").some((e) => e.tabs.length === 1));

  // ── history and private tabs ──
  const cookieAt = async (url) => {
    const n = cookies.length;
    await b.handleDo({ op: "go", url });
    await wait(() => cookies.length > n);
    return cookies.at(-1) ?? "";
  };
  const historyHas = async (url) => ((await b.handleDo({ op: "history", q: String(port) })).visits || []).some((v) => v.url === url);
  ok(await wait(() => historyHas(at("/"))), "an opened page goes into the history");
  await b.handleDo({ op: "go", url: at("/setn") });
  await wait(() => got.includes("/setn"));
  ok((await cookieAt(at("/c"))).includes("n=1"), "a normal tab keeps the cookies a site set");
  w.text = "";
  const n0 = got.length;
  await b.handleDo({ op: "tab-new", private: true, url: at("/setp") });
  ok(await wait(() => w.events("tabs").some((e) => e.tabs.some((t) => t.active && t.private))), "a private tab opens, marked private");
  await wait(() => got.slice(n0).includes("/setp"));
  const inPrivate = await cookieAt(at("/c"));
  ok(inPrivate.includes("p=1") && !inPrivate.includes("n=1"), "a private tab does not see the normal cookies, only its own", inPrivate);
  await sleep(1500);
  ok(!(await historyHas(at("/setp"))), "a page opened in a private tab is not in the history");
  const privId = w
    .events("tabs")
    .at(-1)
    .tabs.find((t) => t.private)?.id;
  w.text = "";
  await b.handleDo({ op: "tab-close", id: privId });
  await wait(() => w.events("tabs").some((e) => !e.tabs.some((t) => t.private) && e.tabs.some((t) => t.active)));
  const back = await cookieAt(at("/c"));
  ok(back.includes("n=1") && !back.includes("p=1"), "the normal tab never got the private cookie", back);
  w.text = "";
  // Two asked for at once: both private, in one context.
  await Promise.all([b.handleDo({ op: "tab-new", private: true }), b.handleDo({ op: "tab-new", private: true })]);
  await sleep(300);
  const twoPriv = w.events("tabs").at(-1).tabs;
  ok(
    twoPriv.length === 3 && twoPriv.filter((t) => t.private).length === 2,
    "two private tabs asked for at once are both private",
    JSON.stringify(twoPriv),
  );
  const fresh = await cookieAt(at("/c"));
  ok(!fresh.includes("p=1") && !fresh.includes("n=1"), "after the last private tab closed, a new one starts empty", fresh);
  w.text = "";
  for (const t of twoPriv.filter((x) => x.private)) await b.handleDo({ op: "tab-close", id: t.id });
  await sleep(100); // the tab list goes out 50 ms after a change
  const left1 = w.events("tabs").at(-1).tabs;
  ok(
    left1.length === 1 && !left1[0].private && left1[0].active,
    "two tabs closed one right after the other both close (each close answers once its tab is gone)",
    JSON.stringify(left1.map((t) => [t.url, t.private])),
  );
  await sleep(1200); // the history is saved a second after a change
  const histFile = join(KEYS, "browser", "history.json");
  ok(existsSync(histFile), "the history is kept in the key folder, beside the profile");
  ok((statSync(histFile).mode & 0o777) === 0o600, "and only its owner can read it (mode 600)");
  ok(!JSON.parse(readFileSync(histFile, "utf8")).some((v) => !/^https?:/.test(v.url)), "only web pages go into it (no blank page)");
  const one = (await b.handleDo({ op: "history", q: "/setn" })).visits[0];
  ok(
    one && (await b.handleDo({ op: "history-remove", id: one.id })).ok && !(await historyHas(at("/setn"))) && (await historyHas(at("/"))),
    "one page can be removed from it, and only that one",
  );
  ok(!JSON.parse(readFileSync(histFile, "utf8")).some((v) => v.url === at("/setn")), "and the removal is written at once");
  ok((await b.handleDo({ op: "go", url: "file:///etc/hostname" })).error === "browser.badAddress", "a file address is refused");
  ok(
    (await b.handleDo({ op: "history-clear" })).ok && (await b.handleDo({ op: "history" })).visits.length === 0,
    "the history can be cleared",
  );
  ok(existsSync(join(KEYS, "browser", "wipe-history")), "the browser's own copy goes when it stops: noted on disk, not only in memory");
  // Two tabs for the restart: the first is on screen.
  w.text = "";
  await b.handleDo({ op: "go", url: at("/") });
  await wait(() => w.events("tabs").some((e) => e.tabs.some((t) => t.active && t.url === at("/"))));
  await b.handleDo({ op: "tab-new", url: at("/two") });
  await wait(() => w.events("tabs").some((e) => e.tabs.length === 2 && e.tabs.some((t) => t.url === at("/two"))));
  const keepId = w
    .events("tabs")
    .at(-1)
    .tabs.find((t) => t.url === at("/")).id;
  await b.handleDo({ op: "tab-switch", id: keepId });
  await wait(() => w.events("tabs").some((e) => e.tabs.find((t) => t.active)?.id === keepId));
  await sleep(300);

  // ── idle close, and every process goes ──
  const all = tree(b.pid());
  process.env.PAI_BROWSER_IDLE_MS = "1500";
  w.close();
  ok(await wait(() => !b.running(), 10000), "with no window, the browser closes after PAI_BROWSER_IDLE_MS");
  ok(await wait(() => all.every((p) => !alive(p)), 5000), "and every process it started is gone", all.filter(alive).join(","));
  ok(!existsSync(join(profile, "Default", "History")), "clearing the history also removed the browser's own, once it stopped");

  ok(!existsSync(join(KEYS, "browser", "wipe-history")), "and the note is gone");
  const cookieFile = join(KEYS, "browser", "session-cookies.json");
  ok(
    existsSync(cookieFile) && (statSync(cookieFile).mode & 0o777) === 0o600,
    "the session cookies were kept, readable only by the owner (mode 600)",
  );

  // ── a restart: the tabs come back in their order, with the one that was on screen, and no extra tab ──
  const sinceRestart = got.length;
  const w2 = viewer();
  b.handleStream(w2.req, w2.res);
  ok(await wait(() => w2.events("state").some((s) => s.status === "ready"), 20000), "it starts again", JSON.stringify(w2.events("state")));
  await sleep(1500);
  const after = w2.events("tabs").at(-1)?.tabs || [];
  ok(
    JSON.stringify(after.map((t) => t.url)) === JSON.stringify([at("/"), at("/two")]) && after[0].active,
    "the tabs come back in their order, the same one on screen, and no blank tab",
    JSON.stringify(after.map((t) => [t.url, t.active])),
  );
  ok(
    got.slice(sinceRestart).includes("/two") && !agents.get("/two").includes("Headless"),
    "a tab that comes back loads as plain Chrome from its first request",
    agents.get("/two"),
  );
  // n=1 was set without an expiry (a cookie for as long as the browser runs): it is still there after the close.
  const kept = cookies.length;
  await b.handleDo({ op: "go", url: at("/c") });
  await wait(() => cookies.length > kept);
  ok(
    (cookies.at(-1) || "").includes("n=1") && !(cookies.at(-1) || "").includes("p=1"),
    "a session cookie is kept across the browser closing (a private tab's is not)",
    cookies.at(-1),
  );
  w2.close();
  b.stop();
  await wait(() => !b.running(), 8000);

  // ── a browser left from before (an orchestrator that died a moment ago) holds the profile: it is ended ──
  const leftTmp = mkdtempSync(join(tmpdir(), "pai-left-"));
  left = spawn(
    bin,
    [`--user-data-dir=${profile}`, "--headless=new", "--no-first-run", "--disable-breakpad", "--password-store=basic", "about:blank"],
    { env: browserEnv(join(KEYS, "browser"), leftTmp), detached: true, stdio: "ignore" },
  );
  await wait(() => existsSync(join(profile, "SingletonLock")), 10000);
  const leftPids = tree(left.pid);
  const w3 = viewer();
  b.handleStream(w3.req, w3.res);
  ok(
    await wait(() => w3.events("state").some((s) => s.status === "ready"), 20000),
    "a browser left holding the profile does not stop the next start",
    JSON.stringify(w3.events("state")),
  );
  ok(await wait(() => leftPids.slice(1).every((p) => !alive(p)), 5000), "the leftover browser was ended");
  rmSync(leftTmp, { recursive: true, force: true });
  w3.close();
  b.stop();
  await wait(() => !b.running(), 8000);

  // ── a lock left by a browser that was killed on a machine of another name (a container made again, #229) ──
  rmSync(join(profile, "SingletonLock"), { force: true });
  symlinkSync("another-host-4242", join(profile, "SingletonLock"));
  const w4 = viewer();
  b.handleStream(w4.req, w4.res);
  ok(
    (await wait(() => w4.events("state").some((s) => s.status === "ready" || s.status === "error"), 20000)) &&
      w4.events("state").some((s) => s.status === "ready"),
    "a stale lock that names another host does not stop the next start",
    JSON.stringify(w4.events("state")),
  );
  w4.close();
  b.stop();
  await wait(() => !b.running(), 8000);
} finally {
  b.stop();
  site.close();
  if (left?.pid)
    try {
      process.kill(-left.pid, "SIGKILL"); // its whole process group (spawned detached)
    } catch {
      /* already ended by the start it stood in the way of */
    }
}

// ── a browser that cannot start: reported once, and what it started is ended with it ──
const fake = mkdtempSync(join(tmpdir(), "pai-fake-"));
const childFile = join(fake, "child");
writeFileSync(
  join(fake, "browser"),
  `#!/bin/sh\n[ "$1" = --version ] && { echo "Fake 150.0.1.2"; exit 0; }\nsleep 300 &\necho $! > ${childFile}\nexit 1\n`,
);
chmodSync(join(fake, "browser"), 0o755);
process.env.PAI_BROWSER_PATH = join(fake, "browser");
const bad = createBrowser({ tx: (k) => k });
const wb = viewer();
bad.handleStream(wb.req, wb.res);
await sleep(3000);
const states = wb.events("state").map((s) => s.status);
ok(
  states.includes("error") && !states.includes("closed"),
  "a browser that cannot start is reported as an error, not as closed",
  states.join(","),
);
const child = Number(read(childFile).trim());
ok(child > 0 && !alive(child), "and the process it started is ended with it (its whole process group)", String(child));
if (child && alive(child)) process.kill(child, "SIGKILL");
wb.close();
delete process.env.PAI_BROWSER_PATH;
rmSync(fake, { recursive: true, force: true });
cleanupTestDirs();

console.log(`\n${pass}/${total} passed`);
process.exit(pass === total ? 0 : 1);
