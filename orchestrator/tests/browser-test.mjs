// The built-in browser (browser/browser.ts, issue #137). The pure parts always: which browser is picked, what an
// address-bar entry opens, which input events pass and how they are bounded. Then, when a Chromium-based
// browser is installed, a real one: it starts on a throwaway profile, streams frames at the window's size,
// takes a click and typed Vietnamese text, opens and closes a tab, hands a page's dialog to the window, and
// stops. That half is skipped (and says so) on a machine with no browser, such as CI.
import "./test-env.mjs"; // FIRST: throwaway folders + the write guard
import { EventEmitter } from "node:events";
import { createServer } from "node:http";
import { existsSync } from "node:fs";
import { join } from "node:path";
import {
  BROWSER_CANDIDATES,
  HISTORY_MAX,
  addVisit,
  createBrowser,
  findBrowser,
  searchVisits,
  toAddress,
  toCommand,
} from "../browser/browser.ts";

let pass = 0,
  total = 0;
const ok = (cond, name, extra = "") => {
  total++;
  if (cond) pass++;
  console.log(`${cond ? "ok  " : "FAIL"}  ${name}${cond || !extra ? "" : "  — " + extra}`);
};

// ── which browser ──
const have = (list) => (p) => list.includes(p);
ok(
  findBrowser("", have(["/usr/bin/google-chrome", "/usr/bin/brave-browser"])) === "/usr/bin/brave-browser",
  "Brave is preferred over Chrome",
);
ok(findBrowser("", have(["/usr/bin/chromium", "/usr/bin/google-chrome"])) === "/usr/bin/google-chrome", "Chrome over Chromium");
ok(findBrowser("", have([])) === null, "none installed: null");
ok(findBrowser("/opt/x/browser", have(["/opt/x/browser", "/usr/bin/brave-browser"])) === "/opt/x/browser", "PAI_BROWSER_PATH wins");
ok(
  findBrowser("/opt/missing", have(["/usr/bin/brave-browser"])) === null,
  "a PAI_BROWSER_PATH that is not there is not replaced by a guess",
);
ok(!BROWSER_CANDIDATES.some((p) => /firefox/i.test(p)), "no Firefox (it does not speak the same control protocol)");

// ── the address bar ──
ok(toAddress("https://example.com/a?b=1") === "https://example.com/a?b=1", "a web address opens as it is");
ok(toAddress("example.com") === "https://example.com/", "a host name gets https");
ok(toAddress("vnexpress.net/thoi-su") === "https://vnexpress.net/thoi-su", "a host name with a path");
ok(toAddress("localhost:3000") === "http://localhost:3000/", "localhost gets http");
ok(
  toAddress("thời tiết hà nội").startsWith("https://www.google.com/search?q=") && toAddress("thời tiết hà nội").includes("th%E1%BB%9Di"),
  "words are a search",
);
ok(toAddress("file:///etc/passwd") === null, "file: is refused");
ok(toAddress("javascript:alert(1)") === null, "javascript: is refused");
ok(toAddress("chrome://settings") === null, "chrome: is refused");
ok(toAddress("about:blank") === "about:blank" && toAddress("  ") === null, "about:blank opens; nothing typed opens nothing");

// ── input events ──
const click = toCommand({ t: "mouse", type: "mousePressed", x: 50, y: 99999, button: "left", buttons: 1, clickCount: 9, extra: "x" });
ok(
  click?.method === "Input.dispatchMouseEvent" && click.params.y === 10000 && click.params.clickCount === 3 && !("extra" in click.params),
  "a mouse event passes with its numbers bounded and nothing else of it",
);
ok(toCommand({ t: "mouse", type: "mouseDragged", x: 1, y: 1 }) === null, "an unknown mouse type is dropped");
ok(toCommand({ t: "mouse", type: "mouseMoved", button: "evil" })?.params.button === "none", "an unknown button is none");
const enter = toCommand({ t: "key", type: "down", key: "Enter", code: "Enter", keyCode: 13 });
ok(enter?.params.type === "keyDown" && enter.params.text === "\r", "Enter types a line break");
const bs = toCommand({ t: "key", type: "down", key: "Backspace", code: "Backspace", keyCode: 8 });
ok(bs?.params.type === "rawKeyDown" && !("text" in bs.params), "Backspace only presses");
const ctrlA = toCommand({ t: "key", type: "down", key: "a", code: "KeyA", keyCode: 65, text: "a", modifiers: 2 });
ok(
  ctrlA?.params.type === "rawKeyDown" && !("text" in ctrlA.params) && ctrlA.params.modifiers === 2,
  "with Ctrl held, a letter is a shortcut, not text",
);
ok(toCommand({ t: "text", text: "Tiếng Việt" })?.params.text === "Tiếng Việt", "finished text is inserted as it is");
ok(toCommand({ t: "eval", code: "1" }) === null && toCommand(null) === null && toCommand("x") === null, "anything else is dropped");

// ── the history list ──
let h = [];
h = addVisit(h, "https://a.example/", "Alpha news", 1);
h = addVisit(h, "https://b.example/x", "Beta shop", 2);
h = addVisit(h, "https://b.example/x", "Beta shop, cart", 3);
ok(
  h.length === 2 && h[0].url === "https://b.example/x" && h[0].title === "Beta shop, cart" && h[0].at === 3,
  "opening the newest page again refreshes it instead of adding it twice",
);
ok(h[0].id !== h[1].id, "each visit has its own id");
ok(
  searchVisits(h, "beta CART", 10).length === 1 && searchVisits(h, "example", 10).length === 2 && searchVisits(h, "", 1).length === 1,
  "search matches every word in the address or title, any case, up to the limit",
);
let big = [];
for (let i = 0; i < HISTORY_MAX + 5; i++) big = addVisit(big, "https://x.example/" + i, "", i);
ok(big.length === HISTORY_MAX && big[0].url.endsWith("/" + (HISTORY_MAX + 4)), "the history keeps only the newest pages");

// ── a real browser ──
const bin = findBrowser();
if (!bin) {
  console.log("skip  no Chromium-based browser on this machine: the live half did not run");
} else {
  const got = [];
  const page = `<!doctype html><meta charset="utf-8"><body style="margin:0">
<input id="i" style="position:absolute;left:10px;top:10px;width:300px;height:40px;font-size:20px">
<script>i.addEventListener("keydown",e=>{if(e.key==="Enter")fetch("/enter?v="+encodeURIComponent(i.value))});
i.addEventListener("focus",()=>fetch("/focus"));fetch("/ua?u="+encodeURIComponent(navigator.userAgent));</script>`;
  const agents = [];
  const cookies = [];
  const site = createServer((req, res) => {
    got.push(req.url);
    agents.push(String(req.headers["user-agent"] || ""));
    if (req.url === "/c") cookies.push(String(req.headers.cookie || ""));
    res.writeHead(200, {
      "content-type": "text/html; charset=utf-8",
      ...(req.url === "/setn" ? { "set-cookie": "n=1; Path=/" } : req.url === "/setp" ? { "set-cookie": "p=1; Path=/" } : {}),
    });
    res.end(req.url === "/alert" ? `<script>alert("xin chao")</script>` : req.url === "/" ? page : "");
  });
  await new Promise((r) => site.listen(0, "127.0.0.1", r));
  const port = site.address().port;
  const b = createBrowser({ tx: (k) => k });
  const req = new EventEmitter();
  let stream = "";
  const res = { writeHead: () => {}, write: (s) => ((stream += s), true), once: () => {} };
  const wait = async (cond, ms = 15000) => {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      if (cond()) return true;
      await new Promise((r) => setTimeout(r, 50));
    }
    return false;
  };
  const events = (name) =>
    stream
      .split("\n\n")
      .filter((x) => x.startsWith(`event: ${name}\n`))
      .map((x) => JSON.parse(x.slice(x.indexOf("data: ") + 6)));
  b.handleStream(req, res);
  ok(
    await wait(() => events("state").some((s) => s.status === "ready")),
    `the browser starts (${bin.split("/").pop()})`,
    JSON.stringify(events("state")),
  );
  ok((await b.handleDo({ op: "view", width: 800, height: 600, scale: 1 })).ok, "the window's size is applied");
  ok((await b.handleDo({ op: "go", url: `127.0.0.1:${port}` })).ok && (await wait(() => got.includes("/"))), "an address opens the page");
  ok(
    (await wait(() => got.some((u) => u.startsWith("/ua?")))) &&
      !decodeURIComponent(got.find((u) => u.startsWith("/ua?"))).includes("Headless") &&
      agents.length > 0 &&
      agents.every((a) => a.includes("Chrome/") && !a.includes("Headless")),
    "the page and its requests see a plain Chrome, not HeadlessChrome",
    agents[0],
  );
  // The page is on screen once its address is in the tab list and a frame has come after that.
  await wait(() => events("tabs").some((e) => e.tabs.some((t) => t.active && t.url.includes(String(port)))));
  // (Not cleared first: a still page sends no frame once it is drawn, and it may be drawn already.)
  ok(
    await wait(() => events("frame").some((f) => f.w === 800 && f.h === 600 && f.d.length > 100)),
    "frames arrive at the window's size",
    JSON.stringify(
      events("frame")
        .slice(0, 3)
        .map((f) => [f.w, f.h, f.d.length]),
    ),
  );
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
    "typed keys, composed Vietnamese text and Backspace arrive in order",
    got.filter((u) => u.startsWith("/enter")).join(" "),
  );
  stream = "";
  ok(
    (await b.handleDo({ op: "tab-new" })).ok && (await wait(() => events("tabs").some((e) => e.tabs.length === 2))),
    "a new tab opens and is listed",
  );
  const second = events("tabs")
    .at(-1)
    .tabs.find((t) => t.active);
  ok(!!second && (await b.handleDo({ op: "tab-close", id: second.id })).ok, "the tab closes");
  ok(await wait(() => events("tabs").some((e) => e.tabs.length === 1 && e.tabs[0].active)), "the first tab is back on screen");
  stream = "";
  await b.handleDo({ op: "go", url: `http://127.0.0.1:${port}/alert` });
  ok(await wait(() => events("dialog").some((d) => d && d.message === "xin chao")), "a page's dialog is handed to the window");
  ok((await b.handleDo({ op: "dialog", accept: true })).ok, "and answered from it");
  const at = (path) => `http://127.0.0.1:${port}${path}`;
  const cookieAt = async (tabUrl) => {
    const n = cookies.length;
    await b.handleDo({ op: "go", url: tabUrl });
    await wait(() => cookies.length > n);
    return cookies.at(-1) ?? "";
  };
  const historyHas = async (url) => ((await b.handleDo({ op: "history", q: String(port) })).visits || []).some((v) => v.url === url);
  ok(await wait(() => historyHas(at("/"))), "an opened page goes into the history");
  await b.handleDo({ op: "go", url: at("/setn") });
  await wait(() => got.includes("/setn"));
  ok((await cookieAt(at("/c"))).includes("n=1"), "a normal tab keeps the cookies a site set");
  stream = "";
  const n0 = got.length;
  await b.handleDo({ op: "tab-new", private: true, url: at("/setp") });
  ok(await wait(() => events("tabs").some((e) => e.tabs.some((t) => t.active && t.private))), "a private tab opens, marked private");
  await wait(() => got.slice(n0).includes("/setp"));
  const inPrivate = await cookieAt(at("/c"));
  ok(inPrivate.includes("p=1") && !inPrivate.includes("n=1"), "a private tab does not see the normal cookies, only its own", inPrivate);
  await new Promise((r) => setTimeout(r, 1500));
  ok(!(await historyHas(at("/setp"))), "a page opened in a private tab is not in the history");
  const privId = events("tabs")
    .at(-1)
    .tabs.find((t) => t.private)?.id;
  stream = "";
  await b.handleDo({ op: "tab-close", id: privId });
  await wait(() => events("tabs").some((e) => !e.tabs.some((t) => t.private) && e.tabs.some((t) => t.active)));
  const back = await cookieAt(at("/c"));
  ok(back.includes("n=1") && !back.includes("p=1"), "the normal tab never got the private cookie", back);
  stream = "";
  await b.handleDo({ op: "tab-new", private: true });
  await wait(() => events("tabs").some((e) => e.tabs.some((t) => t.private)));
  const fresh = await cookieAt(at("/c"));
  ok(!fresh.includes("p=1") && !fresh.includes("n=1"), "after the last private tab closed, a new one starts empty", fresh);
  await new Promise((r) => setTimeout(r, 1200)); // the history is saved a second after a change
  const file = join(process.env.PAI_KEY_DIR, "browser", "history.json");
  ok(existsSync(file), "the history is kept in the key folder, beside the profile");
  ok(
    (await b.handleDo({ op: "history-clear" })).ok && (await b.handleDo({ op: "history" })).visits.length === 0,
    "the history can be cleared",
  );
  ok(
    (await b.handleDo({ op: "go", url: "file:///etc/hostname" })).error === "browser.badAddress",
    "a file address is refused by the window too",
  );
  req.emit("close");
  b.stop();
  ok(await wait(() => !b.running(), 8000), "it stops");
  ok(
    !existsSync(join(process.env.PAI_KEY_DIR, "browser", "owner", "Default", "History")),
    "clearing the history also removes the browser's own, once it has stopped",
  );
  site.close();
}

console.log(`\n${pass}/${total} passed`);
process.exit(pass === total ? 0 : 1);
