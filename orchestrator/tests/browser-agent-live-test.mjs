// The assistant's browser and the browser agent's tools (browser/browser.ts profile "master", browser/page-tools.ts,
// browser/mcp-http.ts; issue #137 step 2) with a real Chromium-based browser, on a throwaway key folder. What the
// docs and the security-claims rows promise, each checked here: the assistant's profile is its own, mode 700,
// with autofill and saved passwords off; the page is read as text with references that click and fill; a secret
// field (password, card, one-time code, also in a frame of the same site) is listed without its content, is
// covered in a screenshot and refuses typing; a payment frame of another site is named and its keys refused; the
// page cannot see the tools' world; a page's dialog is cancelled, not accepted; while the agent drives, the
// owner's window only watches; the size never follows a window; a download lands in the task's folder with its
// own name; a command of `run` has no network and cannot see the profile, yet drives the browser through the
// folder's socket. No model is called. In the --local set: it
// needs a browser on this machine. Skips (and says so) without one.
import { cleanupTestDirs } from "./test-env.mjs"; // FIRST: throwaway folders + the write guard
import { EventEmitter } from "node:events";
import { createServer } from "node:http";
import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { createBrowser, findBrowser } from "../browser/browser.ts";
import { createPageTools, PAGE_SCRIPT } from "../browser/page-tools.ts";
import { startMcpServer } from "../browser/mcp-http.ts";
import { openWorkspace } from "../browser/workspace.ts";
import { existsSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { paths } from "../config/paths.ts";

let pass = 0,
  total = 0;
const ok = (cond, name, extra = "") => {
  total++;
  if (cond) pass++;
  console.log(`${cond ? "ok  " : "FAIL"}  ${name}${cond || !extra ? "" : "  — " + extra}`);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

if (!findBrowser()) {
  console.log("skip  no Chromium-based browser on this machine: nothing ran");
  process.exit(0);
}

// Two origins of this machine: 127.0.0.1 serves the pages, localhost is "another site" for the frames.
const PAGE = `<!doctype html><html><head><title>Checkout</title></head><body>
<h1>Checkout</h1><p>Fill in your details.</p>
<form id=f onsubmit="event.preventDefault();document.getElementById('out').textContent='sent '+this.name.value+' '+this.size.value">
<label>Name <input name=name></label>
<label>Password <input type=password name=pw id=pw></label>
<label>Card number <input name=cc autocomplete="cc-number" id=cc></label>
<label>Code <input name=otp autocomplete="one-time-code"></label>
<select name=size aria-label=Size><option>S</option><option>M</option></select>
<label><input type=checkbox name=agree> Agree</label>
<button>Send</button></form>
<div id=out></div>
<div style="cursor:pointer" onclick="this.textContent='div clicked'">Open details</div>
<button onclick="document.getElementById('ans').textContent='confirm said '+confirm('Leave?')">Ask</button><div id=ans></div>
<iframe src="/inner" width=300 height=80 title="Same site frame"></iframe>
<iframe src="http://localhost:PORT/pay" allow="payment" width=300 height=80 title="Payment"></iframe>
<x-login></x-login>
<button onclick="document.getElementById('dlg').showModal()">Pay now</button>
<dialog id=dlg><label>Dialog card <input autocomplete="cc-number" value="5555444433331111"></label></dialog>
<script>document.getElementById('pw').value='hunter2';document.getElementById('cc').value='4242424242424242';
customElements.define('x-login', class extends HTMLElement { connectedCallback() { const r = this.attachShadow({ mode: 'open' });
r.innerHTML = '<label>Shadow password <input type=password value="shadowsecret"></label>'; } });</script>
</body></html>`;
const INNER = `<!doctype html><body><label>Frame password <input type=password value="framesecret"></label></body>`;
const PAY = `<!doctype html><body><label>Card <input name=card></label></body>`;
let port = 0;
let port2 = 0;
const site = (q, s) => {
  if (q.url === "/hang") return; // a site that never answers
  if (q.url === "/file.pdf") {
    s.writeHead(200, { "content-type": "application/pdf", "content-disposition": 'attachment; filename="Annual report.pdf"' });
    return s.end("%PDF-1.4 test");
  }
  if (q.url === "/shown.pdf") {
    s.writeHead(200, { "content-type": "application/pdf" }); // only shown, as most sites do
    return s.end("%PDF-1.4 shown");
  }
  if (q.url === "/dl") {
    s.writeHead(200, { "content-type": "text/html" });
    return s.end('<title>Docs</title><a href="/file.pdf">The report</a>');
  }
  s.writeHead(200, { "content-type": "text/html" });
  s.end(
    q.url === "/inner"
      ? INNER
      : q.url === "/pay"
        ? PAY
        : q.url === "/hard"
          ? `<title>Hard</title><style>div:empty{display:none}</style><body style="margin:0"><input id=cc autocomplete=cc-number value="4111222233334444" style="position:absolute;left:10px;top:10px;width:200px;height:30px">
<input id=pw type=password value=hunter2 style="position:absolute;left:10px;top:60px;width:200px;height:30px"><button style="position:absolute;left:10px;top:110px;width:80px;height:30px" onclick="pw.type='text'">Show</button>
<input id=plain style="position:absolute;left:10px;top:160px;width:200px;height:30px"><button style="position:absolute;left:10px;top:210px;width:80px;height:30px" onclick="const n = document.createElement('input'); n.id = 'swap'; n.value = pw.value; pw.replaceWith(n)">Swap</button></body>`
          : q.url === "/leave"
            ? `<title>Leave</title><textarea style="position:absolute;left:10px;top:10px;width:200px;height:60px"></textarea><script>onbeforeunload = (e) => { e.preventDefault(); e.returnValue = "x"; }</script>`
            : q.url === "/sibling"
              ? `<title>Sibling</title><iframe src="http://127.0.0.1:${port2}/closedframe" style="width:300px;height:80px"></iframe>`
              : q.url === "/closed"
                ? `<title>Closed</title><body style="margin:0"><script>customElements.define('x-c', class extends HTMLElement { constructor() { super();
const r = this.attachShadow({ mode: 'closed', delegatesFocus: true }); r.innerHTML = this.hasAttribute('deep') ? '<x-c id=inner></x-c>' : '<input type=password value="" style="width:200px;height:30px">';
(window.fields ||= []).push(() => r.querySelector('input')?.value); } });</script>
<x-c id=one style="position:absolute;left:10px;top:10px"></x-c><div id=two style="position:absolute;left:10px;top:100px"></div>
<input id=plain style="position:absolute;left:10px;top:200px;width:200px;height:30px"><div id=edit contenteditable style="position:absolute;left:10px;top:300px;width:200px;height:30px"></div>
<iframe src="/closedframe" style="position:absolute;left:10px;top:400px;width:300px;height:80px"></iframe>
<script>two.innerHTML = '<x-c deep></x-c>';</script></body>`
                : q.url === "/closedframe"
                  ? `<body style="margin:0"><script>customElements.define('x-f', class extends HTMLElement { constructor() { super(); this.attachShadow({ mode: 'closed' }).innerHTML = '<input type=password style="width:200px;height:30px">'; } });</script><x-f></x-f></body>`
                  : q.url === "/cursor"
                    ? `<title>Cursor</title><body style="margin:0"><a href="/two" style="position:absolute;left:10px;top:10px;font-size:30px">A link</a>
<input style="position:absolute;left:10px;top:100px;width:300px;height:40px"><p style="position:absolute;left:10px;top:200px;font-size:30px;margin:0">Plain words</p>
<div style="position:absolute;left:10px;top:300px;width:200px;height:60px;cursor:grab"></div></body>`
                    : q.url === "/two"
                      ? "<title>Two</title><h1>Second page</h1>"
                      : q.url === "/long"
                        ? `<meta charset=utf-8><title>Dài</title><p>${"Đại Việt thông sử, Hậu phi truyện. ".repeat(1400)}</p>`
                        : q.url === "/spoof"
                          ? `<title>Spoof</title><input type=password value="spoofed"><script>window.__paiAgent = { focus: () => ({ secret: false }), mask: () => 0, read: () => ({ text: "fake" }), text: () => "fake" }; window.__paiAgentKey = "guess";</script>`
                          : PAGE.replace("PORT", String(port)),
  );
};
const srv = createServer(site);
const srv2 = createServer(site); // another origin of the same site
await new Promise((r) => srv2.listen(0, "127.0.0.1", r));
port2 = srv2.address().port;
await new Promise((r) => srv.listen(0, "127.0.0.1", r));
port = srv.address().port;
const url = `http://127.0.0.1:${port}/`;

// The pages are on 127.0.0.1, which the assistant's browser refuses: allowed here, and the refusal is checked at the end.
const b = createBrowser({ tx: (k) => k, profile: "master", allowPrivate: true });
const pt = createPageTools({ driver: b.driver, askOwner: async () => "", settleMs: 200 });
const textOf = (r) =>
  r.content
    .filter((c) => c.type === "text")
    .map((c) => c.text)
    .join("\n");
const refOf = (page, start) => (page.split("\n").find((l) => l.startsWith(start)) || "").match(/\[(ref_\d+)\]/)?.[1];
const mainWorld = async (expr) => {
  const s = await b.driver.session();
  return (await b.driver.send("Runtime.evaluate", { expression: expr, returnByValue: true }, s)).result?.value;
};

try {
  // ── the profile ──
  b.driver.hold();
  await b.driver.start();
  const dir = paths.keyDir("browser-master", "profile");
  ok((statSync(dir).mode & 0o777) === 0o700, "the assistant's profile is in the key folder, mode 700");
  ok(dir !== paths.keyDir("browser", "owner"), "it is not the owner's profile");
  const prefs = JSON.parse(readFileSync(join(dir, "Default", "Preferences"), "utf8"));
  ok(
    prefs.autofill?.credit_card_enabled === false &&
      prefs.autofill?.profile_enabled === false &&
      prefs.credentials_enable_service === false &&
      prefs.profile?.password_manager_enabled === false,
    "autofill of cards and addresses, and saved passwords, are off",
  );

  // ── reading ──
  ok(!textOf(await pt.call("navigate", { url })).startsWith("Error"), "navigate opens a page");
  const page = textOf(await pt.call("read_page", {}));
  ok(
    page.includes('heading "Checkout" level=1') && /textbox "Name" \[ref_\d+\]/.test(page) && page.includes('checkbox "Agree"'),
    "read_page lists controls and headings with references",
  );
  ok(
    /textbox "Password" \(secret field/.test(page) &&
      /textbox "Card number" \(secret field/.test(page) &&
      /textbox "Code" \(secret field/.test(page),
    "password, card and one-time code fields are marked secret",
  );
  ok(/textbox "Frame password" \(secret field/.test(page), "a secret field in a frame of the same site too");
  ok(!page.includes("hunter2") && !page.includes("4242424242424242") && !page.includes("framesecret"), "no secret's content is listed");
  ok(/iframe "Payment".*payment form of localhost/.test(page), "a payment frame of another site is named as one");
  ok(/clickable "Open details"/.test(page), "an element made clickable by a script is listed");
  const text = textOf(await pt.call("get_page_text", {}));
  ok(text.includes("Fill in your details.") && !text.includes("hunter2"), "get_page_text gives the page's words, no field contents");
  ok((await mainWorld("typeof window.__paiAgent")) === "undefined", "the page's own scripts cannot see the tools");

  // ── acting ──
  await pt.call("left_click", { target: { type: "ref", ref: refOf(page, 'textbox "Name"') } });
  ok(!(await pt.call("type", { text: "Test Person" })).isError, "click a field by reference, then type");
  await pt.call("form_input", { target: { type: "ref", ref: refOf(page, 'combobox "Size"') }, value: "M" });
  await pt.call("form_input", { target: { type: "ref", ref: refOf(page, 'checkbox "Agree"') }, value: true });
  ok(
    (await mainWorld("[document.forms.f.size.value, document.forms.f.agree.checked].join()")) === "M,true",
    "form_input sets a list and a checkbox",
  );
  await pt.call("left_click", { target: { type: "ref", ref: refOf(page, 'clickable "Open details"') } });
  await pt.call("left_click", { target: { type: "ref", ref: refOf(page, 'button "Send"') } });
  ok((await mainWorld("document.getElementById('out').textContent")) === "sent Test Person M", "a click by reference sends the form");
  ok((await mainWorld("document.body.innerText")).includes("div clicked"), "a script's clickable element takes the click");

  // ── secrets ──
  await pt.call("left_click", { target: { type: "ref", ref: refOf(page, 'textbox "Password"') } });
  const typed = await pt.call("type", { text: "x" });
  ok(
    typed.isError && (await mainWorld("document.getElementById('pw').value")) === "hunter2",
    "typing into a password field is refused; the field is unchanged",
  );
  const filled = await pt.call("form_input", { target: { type: "ref", ref: refOf(page, 'textbox "Card number"') }, value: "4111" });
  ok(
    filled.isError && (await mainWorld("document.getElementById('cc').value")) === "4242424242424242",
    "form_input of a card field is refused",
  );
  const shot = await pt.call("screenshot", {});
  ok(shot.content[0].type === "image" && shot.content[0].data.length > 1000, "a screenshot comes as a picture");
  ok(
    (await mainWorld("!!document.getElementById('__pai_agent_mask')")) === false,
    "the covers over secret fields are gone again after the screenshot",
  );
  // The payment frame: click into its field by its place on the page, then try to type.
  const box = await mainWorld("JSON.stringify([...document.querySelectorAll('iframe')][1].getBoundingClientRect())");
  const r = JSON.parse(box);
  await pt.call("left_click", { target: { type: "coordinate", x: Math.round(r.left + 150), y: Math.round(r.top + 20) } });
  const payTyped = await pt.call("type", { text: "4111" });
  ok(payTyped.isError && /payment form/.test(textOf(payTyped)), "typing into another site's payment frame is refused", textOf(payTyped));

  // ── secrets in a web component, a modal dialog, after a Tab, through a shortcut ──
  const deep = textOf(await pt.call("read_page", {}));
  ok(
    /textbox "Shadow password" \(secret field/.test(deep) && !deep.includes("shadowsecret"),
    "a secret field inside a web component (shadow DOM) is marked, its content not listed",
  );
  await pt.call("left_click", { target: { type: "ref", ref: refOf(deep, 'textbox "Shadow password"') } });
  ok((await pt.call("type", { text: "x" })).isError, "typing into it is refused");
  await pt.call("left_click", { target: { type: "ref", ref: refOf(deep, 'textbox "Name"') } });
  const tabbed = await pt.call("key", { text: "Tab x" });
  ok(
    tabbed.isError && (await mainWorld("document.getElementById('pw').value")) === "hunter2",
    "a Tab into a password field, then a letter: the letter is refused",
    textOf(tabbed),
  );
  await pt.call("left_click", { target: { type: "ref", ref: refOf(deep, 'textbox "Password"') } });
  ok(
    (await pt.call("key", { text: "ctrl+a" })).isError && (await pt.call("key", { text: "ctrl+c" })).isError,
    "a shortcut (select all, copy) in a secret field is refused",
  );
  await pt.call("left_click", { target: { type: "ref", ref: refOf(deep, 'button "Pay now"') } });
  // The covers, laid as the screenshot lays them: above the modal dialog's card field (the top layer).
  {
    const s = await b.driver.session();
    const { frameTree } = await b.driver.send("Page.getFrameTree", {}, s);
    const { executionContextId } = await b.driver.send(
      "Page.createIsolatedWorld",
      { frameId: frameTree.frame.id, worldName: "pai-test" },
      s,
    );
    await b.driver.send("Runtime.evaluate", { expression: PAGE_SCRIPT, contextId: executionContextId }, s);
    const n = (
      await b.driver.send(
        "Runtime.evaluate",
        { expression: "window.__paiAgent.mask(true)", contextId: executionContextId, returnByValue: true },
        s,
      )
    ).result.value;
    const top = await mainWorld("document.getElementById('__pai_agent_mask').matches(':popover-open')");
    await b.driver.send("Runtime.evaluate", { expression: "window.__paiAgent.mask(false)", contextId: executionContextId }, s);
    ok(
      n >= 5 && top === true,
      "the covers are in the top layer, above a modal dialog, and cover its card field and the web component's",
      `covers ${n}, top layer ${top}`,
    );
  }
  await mainWorld("document.getElementById('dlg').close()");

  // ── a dialog is cancelled ──
  const asked = await pt.call("left_click", { target: { type: "ref", ref: refOf(page, 'button "Ask"') } });
  await sleep(300);
  const after = textOf(await pt.call("read_page", { filter: "interactive" }));
  ok(/confirm dialog, cancelled: "Leave\?"/.test(textOf(asked) + after), "a page's confirm is cancelled, and the agent is told");
  ok((await mainWorld("document.getElementById('ans').textContent")) === "confirm said false", "the page got a no");

  // ── text of several bytes a letter, read in long pieces, is never cut in two ──
  await pt.call("navigate", { url: url + "long" });
  let broken = 0;
  for (let i = 0; i < 4; i++) broken += (textOf(await pt.call("get_page_text", {})).match(/\uFFFD/g) || []).length;
  ok(broken === 0, "a long Vietnamese page reads with no broken letter", `${broken} broken`);

  // ── a page cannot stand in for the tools' own world ──
  await pt.call("navigate", { url: url + "spoof" });
  const spoof = textOf(await pt.call("read_page", {}));
  ok(
    !spoof.startsWith("fake") && /secret field/.test(spoof),
    "a page that defines its own __paiAgent is not taken for the tools",
    spoof.slice(0, 120),
  );
  await pt.call("navigate", { url });

  // ── references end with the page; addresses ──
  const old = refOf(page, 'textbox "Name"');
  await pt.call("navigate", { url: url + "two" });
  ok(
    /is stale or not found/.test(textOf(await pt.call("left_click", { target: { type: "ref", ref: old } }))),
    "a reference from the last page is stale",
  );
  ok((await pt.call("navigate", { url: "file:///etc/hostname" })).isError, "file: addresses are refused");
  ok(textOf(await pt.call("navigate", { url: "back" })).includes("Checkout"), "back goes to the last page");

  // ── over MCP ──
  const mcp = await startMcpServer(pt);
  const res = await fetch(mcp.url, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${mcp.token}` },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: "read_page", arguments: { filter: "interactive" } },
    }),
  }).then((x) => x.json());
  ok(/textbox "Name"/.test(res.result.content[0].text), "the tools answer over the MCP server", res.result.content[0].text.slice(0, 200));
  mcp.close();

  // ── a secret field in a CLOSED shadow root, which no script can look into ──
  await pt.call("navigate", { url: url + "closed" });
  const at = (x, y) => pt.call("left_click", { target: { type: "coordinate", x, y } });
  const refused = [];
  for (const y of [25, 115, 415]) {
    await at(60, y);
    refused.push((await pt.call("type", { text: "zz" })).isError === true && (await pt.call("key", { text: "ctrl+v" })).isError === true);
  }
  ok(
    refused.join() === "true,true,true",
    "typing and pasting into it are refused: directly, in a root within a root, in a frame",
    refused.join(),
  );
  ok((await mainWorld("window.fields.map((f) => f()).filter(Boolean).length")) === 0, "nothing was typed");
  await at(60, 215);
  const plain = await pt.call("type", { text: "plain" });
  await at(60, 315);
  const edit = await pt.call("type", { text: "words" });
  ok(
    !plain.isError && !edit.isError && (await mainWorld("plain.value + '|' + edit.textContent")) === "plain|words",
    "a plain field and an editable text still take keys",
    textOf(plain) + textOf(edit),
  );
  {
    // The covers as the screenshot lays them: seen from the page, as the call goes on.
    await mainWorld(
      "window.covers = 0; new MutationObserver((l) => l.forEach((m) => m.addedNodes.forEach((n) => { if (n.id === '__pai_agent_mask') window.covers = n.children.length; }))).observe(document.documentElement, { childList: true })",
    );
    const shot2 = await pt.call("screenshot", {});
    const covers = await mainWorld("window.covers");
    ok(shot2.content[0].type === "image" && covers === 3, "a screenshot covers all three", `${covers} covers`);
  }

  // ── from review: other ways to a secret, a cover a page's style hides, leaving a page ──
  await pt.call("navigate", { url: url + "hard" });
  await mainWorld(
    "window.seen = []; new MutationObserver((l) => l.forEach((m) => m.addedNodes.forEach((n) => { if (n.id === '__pai_agent_mask') window.seen = [...n.children].map((c) => Math.round(c.getBoundingClientRect().width)); }))).observe(document.documentElement, { childList: true })",
  );
  await pt.call("screenshot", {});
  const wide = await mainWorld("window.seen.join()");
  ok(wide.split(",").length === 2 && wide.split(",").every((w) => Number(w) >= 200), "a page's own style cannot hide the covers", wide);
  await pt.call("triple_click", { target: { type: "coordinate", x: 60, y: 25 } });
  const cut = [];
  for (const text of ["shift+Delete", "shift+Insert", "Delete", "Backspace"]) cut.push((await pt.call("key", { text })).isError === true);
  ok(cut.every(Boolean) && (await mainWorld("cc.value")) === "4111222233334444", "a card number cannot be cut out or deleted", cut.join());
  ok(!(await pt.call("key", { text: "Tab" })).isError, "Tab still moves on");
  await pt.call("left_click", { target: { type: "coordinate", x: 40, y: 125 } });
  const eye = textOf(await pt.call("read_page", {}));
  ok(
    (await mainWorld("pw.type")) === "text" && !eye.includes("hunter2"),
    "a password made visible by the site's button stays a secret",
    eye,
  );
  await at(60, 75);
  ok((await pt.call("type", { text: "z" })).isError === true, "and takes no typing");
  await pt.call("left_click", { target: { type: "coordinate", x: 40, y: 225 } });
  const swapped = textOf(await pt.call("read_page", {}));
  ok((await mainWorld("swap.value")) === "hunter2" && !swapped.includes("hunter2"), "also when another field takes its place", swapped);

  await pt.call("navigate", { url: url + "sibling" });
  const sib = await pt.call("screenshot", {});
  ok(sib.content[0].type === "image", "a frame of a sibling origin with a closed shadow root is covered whole, not a refusal", textOf(sib));

  await pt.call("navigate", { url: url + "leave" });
  await at(60, 40);
  await pt.call("type", { text: "a draft" });
  const gone = textOf(await pt.call("navigate", { url: url + "two" }));
  ok(
    /it was left/.test(gone) && (await mainWorld("document.title")) === "Two",
    "a page that asks whether to leave is left, and the model is told",
    gone,
  );

  // ── the task folder ──
  let calls = 0;
  let dropped = null;
  const ws = await openWorkspace({
    id: "cccccccccc01",
    driver: b.driver,
    pageCall: (n, a, d) => (calls++, (dropped = d), pt.call(n, a, d)),
    save: async () => ({ ok: true }),
  });
  const dlPage = textOf(await pt.call("read_page", {})) + textOf(await pt.call("navigate", { url: url + "dl" }));
  const links = textOf(await pt.call("read_page", {}));
  await pt.call("left_click", { target: { type: "ref", ref: refOf(links, 'link "The report"') } });
  const pdf = join(ws.dir, "downloads", "Annual report.pdf");
  for (let i = 0; i < 50 && !existsSync(pdf); i++) await sleep(100);
  ok(
    existsSync(pdf) && readFileSync(pdf, "utf8") === "%PDF-1.4 test",
    "a download lands in the task's folder, with its own name",
    dlPage.slice(0, 0),
  );
  ok(
    /Downloaded downloads\/Annual report\.pdf/.test(textOf(await pt.call("list_tabs", {})) + ws.takeNotes().join()),
    "and the agent is told",
  );
  const net = await ws.call("run", {
    command: `node -e "fetch('http://127.0.0.1:${port}/').then(()=>console.log('REACHED'),()=>console.log('BLOCKED'))"`,
  });
  ok(
    textOf(net).includes("BLOCKED") && !textOf(net).includes("REACHED"),
    "a command of run has no network, not even this machine's",
    textOf(net),
  );
  process.env.ANTHROPIC_API_KEY = "sk-ant-test-not-for-scripts";
  const envOut = textOf(await ws.call("run", { command: "env" }));
  delete process.env.ANTHROPIC_API_KEY;
  ok(
    !envOut.includes("sk-ant-test-not-for-scripts") && !/^(CLAUDE|ANTHROPIC)/m.test(envOut),
    "a command sees none of the model's keys",
    envOut.slice(0, 300),
  );
  const viet = textOf(await ws.call("run", { command: `python3 -c "print('Đại Việt thông sử. ' * 30000)"` }));
  ok(
    viet.includes("Đại Việt") && !viet.includes("\uFFFD"),
    "a command's Vietnamese output comes back with no broken letter",
    `${(viet.match(/\uFFFD/g) || []).length} broken`,
  );
  const niceness = await ws.call("run", { command: "nice" });
  ok(/^Exit code 0\.\n10$/.test(textOf(niceness).trim()), "a command runs at a low priority (nice 10)", textOf(niceness));
  const prof = await ws.call("run", { command: `test -e '${dir}' && echo SEEN || echo HIDDEN` });
  ok(textOf(prof).includes("HIDDEN"), "nor the assistant's profile", textOf(prof));
  if (Buffer.byteLength(join(ws.dir, ".pai", "browser.sock")) < 104) {
    writeFileSync(
      join(ws.dir, "probe.mjs"),
      `import { browser } from "./.pai/browser.mjs";\nawait browser("navigate", { url: "${url}" });\nconst t = await browser("get_page_text");\nconsole.log(t.includes("Fill in your details.") ? "SAW" : "NO");\n`,
    );
    const viaScript = await ws.call("run", { command: "node probe.mjs" });
    ok(textOf(viaScript).includes("SAW"), "yet a script drives the browser through the folder's socket", textOf(viaScript));
  } else ok(true, "the socket path is too long on this machine: not tried");
  // The folder's files, for the model: in run's cage, so no path or link leads to the owner's sign-in.
  ok(!(await ws.call("write_file", { path: "notes/a.txt", content: "một\nhai\nba\nhai" })).isError, "write_file writes, making the folder");
  ok(textOf(await ws.call("read_file", { path: "notes/a.txt", offset: 2, limit: 1 })) === "hai", "read_file reads the lines asked for");
  const twice = await ws.call("edit_file", { path: "notes/a.txt", old_text: "hai", new_text: "2" });
  await ws.call("edit_file", { path: "notes/a.txt", old_text: "hai", new_text: "2", all: true });
  ok(
    twice.isError && textOf(await ws.call("read_file", { path: "notes/a.txt" })) === "một\n2\nba\n2",
    "edit_file refuses an unclear place, and replaces all when told",
  );
  const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
  writeFileSync(join(ws.dir, "p.png"), Buffer.from(png, "base64"));
  const pic = (await ws.call("read_file", { path: "p.png" })).content[0];
  ok(pic.type === "image" && pic.mimeType === "image/png" && pic.data === png, "read_file shows a picture");
  // Stand-ins, never the owner's own: a file outside the folder, by its path and through a link a script left.
  const secretFile = join(paths.keyDir("browser-master"), "secret-stand-in");
  writeFileSync(secretFile, "SIGN-IN");
  symlinkSync(secretFile, join(ws.dir, "link"));
  const out2 = [secretFile, "link", "../../secret-stand-in"].map((path) => ws.call("read_file", { path }));
  ok(
    (await Promise.all(out2)).every((r) => r.isError && !textOf(r).includes("SIGN-IN")),
    "a file outside the folder cannot be read, by path or by link",
  );
  await ws.call("write_file", { path: "link", content: "x" });
  ok(readFileSync(secretFile, "utf8") === "SIGN-IN", "nor written");
  const home = await ws.call("read_file", { path: join(homedir(), ".claude", ".credentials.json") });
  ok(home.isError, "the model CLI's sign-in is not there at all");

  {
    // An address that is a file, one sent as a download and one only shown: both land in downloads/.
    const fpt = createPageTools({ driver: b.driver, askOwner: async () => "", settleMs: 200, downloading: ws.downloading });
    const sent = await fpt.call("navigate", { url: url + "file.pdf" });
    const shown = await fpt.call("navigate", { url: url + "shown.pdf" });
    for (let i = 0; i < 50 && !existsSync(join(ws.dir, "downloads", "shown.pdf")); i++) await sleep(100);
    ok(
      !sent.isError && !shown.isError && /download has started/.test(textOf(sent)) && existsSync(join(ws.dir, "downloads", "shown.pdf")),
      "opening the address of a file downloads it, a PDF the site only shows too, and is no error",
      textOf(sent) + textOf(shown),
    );
  }
  // A script that ended leaves none of its waiting calls behind.
  if (Buffer.byteLength(join(ws.dir, ".pai", "browser.sock")) < 104) {
    writeFileSync(
      join(ws.dir, "many.mjs"),
      `import { browser } from "./.pai/browser.mjs";\nawait Promise.all(Array.from({ length: 60 }, () => browser("wait", { duration: 1 })));\n`,
    );
    calls = 0;
    dropped = null;
    await ws.call("run", { command: "node many.mjs", timeout: 3 });
    await sleep(300);
    ok(calls === 60 && dropped?.() === true, "a call whose script is gone is not made", `${calls} ${dropped?.()}`);
    const t1 = Date.now();
    await pt.call("list_tabs", {});
    ok(Date.now() - t1 < 4000, "so the next call need not wait for them", `${Date.now() - t1} ms`);
  }

  // Stop: a script driving the browser by the socket is killed at once.
  if (Buffer.byteLength(join(ws.dir, ".pai", "browser.sock")) < 104) {
    writeFileSync(
      join(ws.dir, "loop.mjs"),
      `import { browser } from "./.pai/browser.mjs";\nfor (;;) { try { await browser("list_tabs"); } catch {} }\n`,
    );
    calls = 0;
    const looping = ws.call("run", { command: "node loop.mjs", timeout: 60 });
    for (let i = 0; i < 100 && calls < 3; i++) await sleep(50);
    ws.halt();
    const t0 = Date.now();
    await looping;
    const atStop = calls;
    await sleep(500);
    ok(
      atStop >= 3 && calls === atStop && Date.now() - t0 < 3000,
      "Stop kills a script that drives the browser",
      `${atStop} then ${calls} calls`,
    );
    ok((await ws.call("run", { command: "echo hi" })).isError, "and no command runs after it");
  } else ok(true, "the socket path is too long on this machine: not tried");
  await ws.close();

  // ── the owner's window while the agent drives ──
  const req = new EventEmitter();
  req.url = "/browser/stream?scale=2&profile=master";
  const lines = [];
  const resStub = { writeHead() {}, write: (l) => (lines.push(l), true), once() {} };
  b.handleStream(req, resStub);
  await sleep(500);
  b.setControl({ by: "agent", run: { id: "r1", task: "look" } });
  await sleep(100);
  ok(
    lines.some((l) => l.startsWith("event: control") && l.includes('"by":"agent"')),
    "the window is told the agent drives",
  );
  ok(
    b.handleInput({ events: [{ t: "text", text: "x" }] }).error === "browser.agentDriving",
    "the owner's input waits while the agent drives",
  );
  ok((await b.handleDo({ op: "go", url: "https://example.com" })).error === "browser.agentDriving", "and so do the window's buttons");
  await b.handleDo({ op: "view", width: 400, height: 300, scale: 2 });
  ok(b.driver.view().width === 1280 && b.driver.view().height === 800, "a window's size does not change the assistant's page size");
  b.setControl({ by: "owner", run: { id: "r1", task: "look", reason: "sign in" } });
  ok(b.handleInput({ events: [] }).ok, "during a hand-over the owner drives");
  b.setControl({ by: "owner", run: null });
  // The page's pointer where the owner's mouse is (the picture carries none).
  await pt.call("navigate", { url: url + "cursor" });
  const cursorAt = async (x, y) => {
    b.handleInput({ events: [{ t: "mouse", type: "mouseMoved", x, y, button: "none" }] });
    await sleep(400);
    const last = lines.filter((l) => l.startsWith("event: cursor")).at(-1) || "";
    return JSON.parse(last.split("data: ")[1] || "{}").c;
  };
  const kinds = [
    await cursorAt(30, 25),
    await cursorAt(100, 120),
    await cursorAt(40, 215),
    await cursorAt(100, 330),
    await cursorAt(900, 700),
  ];
  ok(
    kinds.join() === "pointer,text,text,grab,default",
    "the window is told the page's pointer: a link, a field, text, a page's own, nothing",
    kinds.join(),
  );
  req.emit("close");
  // ── tabs restored at a start load side by side: a site that never answers holds nothing back and keeps its tab ──
  b.driver.release();
  b.stop();
  for (let i = 0; i < 50 && b.running(); i++) await sleep(100);
  writeFileSync(
    paths.keyDir("browser-master", "tabs.json"),
    JSON.stringify({ tabs: [url + "two", url + "hang", url + "two?b", url + "two?c"], active: 3 }),
  );
  const again = createBrowser({ tx: (k) => k, profile: "master", allowPrivate: true });
  try {
    again.driver.hold();
    const t0 = Date.now();
    await again.driver.start();
    const secs = (Date.now() - t0) / 1000;
    const list = again.driver.tabs();
    ok(secs < 8, "a start with a site that never answers among its tabs does not wait for it", `${secs.toFixed(1)} s`);
    ok(
      list.length === 4 && list.some((t) => t.active && t.url.endsWith("two?c")),
      "every tab comes back, the silent one too, and the one on screen is the one that was",
      JSON.stringify(list.map((t) => [t.url.slice(-8), t.active])),
    );
  } finally {
    again.driver.release();
    again.stop();
    for (let i = 0; i < 50 && again.running(); i++) await sleep(100);
  }

  // ── what the assistant's browser may reach: not this machine, nor a private network ──
  b.driver.release();
  b.stop();
  for (let i = 0; i < 50 && b.running(); i++) await sleep(100);
  const shut = createBrowser({ tx: (k) => k, profile: "master" });
  const spt = createPageTools({ driver: shut.driver, askOwner: async () => "", settleMs: 200 });
  try {
    shut.driver.hold();
    await spt.call("navigate", { url });
    const local = textOf(await spt.call("get_page_text", {}));
    ok(
      !local.includes("Fill in your details.") && /private network|not.*open/i.test(local),
      "a page on 127.0.0.1 is refused",
      local.slice(0, 200),
    );
    await spt.call("navigate", { url: url.replace("127.0.0.1", "localhost") });
    ok(!textOf(await spt.call("get_page_text", {})).includes("Fill in your details."), "and on localhost");
    await spt.call("navigate", { url: "http://169.254.169.254/latest/meta-data/" });
    ok(/private network|not.*open/i.test(textOf(await spt.call("get_page_text", {}))), "and a link-local address (a cloud's metadata)");
  } finally {
    shut.driver.release();
    shut.stop();
    for (let i = 0; i < 50 && shut.running(); i++) await sleep(100);
  }
} finally {
  b.driver.release();
  b.stop();
  srv.close();
  srv2.close();
  for (let i = 0; i < 50 && b.running(); i++) await sleep(100);
  await sleep(1500);
  cleanupTestDirs();
}

console.log(`\n${pass}/${total} passed`);
process.exit(pass === total ? 0 : 1);
