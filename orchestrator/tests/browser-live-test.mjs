// The built-in browser (browser/browser.ts, issue #137) with a real Chromium-based browser, on a throwaway
// profile (test-env's key folder). What the docs and the security-claims rows promise, each checked here:
// nothing is driven while no window is open; the browser is driven over a pipe and listens on no port; it holds
// none of the orchestrator's secrets; its profile is in the key folder, mode 700; frames come at the window's
// size and density; a stalled window does not slow another; clicks, keys, composed text; tabs, popups and their
// user agent; dialogs, also for a window that opens later; history and private tabs; idle close; a restart adds
// no tab; a browser that cannot start is reported once, not started again and again. In the --local set:
// it needs a browser on this machine and takes about half a minute. Skips (and says so) without one.
import "./test-env.mjs"; // FIRST: throwaway folders + the write guard
import { EventEmitter } from "node:events";
import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { existsSync, readFileSync, readdirSync, readlinkSync, statSync } from "node:fs";
import { join } from "node:path";
import { createBrowser, findBrowser } from "../browser/browser.ts";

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
const cookies = [];
const PAGE = `<!doctype html><meta charset="utf-8"><title>T</title><body style="margin:0">
<input id="i" style="position:absolute;left:10px;top:10px;width:300px;height:40px;font-size:20px">
<a id="pop" href="/popup" target="_blank" style="position:absolute;left:10px;top:80px;width:200px;height:40px;display:block">popup</a>
<script>i.addEventListener("keydown",e=>{if(e.key==="Enter")fetch("/enter?v="+encodeURIComponent(i.value))});
i.addEventListener("focus",()=>fetch("/focus"));fetch("/ua?u="+encodeURIComponent(navigator.userAgent));</script>`;
const ANIM = `<!doctype html><body><div id="d" style="font-size:60px"></div>
<script>let n=0;(function f(){d.textContent=n++;requestAnimationFrame(f)})()</script>`;
const site = createServer((req, res) => {
  const path = req.url.split("?")[0];
  got.push(req.url);
  agents.set(path, String(req.headers["user-agent"] || ""));
  if (path === "/c") cookies.push(String(req.headers.cookie || ""));
  res.writeHead(200, {
    "content-type": "text/html; charset=utf-8",
    ...(path === "/setn" ? { "set-cookie": "n=1; Path=/" } : path === "/setp" ? { "set-cookie": "p=1; Path=/" } : {}),
  });
  res.end(
    path === "/alert"
      ? `<script>alert("xin chao")</script>`
      : path === "/"
        ? PAGE
        : path === "/anim"
          ? ANIM
          : path === "/popup"
            ? `<script>fetch("/popua?u="+encodeURIComponent(navigator.userAgent))</script>`
            : "",
  );
});
await new Promise((r) => site.listen(0, "127.0.0.1", r));
const port = site.address().port;
const at = (path) => `http://127.0.0.1:${port}${path}`;

// ── a window (a fake response the stream writes to) ──
const viewer = ({ stalled = false } = {}) => {
  const v = { req: new EventEmitter(), text: "", frames: 0 };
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
try {
  // ── nothing without a window ──
  ok(
    (await b.handleDo({ op: "go", url: at("/") })).error === "browser.noWindow" &&
      b.handleInput({ events: [{ t: "text", text: "x" }] }).error === "browser.noWindow" &&
      (await b.handleDo({ op: "history" })).error === "browser.noWindow",
    "with no window open, buttons, input and the history are refused",
  );
  ok(!b.running(), "and the browser is not started by them");

  const w = viewer();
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
    await wait(() => w.events("tabs").some((e) => e.tabs.length === 2 && e.tabs.find((t) => t.active)?.url.endsWith("/popup"))),
    "and comes on screen",
  );
  const popId = w
    .events("tabs")
    .at(-1)
    .tabs.find((t) => t.active).id;
  const firstId = w
    .events("tabs")
    .at(-1)
    .tabs.find((t) => !t.active).id;
  w.text = "";
  await b.handleDo({ op: "tab-close", id: popId });
  ok(
    await wait(() => w.events("tabs").some((e) => e.tabs.length === 1 && e.tabs[0].active && e.tabs[0].id === firstId)),
    "closing it goes back to the tab that opened it",
  );

  // ── a stalled window does not slow another ──
  await b.handleDo({ op: "go", url: at("/anim") });
  await wait(() => got.includes("/anim"));
  const stuck = viewer({ stalled: true });
  b.handleStream(stuck.req, stuck.res);
  await sleep(1000);
  const before = w.frames;
  await sleep(2000);
  const fps = (w.frames - before) / 2;
  ok(fps >= 5, `a window that stopped reading does not slow the others down (${fps} frames/s)`);
  ok(stuck.frames <= 2, "and it is not sent a backlog", String(stuck.frames));
  stuck.close();

  // ── dialogs ──
  w.text = "";
  await b.handleDo({ op: "go", url: at("/alert") });
  ok(await wait(() => w.events("dialog").some((d) => d && d.message === "xin chao")), "a page's dialog is handed to the window");
  const late = viewer();
  b.handleStream(late.req, late.res);
  ok(await wait(() => late.events("dialog").some((d) => d && d.message === "xin chao")), "a window that opens later is shown it too");
  late.close();
  ok((await b.handleDo({ op: "dialog", accept: true })).ok, "it is answered from the window");
  ok(await wait(() => w.events("dialog").at(-1) === null), "and goes away");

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
  await b.handleDo({ op: "tab-new", private: true });
  await wait(() => w.events("tabs").some((e) => e.tabs.some((t) => t.private && t.active)));
  const fresh = await cookieAt(at("/c"));
  ok(!fresh.includes("p=1") && !fresh.includes("n=1"), "after the last private tab closed, a new one starts empty", fresh);
  const priv2 = w
    .events("tabs")
    .at(-1)
    .tabs.find((t) => t.private)?.id;
  await b.handleDo({ op: "tab-close", id: priv2 });
  await sleep(1200); // the history is saved a second after a change
  ok(existsSync(join(KEYS, "browser", "history.json")), "the history is kept in the key folder, beside the profile");
  ok((await b.handleDo({ op: "go", url: "file:///etc/hostname" })).error === "browser.badAddress", "a file address is refused");
  ok(
    (await b.handleDo({ op: "history-clear" })).ok && (await b.handleDo({ op: "history" })).visits.length === 0,
    "the history can be cleared",
  );
  await b.handleDo({ op: "go", url: at("/") });
  await wait(() => w.events("tabs").some((e) => e.tabs.some((t) => t.active && t.url === at("/"))));
  const tabsBefore = w.events("tabs").at(-1).tabs.length;

  // ── idle close, and every process goes ──
  const all = tree(b.pid());
  process.env.PAI_BROWSER_IDLE_MS = "1500";
  w.close();
  ok(await wait(() => !b.running(), 10000), "with no window, the browser closes after PAI_BROWSER_IDLE_MS");
  ok(await wait(() => all.every((p) => !alive(p)), 5000), "and every process it started is gone", all.filter(alive).join(","));
  ok(!existsSync(join(profile, "Default", "History")), "clearing the history also removed the browser's own, once it stopped");

  // ── a browser left from before (an orchestrator that died a moment ago) holds the profile: it is ended ──
  const left = spawn(bin, [`--user-data-dir=${profile}`, "--headless=new", "--no-first-run", "about:blank"], {
    detached: true,
    stdio: "ignore",
  });
  await wait(() => existsSync(join(profile, "SingletonLock")), 10000);
  const leftPids = tree(left.pid);

  // ── a restart adds no tab ──
  const w2 = viewer();
  b.handleStream(w2.req, w2.res);
  ok(
    await wait(() => w2.events("state").some((s) => s.status === "ready"), 20000),
    "a browser left holding the profile does not stop the next start",
    JSON.stringify(w2.events("state")),
  );
  ok(await wait(() => leftPids.slice(1).every((p) => !alive(p)), 5000), "the leftover browser was ended");
  await sleep(1500);
  const after = w2.events("tabs").at(-1)?.tabs || [];
  ok(
    after.length <= tabsBefore && after.filter((t) => t.url === "about:blank").length <= 1,
    "a restart brings no extra blank tab",
    JSON.stringify(after.map((t) => t.url)),
  );
  w2.close();
  b.stop();
  await wait(() => !b.running(), 8000);
} finally {
  b.stop();
  site.close();
}

// ── a browser that cannot start ──
process.env.PAI_BROWSER_PATH = "/bin/false";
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
wb.close();
delete process.env.PAI_BROWSER_PATH;

console.log(`\n${pass}/${total} passed`);
process.exit(pass === total ? 0 : 1);
