// The built-in browser (browser/browser.ts, issue #137), the parts that need no browser: which browser is picked,
// what an address-bar entry opens, which input events pass and how they are bounded, the history list, and the
// environment the browser is given. A real browser is driven by browser-live-test (the --local set).
import "./test-env.mjs"; // FIRST: throwaway folders + the write guard
import {
  BROWSER_CANDIDATES,
  FRAMES_AHEAD,
  SEEN_WAIT_MS,
  paceAllows,
  paceSeen,
  HISTORY_MAX,
  MAX_TIMER_MS,
  TITLE_MAX,
  URL_MAX,
  addVisit,
  browserEnv,
  chromeUserAgent,
  clientHints,
  cursorKind,
  findBrowser,
  greaseBrands,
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
ok(
  [
    "data:text/html,<b>x</b>",
    "view-source:https://a.example/",
    "brave://settings",
    "FILE:///etc/passwd",
    "JavaScript:alert(1)",
    "blob:https://a.example/x",
  ].every((a) => toAddress(a) === null),
  "only http and https open: every other scheme is refused, in any case (an allowlist, not a blocklist)",
);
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
ok(searchVisits(h, "alpha cart", 10).length === 0, "words found only in different pages match none");
const long = addVisit(h, "https://a.example/?" + "x".repeat(URL_MAX), "T".repeat(5000), 9);
ok(long === h, "a page whose address is longer than URL_MAX is not kept");
ok(addVisit(h, "https://c.example/", "T".repeat(5000), 9)[0].title.length === TITLE_MAX, "a title is cut to TITLE_MAX");

// ── the browser's environment ──
const env = browserEnv("/k/browser", "/tmp/pai-browser-x", {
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
  env.XDG_CONFIG_HOME === "/k/browser/config" && env.XDG_CACHE_HOME === "/k/browser/cache" && env.XDG_DATA_HOME === "/k/browser/data",
  "its configuration, cache and data folders are in its own folder (not ~/.local/share and its certificate store)",
);
ok(env.TMPDIR === "/tmp/pai-browser-x", "its temporary folder is the short one it is given (its socket path must stay short)");
ok(MAX_TIMER_MS === 2 ** 31 - 1, "the idle timer is capped where Node would fire it at once");

// ── user agent and client hints ──
ok(
  chromeUserAgent(150, "x64") === "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/150.0.0.0 Safari/537.36" &&
    chromeUserAgent(150, "arm64").includes("Linux aarch64"),
  "the user agent is a desktop Chrome's of the browser's version, for this machine's architecture",
);
// As Brave 150 sends them (seen on a real request): "Not;A=Brand";v="8", "Chromium";v="150", "Brave";v="150".
ok(
  greaseBrands(150, "Brave")
    .map((b) => `${b.brand}/${b.version}`)
    .join("|") === "Not;A=Brand/8|Chromium/150|Brave/150",
  "the brands are made as Chromium makes them (Brave 150, as seen on a real request)",
);
ok(
  greaseBrands(151, "Google Chrome")
    .map((b) => b.brand)
    .join("|") === "Not=A?Brand|Google Chrome|Chromium" && greaseBrands(151, null).length === 2,
  "and change with the version, in spelling and order",
);
const brave = clientHints("/usr/bin/brave-browser", "HeadlessChrome/150.0.7871.128", "x64", "6.8.0-38-generic");
ok(
  brave.brands.some((b) => b.brand === "Brave" && b.version === "150") &&
    brave.fullVersionList.find((b) => b.brand === "Chromium").version === "150.0.7871.128" &&
    brave.fullVersionList.find((b) => b.brand.startsWith("Not")).version === "8.0.0.0",
  "Brave's client hints name Brave, with the browser's own version",
);
ok(
  brave.platform === "Linux" && brave.architecture === "x86" && brave.platformVersion === "6.8.0" && brave.bitness === "64",
  "the platform, its version and architecture are this machine's",
);
ok(clientHints("/usr/bin/brave-browser", "HeadlessChrome/150.0.1.2", "arm64").architecture === "arm", "an arm machine says arm");
ok(
  clientHints("/usr/bin/google-chrome", "HeadlessChrome/150.0.1.2").brands.some((b) => b.brand === "Google Chrome"),
  "Chrome's name Google Chrome",
);
ok(!JSON.stringify(brave).includes("Headless"), "no client hint says headless");

// ── the page's mouse pointer ──
ok(cursorKind("pointer") === "pointer" && cursorKind("TEXT") === "text", "a pointer keyword is kept");
ok(cursorKind('url("hand.png") 4 4, pointer') === "pointer", "a custom pointer falls back to the keyword after it");
ok(
  cursorKind('url("hand.png")') === "default" && cursorKind("x; background:red") === "default" && cursorKind(undefined) === "default",
  "anything else is the default pointer",
);

// ── a window is sent no more frames than it has shown (FRAMES_AHEAD) ──
{
  const p = { sent: [], owed: false };
  const send = (n, at) => (paceAllows(p, at) ? (p.sent.push({ n, at }), true) : false);
  ok(FRAMES_AHEAD === 2 && send(1, 0) && send(2, 30), "two frames go out before any is reported as shown");
  ok(!send(3, 60) && !send(4, 90) && p.owed, "the next ones are held back, and the window is owed the newest");
  ok(paceSeen(p, 1) === true && !p.owed && send(5, 100), "when it reports the first as shown, the newest goes out");
  ok(!send(6, 110) && paceSeen(p, 5) === true && p.sent.length === 0, "a report of a later frame covers the earlier ones");
  ok(paceSeen(p, 5) === false, "a report with nothing held back sends nothing");
  ok(send(7, 200) && send(8, 210) && !send(9, 220), "(two more out, the third held)");
  ok(send(10, 210 + SEEN_WAIT_MS + 1), "a frame never reported is counted as lost after a second: the stream does not stop");
}

console.log(`\n${pass}/${total} passed`);
process.exit(pass === total ? 0 : 1);
