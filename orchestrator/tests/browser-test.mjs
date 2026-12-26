// The built-in browser (browser/browser.ts, issue #137). The pure parts always: which browser is picked, what an
// address-bar entry opens, which input events pass and how they are bounded. Then, when a Chromium-based
// browser is installed, a real one: it starts on a throwaway profile, streams frames at the window's size,
// takes a click and typed Vietnamese text, opens and closes a tab, hands a page's dialog to the window, and
// stops. That half is skipped (and says so) on a machine with no browser, such as CI.
import "./test-env.mjs"; // FIRST: throwaway folders + the write guard
import { EventEmitter } from "node:events";
import { createServer } from "node:http";
import { BROWSER_CANDIDATES, createBrowser, findBrowser, toAddress, toCommand } from "../browser/browser.ts";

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
  const site = createServer((req, res) => {
    got.push(req.url);
    agents.push(String(req.headers["user-agent"] || ""));
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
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
  stream = "";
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
  ok(
    (await b.handleDo({ op: "go", url: "file:///etc/hostname" })).error === "browser.badAddress",
    "a file address is refused by the window too",
  );
  req.emit("close");
  b.stop();
  ok(await wait(() => !b.running(), 8000), "it stops");
  site.close();
}

console.log(`\n${pass}/${total} passed`);
process.exit(pass === total ? 0 : 1);
