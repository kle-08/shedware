// The built-in browser (browser/browser.ts, issue #137), the parts that need no browser: which browser is picked,
// what an address-bar entry opens, which input events pass and how they are bounded, the history list, and the
// environment the browser is given. A real browser is driven by browser-live-test (the --local set).
import "./test-env.mjs"; // FIRST: throwaway folders + the write guard
import {
  BROWSER_CANDIDATES,
  HISTORY_MAX,
  addVisit,
  browserEnv,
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
const wheel = toCommand({ t: "wheel", x: -5, y: 20, dx: 1e9, dy: -1e9, modifiers: 99 });
ok(
  wheel?.params.type === "mouseWheel" &&
    wheel.params.x === 0 &&
    wheel.params.deltaX === 5000 &&
    wheel.params.deltaY === -5000 &&
    wheel.params.modifiers === 15,
  "a wheel event is bounded (position, distance, modifiers)",
);
const big = toCommand({ t: "key", type: "down", key: "x".repeat(99), code: "y".repeat(99), keyCode: 9999, text: "z".repeat(99) });
ok(
  big?.params.key.length === 32 &&
    big.params.code.length === 32 &&
    big.params.windowsVirtualKeyCode === 255 &&
    big.params.text.length === 8,
  "a key event is bounded (key, code, key code, text)",
);
ok(toCommand({ t: "key", type: "press", key: "a" }) === null, "a key event other than down or up is dropped");
ok(
  toCommand({ t: "text", text: "x".repeat(9000) })?.params.text.length === 5000 && toCommand({ t: "text", text: "" }) === null,
  "text is bounded, and empty text is dropped",
);
ok(toCommand({ t: "mouse", type: "mouseMoved", x: NaN, y: Infinity, buttons: 99 })?.params.x === 0, "a number that is not one becomes 0");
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
let many = [];
for (let i = 0; i < HISTORY_MAX + 5; i++) many = addVisit(many, "https://x.example/" + i, "", i);
ok(many.length === HISTORY_MAX && many[0].url.endsWith("/" + (HISTORY_MAX + 4)), "the history keeps only the newest pages");

// ── the browser's environment ──
const env = browserEnv("/k/browser", {
  PATH: "/usr/bin",
  HOME: "/home/x",
  LC_ALL: "en_US.UTF-8",
  ANTHROPIC_API_KEY: "sk-secret",
  CLAUDE_CODE_OAUTH_TOKEN: "tok",
  OPENAI_API_KEY: "sk-2",
  PAI_AUTH: "off",
  https_proxy: "http://proxy:3128",
});
ok(
  env.PATH === "/usr/bin" && env.HOME === "/home/x" && env.LC_ALL === "en_US.UTF-8" && env.https_proxy === "http://proxy:3128",
  "the browser gets what it needs to run, its locale and the proxy",
);
ok(
  !("ANTHROPIC_API_KEY" in env) && !("CLAUDE_CODE_OAUTH_TOKEN" in env) && !("OPENAI_API_KEY" in env) && !("PAI_AUTH" in env),
  "and no key, token or setting of the orchestrator's",
);
ok(
  env.XDG_CONFIG_HOME === "/k/browser/config" && env.XDG_CACHE_HOME === "/k/browser/cache",
  "its configuration and cache folders are in its own folder",
);

console.log(`\n${pass}/${total} passed`);
process.exit(pass === total ? 0 : 1);
