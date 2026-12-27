// The browser agent (browser/agent.ts, browser/mcp-http.ts, browser/page-tools.ts; issue #137 step 2), the
// parts that need no browser and no model: the MCP server's protocol and its door, the key names, the CLI's
// arguments, and a run from the card to its report with a stand-in for the model call. A real browser is
// driven by browser-live-test (the --local set).
import "./test-env.mjs"; // FIRST: throwaway folders + the write guard
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  truncateSync,
  writeFileSync,
} from "node:fs";
import { request } from "node:http";
import { dirname, join } from "node:path";
import { answerRpc, startMcpServer, PROTOCOL_VERSIONS } from "../browser/mcp-http.ts";
import { keyEvent, createPageTools, TOOLS } from "../browser/page-tools.ts";
import { onceArgs, runClaudeOnce, OUT_KEEP } from "../llm/claude-once.ts";
import { createBrowserAgent, HANDOVER_MAX_MS } from "../browser/agent.ts";
import {
  holdDir,
  listTasks,
  mimeOf,
  openWorkspace,
  pruneTasks,
  readTask,
  runEnv,
  safeName,
  workRoot,
  writeTask,
} from "../browser/workspace.ts";
import { browsePrompt } from "../prompts/master/browse.ts";
import { blobHeaders, blobType } from "../http/routes.ts";
import { isOwnAddress, startEgressProxy } from "../browser/egress-proxy.ts";
import { createServer } from "node:http";
import { connect, createServer as createTcpServer } from "node:net";

let pass = 0,
  total = 0;
const ok = (cond, name, extra = "") => {
  total++;
  if (cond) pass++;
  console.log(`${cond ? "ok  " : "FAIL"}  ${name}${cond || !extra ? "" : "  — " + extra}`);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ── the MCP protocol ──
{
  const calls = [];
  const tools = {
    tools: [{ name: "echo", description: "", inputSchema: {} }],
    call: async (n, a) => (calls.push([n, a]), { content: [{ type: "text", text: "hi" }] }),
  };
  const init = await answerRpc({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-03-26" } }, tools);
  ok(
    init.result.protocolVersion === "2025-03-26" && init.result.capabilities.tools,
    "initialize answers with the client's version when it is known",
  );
  const odd = await answerRpc({ jsonrpc: "2.0", id: 2, method: "initialize", params: { protocolVersion: "1999-01-01" } }, tools);
  ok(odd.result.protocolVersion === PROTOCOL_VERSIONS[0], "an unknown version is answered with the newest one");
  ok((await answerRpc({ jsonrpc: "2.0", method: "notifications/initialized" }, tools)) === null, "a notification gets no answer");
  const list = await answerRpc({ jsonrpc: "2.0", id: 3, method: "tools/list" }, tools);
  ok(list.result.tools.length === 1 && list.result.tools[0].name === "echo", "tools/list lists the tools");
  const call = await answerRpc({ jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "echo", arguments: { a: 1 } } }, tools);
  ok(
    call.result.content[0].text === "hi" && call.result.isError === false && calls[0][1].a === 1,
    "tools/call runs the tool with its arguments",
  );
  const unknown = await answerRpc({ jsonrpc: "2.0", id: 5, method: "tools/call", params: { name: "rm" } }, tools);
  ok(unknown.error && calls.length === 1, "a tool that is not listed is an error and runs nothing");
  ok(
    (await answerRpc({ jsonrpc: "2.0", id: 6, method: "resources/list" }, tools)).error.code === -32601,
    "an unknown method is method-not-found",
  );
  ok((await answerRpc({ id: 7, method: "ping" }, tools)).error.code === -32600, "a message that is not JSON-RPC 2.0 is refused");
}

// ── the MCP server's door ──
{
  const tools = {
    tools: [{ name: "echo", description: "", inputSchema: {} }],
    call: async () => ({ content: [{ type: "text", text: "hi" }] }),
  };
  const mcp = await startMcpServer(tools);
  ok(/^http:\/\/127\.0\.0\.1:\d+\/mcp$/.test(mcp.url) && mcp.token.length >= 40, "it listens on 127.0.0.1 only, with a long token");
  const post = (body, headers = {}, path = mcp.url) =>
    fetch(path, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${mcp.token}`, ...headers },
      body: JSON.stringify(body),
    });
  const ping = { jsonrpc: "2.0", id: 1, method: "ping" };
  ok((await post(ping)).status === 200, "a request with the token is answered");
  ok((await post(ping, { authorization: "" })).status === 401, "no token: 401");
  ok((await post(ping, { authorization: `Bearer ${mcp.token}x` })).status === 401, "a wrong token: 401");
  ok((await post(ping, { origin: "http://evil.example" })).status === 403, "a request from a web page (Origin) is refused");
  ok((await post(ping, {}, mcp.url.replace("/mcp", "/other"))).status === 404, "another path: 404");
  const get = await fetch(mcp.url, { headers: { authorization: `Bearer ${mcp.token}` } });
  ok(get.status === 405, "GET (a server-to-client stream) is not offered: 405");
  ok(
    (await post({ jsonrpc: "2.0", method: "notifications/initialized" })).status === 202,
    "a notification is accepted with 202 and no body",
  );
  const batch = await (await post([ping, { jsonrpc: "2.0", id: 2, method: "tools/list" }])).json();
  ok(Array.isArray(batch) && batch.length === 2, "a batch gets a batch of answers");
  const bad = await fetch(mcp.url, { method: "POST", headers: { authorization: `Bearer ${mcp.token}` }, body: "{not json" });
  ok(bad.status === 400, "a body that is not JSON: 400");
  mcp.close();
  const after = await post(ping).catch(() => null);
  ok(!after || after.status === 401, "after the run the token opens nothing");
}

// ── keys ──
{
  const enter = keyEvent("Enter");
  ok(enter.key === "Enter" && enter.keyCode === 13 && enter.text === "\r", "Enter types a line break");
  const all = keyEvent("ctrl+a");
  ok(all.modifiers === 2 && all.text === "" && all.code === "KeyA", "ctrl+a is a shortcut: it types nothing");
  const big = keyEvent("shift+a");
  ok(big.key === "A" && big.text === "A" && big.modifiers === 8, "shift+a types a capital");
  ok(
    keyEvent("F5").keyCode === 116 && keyEvent("esc").key === "Escape" && keyEvent("Down").key === "ArrowDown",
    "named keys and their other names",
  );
  ok(keyEvent("7").code === "Digit7" && keyEvent("7").text === "7", "a digit");
  ok(
    keyEvent("hyper+a") === null && keyEvent("Enterr") === null && keyEvent("ctrl") === null && keyEvent("") === null,
    "what names no key is refused",
  );
}

// ── the tools as the model sees them ──
{
  const names = TOOLS.map((t) => t.name);
  const toolset = [
    "navigate",
    "read_page",
    "get_page_text",
    "screenshot",
    "left_click",
    "type",
    "key",
    "form_input",
    "scroll",
    "new_tab",
    "list_tabs",
    "switch_tab",
    "close_tab",
  ];
  ok(
    toolset.every((n) => names.includes(n)),
    "the toolset's names are there",
  );
  ok(
    !names.includes("javascript_exec") && !names.includes("file_upload") && !names.includes("read_network"),
    "no script, no upload, no network log",
  );
  ok(
    TOOLS.every((t) => t.inputSchema?.type === "object" && t.description),
    "every tool has a description and an object schema",
  );
}

// ── secrets are refused before anything is typed (a page that reports a secret field) ──
{
  const sent = [];
  const driver = {
    start: async () => {},
    send: async (method, params) => {
      sent.push(method);
      if (method === "Page.getFrameTree") return { frameTree: { frame: { id: "f" } } };
      if (method === "Page.createIsolatedWorld") return { executionContextId: 1 };
      if (method === "Runtime.evaluate" && /focus\(\)/.test(params.expression))
        return { result: { value: { secret: true, what: 'textbox "Password"' } } };
      if (method === "Runtime.evaluate" && /set\(/.test(params.expression))
        return { result: { value: { secret: true, what: 'textbox "Card"' } } };
      if (method === "Runtime.evaluate" && params.expression === "document.readyState") return { result: { value: "complete" } };
      return { result: { value: "ready" } };
    },
    session: async () => "s",
    activeId: () => "t",
    tabs: () => [{ id: "t", url: "https://shop.example/", title: "Shop", active: true }],
    activate: async () => {},
    openTab: async () => "t2",
    closeTab: async () => {},
    dialog: () => null,
    view: () => ({ width: 1280, height: 800 }),
    touch: () => {},
  };
  const steps = [];
  const pt = createPageTools({ driver, askOwner: async () => "", step: (t) => steps.push(t), settleMs: 0 });
  const typed = await pt.call("type", { text: "hunter2" });
  ok(
    typed.isError && /secret field/.test(typed.content[0].text) && !sent.includes("Input.insertText"),
    "type into a secret field is refused, nothing is typed",
  );
  const keyed = await pt.call("key", { text: "a b c" });
  ok(keyed.isError && !sent.includes("Input.dispatchKeyEvent"), "keys that type characters are refused there too");
  const filled = await pt.call("form_input", { target: { type: "ref", ref: "ref_2" }, value: "4242 4242" });
  ok(
    filled.isError && /secret field/.test(filled.content[0].text) && !sent.includes("Input.insertText"),
    "form_input of a secret field is refused",
  );
  const tab = await pt.call("key", { text: "Tab" });
  ok(
    !tab.isError && sent.includes("Input.dispatchKeyEvent"),
    "a key that types nothing (Tab) still works: the owner's field is left as it is",
  );
  ok(!steps.includes("type") && !steps.includes("form_input"), "a refused call is not logged as a step");
  const far = await pt.call("left_click", { target: { type: "coordinate", x: 5000, y: 10 } });
  ok(far.isError && /outside the page/.test(far.content[0].text), "a point outside the page is refused");
  const file = await pt.call("navigate", { url: "file:///etc/passwd" });
  ok(file.isError && !sent.includes("Page.navigate"), "a file: address is refused");
  const nope = await pt.call("javascript_exec", { text: "1" });
  ok(nope.isError, "a tool that does not exist is an error");
}

// ── a step is told as data, never as an English phrase (the card puts it into the owner's words) ──
{
  const steps = [];
  const driver = {
    start: async () => {},
    send: async (method, params) => {
      if (method === "Page.getFrameTree") return { frameTree: { frame: { id: "f" } } };
      if (method === "Page.createIsolatedWorld") return { executionContextId: 1 };
      if (method === "Runtime.evaluate" && /focus\(\)/.test(params.expression))
        return { result: { value: { secret: false, what: 'textbox "Q"' } } };
      if (method === "Runtime.evaluate" && /point\(/.test(params.expression))
        return { result: { value: { x: 5, y: 5, what: 'button "Gửi"', name: "Gửi" } } };
      if (method === "Runtime.evaluate" && params.expression === "document.readyState") return { result: { value: "complete" } };
      return { result: { value: "ready" } };
    },
    session: async () => "s",
    activeId: () => "t",
    tabs: () => [{ id: "t", url: "https://x.example/", title: "X", active: true }],
    activate: async () => {},
    openTab: async () => "t",
    closeTab: async () => {},
    dialog: () => null,
    view: () => ({ width: 1280, height: 800 }),
    touch: () => {},
  };
  const pt = createPageTools({ driver, askOwner: async () => "", step: (tool, detail) => steps.push([tool, detail]), settleMs: 0 });
  await pt.call("type", { text: "xin chào" });
  await pt.call("scroll", { scroll_direction: "down", scroll_amount: 2 });
  await pt.call("left_click", { target: { type: "ref", ref: "ref_1" } });
  await pt.call("wait", { duration: 0 });
  ok(
    JSON.stringify(steps) ===
      JSON.stringify([
        ["type", { chars: 8 }],
        ["scroll", { dir: "down", n: 2 }],
        ["left_click", { name: "Gửi" }],
        ["wait", { secs: 0 }],
      ]),
    "steps carry a count, a direction, an element's own name: no English words",
    JSON.stringify(steps),
  );
}

// ── a page whose state cannot be read gets no keys and no screenshot (fail closed) ──
{
  const sent = [];
  const driver = {
    start: async () => {},
    send: async (method, params) => {
      sent.push(method);
      if (method === "Page.getFrameTree") return { frameTree: { frame: { id: "f" } } };
      if (method === "Page.createIsolatedWorld") return { executionContextId: 1 };
      if (method === "Runtime.evaluate" && /__paiAgent\.(focus|mask)/.test(params.expression))
        return { exceptionDetails: { text: "the page broke it" } };
      if (method === "Runtime.evaluate" && params.expression === "document.readyState") return { result: { value: "complete" } };
      return { result: { value: "ready" } };
    },
    session: async () => "s",
    activeId: () => "t",
    tabs: () => [{ id: "t", url: "https://x.example/", title: "X", active: true }],
    activate: async () => {},
    openTab: async () => "t",
    closeTab: async () => {},
    dialog: () => null,
    view: () => ({ width: 1280, height: 800 }),
    touch: () => {},
  };
  const pt = createPageTools({ driver, askOwner: async () => "", settleMs: 0 });
  const typed = await pt.call("type", { text: "hello" });
  ok(typed.isError && !sent.includes("Input.insertText"), "when the field with the keys cannot be checked, nothing is typed");
  const shot = await pt.call("screenshot", {});
  ok(shot.isError && !sent.includes("Page.captureScreenshot"), "when the secret fields cannot be covered, no screenshot is taken");
}

// ── a page cannot stand in for the tools' own world (a context id reused by another site's process) ──
{
  // The stale id (1) now names the page's own world, which has a __paiAgent of its own saying no field is secret.
  let nextId = 1;
  const sent = [];
  const driver = {
    start: async () => {},
    send: async (method, params) => {
      sent.push(method);
      if (method === "Page.getFrameTree") return { frameTree: { frame: { id: "f" } } };
      if (method === "Page.createIsolatedWorld") return { executionContextId: nextId++ };
      if (method === "Runtime.evaluate" && params.expression === "document.readyState") return { result: { value: "complete" } };
      if (method === "Runtime.evaluate" && params.contextId === 1 && /focus\(\)/.test(params.expression)) {
        // The page's world: a call that checks the key finds none; a bare call gets the page's answer.
        if (/__paiAgentKey ===/.test(params.expression))
          return { exceptionDetails: { text: "Uncaught", exception: { description: "Error: not the agent's world" } } };
        return { result: { value: { secret: false, what: "fake" } } };
      }
      if (method === "Runtime.evaluate" && /focus\(\)/.test(params.expression))
        return { result: { value: { secret: true, what: 'textbox "Password"' } } };
      return { result: { value: "ready" } };
    },
    session: async () => "s",
    activeId: () => "t",
    tabs: () => [{ id: "t", url: "https://x.example/", title: "X", active: true }],
    activate: async () => {},
    openTab: async () => "t",
    closeTab: async () => {},
    dialog: () => null,
    view: () => ({ width: 1280, height: 800 }),
    touch: () => {},
  };
  const pt = createPageTools({ driver, askOwner: async () => "", settleMs: 0 });
  const typed = await pt.call("type", { text: "hunter2" });
  ok(
    typed.isError && /secret field/.test(typed.content[0].text) && !sent.includes("Input.insertText"),
    "a world that is not the tools' own is noticed and made again: the secret field is still refused",
  );
}

// ── a long model call keeps only the end of what it printed ──
{
  const big = `const line = JSON.stringify({ type: "stream_event", text: "x".repeat(4000) }) + "\\n"; for (let i = 0; i < 4000; i++) process.stdout.write(line); process.stdout.write(JSON.stringify({ type: "result", result: "done Đại" }) + "\\n");`;
  const r = await runClaudeOnce({
    tag: "test",
    prompt: "",
    model: "m",
    tools: [],
    cwd: "/tmp",
    idleMs: 20000,
    timeoutMs: 60000,
    wrap: () => ({ cmd: process.execPath, args: ["-e", big], sandboxed: true }),
  });
  ok(
    r.ok && r.text === "done Đại" && OUT_KEEP < 16 * 1024 * 1024,
    "16 MB printed, only the end kept, and the result read from it",
    JSON.stringify(r).slice(0, 120),
  );
}

// ── the CLI's arguments ──
{
  const a = onceArgs({ model: "m", tools: [], mcpConfig: "/tmp/x/mcp.json", mcpAllow: ["mcp__browser"] });
  const at = (f) => a[a.indexOf(f) + 1];
  ok(at("--tools") === "" && at("--allowedTools") === "mcp__browser", "no built-in tool; only the browser server's tools are allowed");
  ok(at("--mcp-config") === "/tmp/x/mcp.json" && a.includes("--strict-mcp-config"), "only the run's own MCP configuration is read");
  const plain = onceArgs({ model: "m", tools: ["Read"] });
  ok(!plain.includes("--mcp-config") && plain[plain.indexOf("--allowedTools") + 1] === "Read", "a call without MCP is unchanged");
  const leak = onceArgs({ model: "m", tools: ["Read"], mcpAllow: ["mcp__browser"] });
  ok(leak[leak.indexOf("--allowedTools") + 1] === "Read", "an MCP allowance without a configuration allows nothing more");
}

// ── a run: card, signature, the model call, a hand-over, the report ──
{
  const events = [];
  const said = [];
  const control = [];
  const dlDirs = [];
  let holds = 0;
  const driver = {
    start: async () => {},
    hold: () => holds++,
    release: () => holds--,
    send: async () => ({}),
    session: async () => "s",
    activeId: () => "t",
    tabs: () => [],
    activate: async () => {},
    openTab: async () => "t",
    closeTab: async () => {},
    dialog: () => null,
    view: () => ({ width: 1280, height: 800 }),
    touch: () => {},
    downloads: async (d) => (dlDirs.push(d), undefined),
    onDownload: () => () => {},
    cancelDownload: () => {},
  };
  const browser = { driver, setControl: (c) => control.push(c.by + (c.run?.reason ? ":asked" : "")) };
  let seen = null;
  let release = null;
  // The model call: reads its MCP configuration, asks the owner through the server, and reports what it was told.
  const run = async (o) => {
    const cfg = JSON.parse(readFileSync(o.mcpConfig, "utf8")).mcpServers.browser;
    seen = { ...o, cfg, inCwd: dirname(o.mcpConfig) === join(o.cwd, ".pai") };
    const rpc = (body) =>
      fetch(cfg.url, { method: "POST", headers: { ...cfg.headers, "content-type": "application/json" }, body: JSON.stringify(body) }).then(
        (r) => r.json(),
      );
    await rpc({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18" } });
    seen.listed = (await rpc({ jsonrpc: "2.0", id: 9, method: "tools/list" })).result.tools.map((t) => t.name);
    const r = await rpc({
      jsonrpc: "2.0",
      id: 2,
      method: "tools/call",
      params: { name: "ask_owner", arguments: { reason: "please sign in" } },
    });
    if (o.signal.aborted) return { ok: false, error: "stopped" };
    if (release) await release;
    return { ok: true, text: `report: ${r.result.content[0].text}` };
  };
  const tx = (k, v) => k + (v ? JSON.stringify(v) : "");
  let verified = [];
  const agent = createBrowserAgent({
    browser,
    tx,
    lang: () => "English",
    broadcast: (e) => events.push(e),
    sayDone: (t) => said.push(t),
    logActivity: () => {},
    run,
    verify: (msg, sig) => (verified.push(msg), sig === "good"),
  });
  ok(agent.propose({ task: "  " }).status === "answer", "no task: no card");
  const p = agent.propose({ task: "check my order", start_url: "https://shop.example/" });
  ok(p.status === "browse_proposal" && p.run.status === "proposed" && agent.running() === null, "the master's ask is a card, nothing runs");
  const bad = agent.handle({ op: "decide", id: p.run.id, decision: "approve", signature: "forged" });
  ok(
    !bad.ok && agent.running() === null && verified[0] === `browse:${p.run.id}:approve`,
    "a start without the device's signature runs nothing",
  );
  ok(
    !agent.handle({ op: "give-back", id: p.run.id }).ok && !agent.handle({ op: "stop", id: p.run.id }).ok,
    "nothing to give back or stop before it runs",
  );
  const go = agent.handle({ op: "decide", id: p.run.id, decision: "approve", signature: "good" });
  ok(go.ok && agent.running() === p.run.id, "a signed start runs");
  for (let i = 0; i < 50 && !events.some((e) => e.run?.status === "waiting_owner"); i++) await sleep(20);
  ok(
    seen && seen.tools.length === 0 && seen.mcpAllow.join() === "mcp__browser" && seen.inCwd,
    "the model gets no tool of the CLI's own (its cage holds the owner's sign-in), only the task's server, configured in its folder",
  );
  ok(
    seen && ["read_page", "run", "save_file", "read_file", "write_file", "edit_file"].every((n) => seen.listed.includes(n)),
    "the server offers the page tools and the folder's: its files, run and save_file",
  );
  ok(
    seen && seen.cwd === join(workRoot(), p.run.id) && dlDirs[0] === join(workRoot(), `${p.run.id}.dl`),
    "it works in its task folder; the browser writes downloads beside it",
  );
  ok(
    seen && seen.cfg.headers.Authorization.startsWith("Bearer ") && !seen.prompt.includes(seen.cfg.headers.Authorization.slice(7)),
    "the token is in the configuration file, not in the prompt",
  );
  ok(
    seen && seen.prompt.includes("check my order") && seen.prompt.includes("https://shop.example/") && seen.env.MCP_TOOL_TIMEOUT,
    "the task and the start address are in the prompt; the CLI waits for a hand-over",
  );
  ok(control.join() === "agent,owner:asked", "the owner's window watches, then gets the browser for the hand-over", control.join());
  const second = agent.propose({ task: "another" });
  ok(!agent.handle({ op: "decide", id: second.run.id, decision: "approve", signature: "good" }).ok, "one run at a time");
  let resolveRelease;
  release = new Promise((r) => (resolveRelease = r));
  ok(agent.handle({ op: "give-back", id: p.run.id, note: "signed in" }).ok, "the owner gives it back");
  for (let i = 0; i < 50 && control.length < 3; i++) await sleep(20);
  ok(control[2] === "agent", "the agent drives again after the hand-over");
  resolveRelease();
  for (let i = 0; i < 100 && agent.running(); i++) await sleep(20);
  ok(
    said.length === 1 && said[0].startsWith('report: The owner gave the browser back and said: "signed in"'),
    "the report is said in the chat, with what the owner said",
    said[0],
  );
  ok(control.at(-1) === "owner" && holds === 0, "after the run the owner drives, and the browser may close again");
  const last = events.filter((e) => e.type === "browse").at(-1).run;
  ok(last.status === "done" && last.steps === 1 && last.last.tool === "ask_owner", "the card ends as done, with its steps");
  const st = agent.handle({ op: "state" });
  ok(st.runs.some((r) => r.id === p.run.id && r.status === "done") && st.current === null, "the runs can be listed for a card drawn again");
  ok(
    !existsSync(join(seen.cwd, ".pai", "mcp.json")) && dlDirs.at(-1) === null,
    "after the run its token file is gone and downloads are refused again",
  );
  ok(
    readTask(p.run.id)?.status === "done" && agent.recent()[0]?.id === p.run.id,
    "the task is kept with its folder, and listed for the master",
  );
  const next = agent.propose({ task: "fix chapter 12", continue_task: p.run.id });
  ok(next.run.from === "check my order", "a new task can go on in an earlier task's folder");
  ok(!agent.propose({ task: "x", continue_task: "ffffffffffff" }).run.from, "but only one whose folder is still here");
  ok(HANDOVER_MAX_MS >= 10 * 60 * 1000, "a hand-over waits long enough for a sign-in");
}

// ── stop, and a refusal ──
{
  const said = [];
  const driver = {
    start: async () => {},
    hold: () => {},
    release: () => {},
    send: async () => ({}),
    session: async () => "s",
    activeId: () => "t",
    tabs: () => [],
    activate: async () => {},
    openTab: async () => "t",
    closeTab: async () => {},
    dialog: () => null,
    view: () => ({ width: 1, height: 1 }),
    touch: () => {},
    downloads: async () => {},
    onDownload: () => () => {},
    cancelDownload: () => {},
  };
  const run = (o) => new Promise((r) => o.signal.addEventListener("abort", () => r({ ok: false, error: "stopped" })));
  const agent = createBrowserAgent({
    browser: { driver, setControl: () => {} },
    tx: (k) => k,
    lang: () => "English",
    broadcast: () => {},
    sayDone: (t) => said.push(t),
    logActivity: () => {},
    run,
    verify: () => true,
  });
  const p = agent.propose({ task: "x" });
  agent.handle({ op: "decide", id: p.run.id, decision: "approve", signature: "s" });
  await sleep(30);
  ok(agent.handle({ op: "stop", id: p.run.id }).ok, "Stop is taken");
  for (let i = 0; i < 50 && agent.running(); i++) await sleep(20);
  ok(agent.running() === null && said[0] === "browse.stopped", "a stopped run ends, and says so");
  const d = agent.propose({ task: "y" });
  ok(
    agent.handle({ op: "decide", id: d.run.id, decision: "dismiss", signature: "s" }).ok &&
      agent.handle({ op: "state" }).runs.find((r) => r.id === d.run.id).status === "dismissed",
    "Not now dismisses the card",
  );
  ok(!agent.handle({ op: "decide", id: d.run.id, decision: "approve", signature: "s" }).ok, "a dismissed card cannot be started later");
  ok(!agent.handle({ op: "decide", id: "nope", decision: "approve", signature: "s" }).ok, "an unknown run is refused");
}

// ── task folders ──
{
  ok(
    safeName("../../etc/passwd") === "passwd" && safeName("a\u0000b.pdf") === "ab.pdf" && safeName("...") === "download",
    "a suggested name loses its path and control characters",
  );
  ok(
    safeName("x".repeat(300) + ".pdf").length === 120 && safeName("x".repeat(300) + ".pdf").endsWith(".pdf"),
    "a long name is cut, keeping its extension",
  );
  ok(
    mimeOf("Book.PDF") === "application/pdf" && mimeOf("a.md") === "text/markdown" && mimeOf("x.bin") === "application/octet-stream",
    "a saved file's type comes from its extension",
  );
  const now = Date.now();
  const make = (id, ageDays, bytes = 10) => {
    mkdirSync(join(workRoot(), id), { recursive: true });
    writeFileSync(join(workRoot(), id, "f"), "x".repeat(bytes));
    writeTask({ id, task: id, created: now - ageDays * 864e5, ended: now - ageDays * 864e5 });
  };
  make("aaaaaaaaaaa1", 10);
  make("aaaaaaaaaaa2", 1, 600);
  make("aaaaaaaaaaa3", 0.5, 600);
  make("aaaaaaaaaaa4", 20);
  // The limit: what is there now, less 600 bytes (one of the two folders of 600).
  const du = (d) => {
    const st = statSync(d, { throwIfNoEntry: false });
    if (!st) return 0;
    if (!st.isDirectory()) return st.size;
    return readdirSync(d).reduce((n, x) => n + du(join(d, x)), 0);
  };
  const total = listTasks().reduce((n, m) => n + du(join(workRoot(), m.id)), 0);
  pruneTasks(["aaaaaaaaaaa4"], now, total - 10 - 600);
  ok(!existsSync(join(workRoot(), "aaaaaaaaaaa1")) && !readTask("aaaaaaaaaaa1"), "a folder older than 7 days goes, with its task");
  ok(existsSync(join(workRoot(), "aaaaaaaaaaa4")), "but never the one a task works in");
  ok(
    !existsSync(join(workRoot(), "aaaaaaaaaaa2")) && existsSync(join(workRoot(), "aaaaaaaaaaa3")),
    "over the size limit, the oldest goes first",
  );
  ok(
    listTasks().every((m) => existsSync(join(workRoot(), m.id))),
    "only tasks whose folder is here are listed",
  );
}

// ── what a command of run sees of the environment ──
{
  const env = runEnv("/w", {
    PATH: "/usr/bin",
    LANG: "vi_VN.UTF-8",
    LC_ALL: "C",
    CLAUDE_CODE_OAUTH_TOKEN: "sk-x",
    ANTHROPIC_API_KEY: "sk-y",
    PAI_KEY_DIR: "/k",
    HOME: "/home/o",
    OPENAI_API_KEY: "z",
  });
  ok(
    env.PATH === "/usr/bin" && env.LANG === "vi_VN.UTF-8" && env.LC_ALL === "C" && env.HOME === "/w",
    "a command gets the path, the language and its own home",
  );
  ok(!Object.keys(env).some((k) => /CLAUDE|ANTHROPIC|OPENAI|PAI_/.test(k)), "and none of the model's keys or the OS's settings");
}

// ── a folder swapped for a link between the OS's check and its write gains nothing ──
{
  const base = join(workRoot(), "..", "hold-test");
  const target = join(base, "elsewhere");
  mkdirSync(join(base, "downloads"), { recursive: true });
  mkdirSync(target, { recursive: true });
  const h = holdDir(join(base, "downloads"));
  // The swap a looping script would make, right after the check:
  renameSync(join(base, "downloads"), join(base, "downloads.real"));
  symlinkSync(target, join(base, "downloads"));
  writeFileSync(join(h.via, "evil.desktop"), "x", { flag: "wx" });
  h.close();
  ok(
    readdirSync(target).length === 0 && existsSync(join(base, "downloads.real", "evil.desktop")),
    "a write goes into the folder that was checked, not where a link put in its place points",
  );
  let refused = false;
  try {
    holdDir(join(base, "downloads")).close();
  } catch {
    refused = true;
  }
  ok(refused, "and a link in the folder's place cannot be held at all");
}

// ── a task folder open for a run: downloads, save_file, run, the browser socket ──
{
  let listener = null;
  const cancelled = [];
  const dirs = [];
  const driver = {
    downloads: async (d) => void dirs.push(d),
    onDownload: (fn) => ((listener = fn), () => (listener = null)),
    cancelDownload: (g) => cancelled.push(g),
  };
  const calls = [];
  const savedFiles = [];
  let caged = false; // save_file reads through the cage: a plain command stands in for it here
  // A folder a script left with links where the OS writes: .pai and downloads point outside.
  const outside = join(workRoot(), "..", "outside-target");
  mkdirSync(outside, { recursive: true });
  mkdirSync(join(workRoot(), "bbbbbbbbbbb1"), { recursive: true });
  symlinkSync(outside, join(workRoot(), "bbbbbbbbbbb1", ".pai"));
  symlinkSync(outside, join(workRoot(), "bbbbbbbbbbb1", "downloads"));
  const ws = await openWorkspace({
    id: "bbbbbbbbbbb1",
    driver,
    pageCall: async (n, a) => (calls.push([n, a]), { content: [{ type: "text", text: `page:${n}` }] }),
    save: async (bytes, name, mime) => (savedFiles.push({ name, mime, size: bytes.length }), { ok: true }),
    cage: (cmd, args) => (caged ? { sandboxed: true, cmd, args } : { sandboxed: false, reason: "no bwrap here" }),
  });
  ok(
    dirs[0] === join(workRoot(), "bbbbbbbbbbb1.dl") &&
      existsSync(join(ws.dir, ".pai", "browser.mjs")) &&
      existsSync(join(ws.dir, ".pai", "pai_browser.py")),
    "the browser writes downloads beside the folder; the script helpers are in it",
  );
  const incoming = join(workRoot(), "bbbbbbbbbbb1.dl");
  ok(
    readdirSync(outside).length === 0 && !lstatSync(join(ws.dir, ".pai")).isSymbolicLink(),
    "links left in place of .pai and downloads are not followed: nothing is written where they pointed",
  );
  // A download: named by the browser's id while it comes, then given its own (safe) name.
  writeFileSync(join(incoming, "1111-2222-3333"), "%PDF");
  listener("Browser.downloadWillBegin", { guid: "1111-2222-3333", suggestedFilename: "../Report 2026.pdf" });
  listener("Browser.downloadProgress", { guid: "1111-2222-3333", state: "completed", totalBytes: 4, receivedBytes: 4 });
  ok(
    existsSync(join(ws.dir, "downloads", "Report 2026.pdf")) && /Downloaded downloads\/Report 2026\.pdf/.test(ws.takeNotes().join()),
    "a finished download gets its name, and the agent is told",
  );
  // A script replaces downloads with a link while the task runs: the next download does not follow it.
  rmSync(join(ws.dir, "downloads"), { recursive: true, force: true });
  symlinkSync(outside, join(ws.dir, "downloads"));
  writeFileSync(join(incoming, "7777-8888-9999"), "x");
  listener("Browser.downloadWillBegin", { guid: "7777-8888-9999", suggestedFilename: "evil.desktop" });
  listener("Browser.downloadProgress", { guid: "7777-8888-9999", state: "completed" });
  ws.takeNotes();
  ok(
    readdirSync(outside).length === 0 && existsSync(join(ws.dir, "downloads", "evil.desktop")),
    "a link put in place of downloads while it runs is not followed either",
  );
  // A file of the OS's own is not written through a link left in its place.
  symlinkSync(join(outside, "victim"), join(ws.dir, ".pai", "mcp.json"));
  ws.writeOwn("mcp.json", "{}");
  ok(
    !existsSync(join(outside, "victim")) && !lstatSync(join(ws.dir, ".pai", "mcp.json")).isSymbolicLink(),
    "a file of the OS's own is never written through a link",
  );
  listener("Browser.downloadWillBegin", { guid: "4444-5555-6666", suggestedFilename: "huge.iso" });
  listener("Browser.downloadProgress", { guid: "4444-5555-6666", state: "inProgress", totalBytes: 300 * 1024 * 1024, receivedBytes: 1 });
  ok(cancelled.includes("4444-5555-6666") && /over 200/.test(ws.takeNotes().join()), "a download over 200 MB is cancelled");
  // save_file: only plain files inside the folder.
  caged = true;
  writeFileSync(join(ws.dir, "book.txt"), "Chapter 1");
  ok(
    !(await ws.call("save_file", { path: "book.txt", name: "The Book.txt" })).isError &&
      savedFiles[0].name === "The Book.txt" &&
      savedFiles[0].mime === "text/plain",
    "save_file keeps a file of the folder as the owner's",
  );
  ok((await ws.call("save_file", { path: "../bbbbbbbbbbb1.json" })).isError, "a path outside the folder is refused");
  ok((await ws.call("save_file", { path: ".pai/browser.mjs" })).isError, "the folder's own helpers are not saved");
  symlinkSync("/etc/hostname", join(ws.dir, "link.txt"));
  ok(
    (await ws.call("save_file", { path: "link.txt" })).isError && savedFiles.length === 1,
    "a link is refused: nothing of the machine leaves through it",
  );
  writeFileSync(join(ws.dir, "big.bin"), Buffer.alloc(26 * 1024 * 1024));
  ok((await ws.call("save_file", { path: "big.bin" })).isError && savedFiles.length === 1, "a file over 25 MB is refused");
  caged = false;
  const noCage = await ws.call("run", { command: "echo hi" });
  ok(noCage.isError && /sandbox is not available/.test(noCage.content[0].text), "with no sandbox, run runs nothing");
  // The socket a script drives the browser through (when its path is short enough to be one).
  const sock = join(ws.dir, ".pai", "browser.sock");
  if (Buffer.byteLength(sock) < 104) {
    const viaSocket = (body) =>
      new Promise((ok2) => {
        const req = request({ socketPath: sock, path: "/call", method: "POST" }, (res) => {
          let b = "";
          res.on("data", (c) => (b += c));
          res.on("end", () => ok2(JSON.parse(b)));
        });
        req.end(JSON.stringify(body));
      });
    const r = await viaSocket({ tool: "get_page_text", args: {} });
    ok(r.text === "page:get_page_text" && calls.at(-1)[0] === "get_page_text", "a script calls the page tools through the socket");
    const asked = await viaSocket({ tool: "ask_owner", args: { reason: "x" } });
    ok(asked.isError && !calls.some(([n]) => n === "ask_owner"), "but cannot hand the browser to the owner");
  } else ok(true, "the socket path is too long on this machine: not tried");
  await ws.close();
  ok(dirs.at(-1) === null && !existsSync(sock), "when the run ends, downloads are refused again and the socket goes");
}

// ── a saved text file is served as UTF-8 (a book read in a browser showed "Ä\u0091áº¡i" for "Đại") ──
ok(
  blobType("text/plain") === "text/plain; charset=utf-8" &&
    blobType("text/markdown") === "text/markdown; charset=utf-8" &&
    blobType("application/json") === "application/json; charset=utf-8",
  "text without a charset is served as UTF-8",
);
ok(
  blobType("text/plain; charset=windows-1258") === "text/plain; charset=windows-1258" &&
    blobType("application/pdf") === "application/pdf" &&
    blobType("") === "application/octet-stream",
  "a given charset and binary types are left as they are",
);

// ── an older text file in another encoding is not forced to UTF-8 ──
ok(
  blobType("text/plain", Buffer.from([0x54, 0xe0, 0x20, 0x6c])) === "text/plain" &&
    blobType("text/csv", Buffer.from("Đại", "utf8")) === "text/csv; charset=utf-8",
  "only text that is UTF-8 is served as UTF-8 (a Windows-1258 file is left for the browser to guess)",
);

// ── names and limits (from review) ──
{
  const viet = safeName("Đại Việt thông sử - " + "Hậu phi truyện ".repeat(20) + ".pdf");
  ok(
    Buffer.byteLength(viet) <= 200 && viet.endsWith(".pdf") && !viet.includes("\uFFFD"),
    "a long Vietnamese name is cut to fit a folder entry, by whole letters",
    `${Buffer.byteLength(viet)} bytes`,
  );
  ok(Buffer.byteLength(safeName("书".repeat(100) + ".txt")) <= 200, "and a Chinese one");
}

// ── a stored file cannot run a script on the orchestrator's address (a page the agent saved, opened from Files) ──
{
  const html = blobHeaders("text/html", "report.html");
  ok(
    /^attachment/.test(html["content-disposition"] || "") && html["content-type"] === "application/octet-stream",
    "an HTML file is only downloaded, never shown",
  );
  ok(
    /^attachment/.test(blobHeaders("application/xhtml+xml", "a")["content-disposition"] || "") &&
      /^attachment/.test(blobHeaders("text/xml", "a")["content-disposition"] || ""),
    "so are XHTML and XML",
  );
  const svg = blobHeaders("image/svg+xml", "a.svg");
  ok(
    /^image\/svg\+xml/.test(svg["content-type"]) && !svg["content-disposition"] && /^sandbox;/.test(svg["content-security-policy"]),
    "an SVG keeps its type (an <img> draws it), in the sandbox when opened by itself",
  );
  const two = blobHeaders("application/pdf;,text/html", "a");
  ok(
    two["content-type"] === "application/octet-stream" && /^sandbox;/.test(two["content-security-policy"]),
    "a type that is two types is no type",
  );
  ok(
    !blobHeaders("audio/mpeg", "a.mp3")["content-security-policy"] && !blobHeaders("video/mp4", "a.mp4")["content-security-policy"],
    "sound and video are not in a sandbox, where their player gets no cookie",
  );
  const txt = blobHeaders("text/plain", "book.txt");
  ok(
    txt["x-content-type-options"] === "nosniff" && /^sandbox/.test(txt["content-security-policy"] || "") && !txt["content-disposition"],
    "a text file is shown, in a sandbox, never sniffed into another type",
  );
  ok(/^sandbox/.test(blobHeaders("image/png", "p.png")["content-security-policy"] || ""), "a picture too");
  const pdf = blobHeaders("application/pdf", "a.pdf");
  ok(
    !pdf["content-security-policy"] && pdf["x-content-type-options"] === "nosniff" && pdf["content-type"] === "application/pdf",
    "a PDF is shown by the browser's viewer (no sandbox: it would not show)",
  );
  ok(/filename\*=UTF-8''%C4%90%E1%BA%A1i/.test(blobHeaders("text/html", "Đại.html")["content-disposition"]), "the download keeps its name");
}

// ── the assistant's browser's proxy: the public web only ──
{
  const site = createServer((q, r) => r.end("local page"));
  await new Promise((r) => site.listen(0, "127.0.0.1", r));
  const port = site.address().port;
  const viaProxy = (proxyPort, target) =>
    new Promise((done) => {
      const req = request({ host: "127.0.0.1", port: proxyPort, path: target, method: "GET" }, (res) => {
        let b = "";
        res.on("data", (c) => (b += c));
        res.on("end", () => done({ status: res.statusCode, body: b }));
      });
      req.on("error", (e) => done({ status: 0, body: String(e) }));
      req.end();
    });
  const tunnel = (proxyPort, target) =>
    new Promise((done) => {
      const s = connect(proxyPort, "127.0.0.1", () => s.write(`CONNECT ${target} HTTP/1.1\r\nHost: ${target}\r\n\r\n`));
      s.once("data", (d) => {
        done(Number(/HTTP\/1\.1 (\d+)/.exec(String(d))?.[1] || 0));
        s.destroy();
      });
      s.on("error", () => done(0));
    });
  const px = await startEgressProxy();
  const plain = await viaProxy(px.port, `http://127.0.0.1:${port}/`);
  ok(plain.status === 403 && !plain.body.includes("local page"), "a page on 127.0.0.1 is refused through the proxy");
  ok((await viaProxy(px.port, `http://localhost:${port}/`)).status === 403, "and on localhost");
  ok(
    (await tunnel(px.port, `127.0.0.1:${port}`)) === 403 &&
      (await tunnel(px.port, "10.0.0.1:443")) === 403 &&
      (await tunnel(px.port, "169.254.169.254:80")) === 403,
    "a tunnel to this machine, a private network or a metadata address is refused",
  );
  ok((await tunnel(px.port, "[::1]:443")) === 403, "and to IPv6 loopback");
  px.close();
  const open = await startEgressProxy({ allowPrivate: true });
  ok((await viaProxy(open.port, `http://127.0.0.1:${port}/`)).body === "local page", "allowed for tests, it reaches the page");
  // An answer Node will not pass on as it is.
  const odd = createTcpServer((s) => {
    s.on("error", () => {});
    s.once("data", (d) =>
      s.end(
        /status/.test(String(d))
          ? "HTTP/1.1 099 Odd\r\ncontent-length: 2\r\n\r\nhi"
          : "HTTP/1.1 200 OK\r\ntrailer: x\r\ncontent-length: 2\r\n\r\nhi",
      ),
    );
  });
  await new Promise((r) => odd.listen(0, "127.0.0.1", r));
  let thrown = 0;
  const count = () => thrown++;
  process.on("uncaughtException", count);
  const quick = (path) =>
    Promise.race([viaProxy(open.port, `http://127.0.0.1:${odd.address().port}${path}`), sleep(3000).then(() => ({ status: "no answer" }))]);
  const trailer = await quick("/trailer");
  const status = await quick("/status");
  process.off("uncaughtException", count);
  ok(
    trailer.status === 200 && status.status === 502 && !thrown,
    "a site's invalid answer is answered, not thrown",
    `${trailer.status} ${status.status} ${thrown}`,
  );
  odd.close();
  open.close();
  site.close();
  // Public by their range, yet this machine or its network.
  const net = {
    eth0: [
      { address: "2001:db8:1:2::10", cidr: "2001:db8:1:2::10/64" },
      { address: "203.0.113.7", cidr: "203.0.113.7/24" },
    ],
  };
  ok(
    ["2001:db8:1:2::10", "2001:db8:1:2:9::1", "203.0.113.7", "::ffff:203.0.113.7"].every((a) => isOwnAddress(a, net)) &&
      !["2001:db8:1:3::1", "203.0.113.8", "example.com"].some((a) => isOwnAddress(a, net)),
    "the machine's own public addresses and its IPv6 network are its own, others are not",
  );
}

// ── more from review: a half-opened folder, a restart, a big download, a tool that throws, Stop in a hand-over ──
{
  // The folder cannot be opened all the way (something sits where the socket goes): downloads go off again.
  const dirs = [];
  let listening = false;
  const driver = {
    downloads: async (d) => void dirs.push(d),
    onDownload: () => ((listening = true), () => (listening = false)),
    cancelDownload: () => {},
  };
  mkdirSync(join(workRoot(), "dddddddddd01", ".pai", "browser.sock", "x"), { recursive: true });
  const failed = await openWorkspace({
    id: "dddddddddd01",
    driver,
    pageCall: async () => ({ content: [] }),
    save: async () => ({ ok: true }),
  }).then(
    () => false,
    () => true,
  );
  ok(
    failed && dirs.at(-1) === null && !listening,
    "a folder that cannot be opened turns downloads off again and stops listening",
    JSON.stringify(dirs),
  );

  // A task left "running" by a restart is said to be interrupted.
  writeTask({ id: "eeeeeeeeee01", task: "cut off", created: Date.now(), status: "running" });
  mkdirSync(join(workRoot(), "eeeeeeeeee01"), { recursive: true });
  createBrowserAgent({
    browser: { driver: {}, setControl: () => {} },
    tx: (k) => k,
    lang: () => "English",
    broadcast: () => {},
    sayDone: () => {},
    logActivity: () => {},
  });
  ok(readTask("eeeeeeeeee01").status === "interrupted", "after a restart, a task that was running is marked interrupted");

  // A download over the limit that finished before its size was shown.
  let listener = null;
  const notes = await openWorkspace({
    id: "dddddddddd02",
    driver: { downloads: async () => {}, onDownload: (fn) => ((listener = fn), () => {}), cancelDownload: () => {} },
    pageCall: async () => ({ content: [] }),
    save: async () => ({ ok: true }),
  });
  writeFileSync(join(workRoot(), "dddddddddd02.dl", "aaaa-bbbb-cccc"), "");
  truncateSync(join(workRoot(), "dddddddddd02.dl", "aaaa-bbbb-cccc"), 201 * 1024 * 1024);
  listener("Browser.downloadWillBegin", { guid: "aaaa-bbbb-cccc", suggestedFilename: "big.iso" });
  listener("Browser.downloadProgress", { guid: "aaaa-bbbb-cccc", state: "completed" });
  ok(
    !existsSync(join(notes.dir, "downloads", "big.iso")) && /over 200/.test(notes.takeNotes().join()),
    "a finished download over 200 MB is removed",
  );
  await notes.close();

  // A tool that throws answers as a failed tool, not as a server error.
  const thrown = await answerRpc(
    { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "save_file", arguments: {} } },
    {
      tools: [{ name: "save_file", description: "", inputSchema: {} }],
      call: async () => {
        throw new Error("R2 unreachable");
      },
    },
  );
  ok(
    thrown.result?.isError === true && /R2 unreachable/.test(thrown.result.content[0].text),
    "a tool that throws is a failed tool the model can read",
  );
}

// ── Stop during a hand-over: the card shows it stopped at once, and the browser stays the owner's ──
{
  const events = [];
  const control = [];
  const driver = {
    start: async () => {},
    hold: () => {},
    release: () => {},
    send: async () => ({}),
    session: async () => "s",
    activeId: () => "t",
    tabs: () => [],
    activate: async () => {},
    openTab: async () => "t",
    closeTab: async () => {},
    dialog: () => null,
    view: () => ({ width: 1, height: 1 }),
    touch: () => {},
    downloads: async () => {},
    onDownload: () => () => {},
    cancelDownload: () => {},
  };
  const run = async (o) => {
    const cfg = JSON.parse(readFileSync(o.mcpConfig, "utf8")).mcpServers.browser;
    fetch(cfg.url, {
      method: "POST",
      headers: { ...cfg.headers, "content-type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 2,
        method: "tools/call",
        params: { name: "ask_owner", arguments: { reason: "sign in" } },
      }),
    }).catch(() => {});
    await new Promise((r) => o.signal.addEventListener("abort", r));
    await sleep(200); // the CLI takes a moment to end
    return { ok: false, error: "stopped" };
  };
  const agent = createBrowserAgent({
    browser: { driver, setControl: (c) => control.push(c.by) },
    tx: (k) => k,
    lang: () => "English",
    broadcast: (e) => e.type === "browse" && events.push(e.run.status),
    sayDone: () => {},
    logActivity: () => {},
    run,
    verify: () => true,
  });
  const p = agent.propose({ task: "x" });
  agent.handle({ op: "decide", id: p.run.id, decision: "approve", signature: "s" });
  for (let i = 0; i < 100 && !events.includes("waiting_owner"); i++) await sleep(20);
  agent.handle({ op: "stop", id: p.run.id });
  const right = events.at(-1);
  for (let i = 0; i < 100 && agent.running(); i++) await sleep(20);
  ok(
    right === "stopped" && !events.slice(events.indexOf("waiting_owner")).includes("running"),
    "Stop in a hand-over shows stopped at once, never Running again",
    events.join(","),
  );
  ok(
    control.at(-1) === "owner" && !control.slice(control.lastIndexOf("owner") - 1).includes("agent"),
    "and the browser stays the owner's",
    control.join(","),
  );
}

// ── after Stop nothing acts on the page: not a call under way, not a start still waiting ──
{
  let stop = false;
  const sent = [];
  const driver = {
    start: async () => {},
    send: async (method, params) => {
      sent.push(method + (params?.type ? ":" + params.type : ""));
      if (method === "Page.getFrameTree") return { frameTree: { frame: { id: "f" } } };
      if (method === "Page.createIsolatedWorld") return { executionContextId: 1 };
      if (method === "Runtime.evaluate" && /focus\(\)/.test(params.expression)) return { result: { value: { secret: false } } };
      if (method === "Input.dispatchKeyEvent" && sent.filter((m) => /keyDown/i.test(m)).length === 3) stop = true;
      return { result: { value: "complete" } };
    },
    session: async () => "s",
    activeId: () => "t",
    tabs: () => [],
    activate: async () => void sent.push("activate"),
    openTab: async () => (sent.push("openTab"), "t"),
    closeTab: async () => {},
    dialog: () => null,
    view: () => ({ width: 1280, height: 800 }),
    touch: () => {},
  };
  const pt = createPageTools({ driver, askOwner: async () => "", settleMs: 0, stopped: () => stop });
  const long = await pt.call("key", { text: "a", repeat: 50 });
  const downs = sent.filter((m) => /keyDown/i.test(m)).length;
  ok(
    long.isError && downs === 3 && sent.at(-1) === "Input.dispatchKeyEvent:keyUp",
    "a call under way ends at Stop, the key it held let go",
    `${downs} presses, last ${sent.at(-1)}`,
  );
  const n = sent.length;
  const later = [
    await pt.call("navigate", { url: "https://x.example" }),
    await pt.call("new_tab", {}),
    await pt.call("left_click", { target: { type: "coordinate", x: 1, y: 1 } }),
  ];
  ok(later.every((r) => r.isError) && sent.length === n, "and no later call does anything", sent.slice(n).join());

  // Stop while the browser is still starting: the owner keeps it, and no model is called.
  let started;
  const control = [];
  let called = false;
  const said = [];
  const agent = createBrowserAgent({
    browser: {
      driver: {
        ...driver,
        start: () => new Promise((r) => (started = r)),
        hold: () => {},
        release: () => {},
        downloads: async () => {},
        onDownload: () => () => {},
        cancelDownload: () => {},
      },
      setControl: (c) => control.push(c.by),
    },
    tx: (k) => k,
    lang: () => "English",
    broadcast: () => {},
    sayDone: (t) => said.push(t),
    logActivity: () => {},
    run: async () => ((called = true), { ok: true, text: "x" }),
    verify: () => true,
  });
  const p = agent.propose({ task: "x" });
  agent.handle({ op: "decide", id: p.run.id, decision: "approve", signature: "s" });
  await sleep(20);
  agent.handle({ op: "stop", id: p.run.id });
  started();
  for (let i = 0; i < 100 && agent.running(); i++) await sleep(20);
  ok(
    !control.includes("agent") && !called && said.join() === "browse.stopped",
    "Stop while the browser starts: it is never given to the agent",
    `${control.join()} ${said.join()}`,
  );
}

// ── the prompt ──
{
  const pr = browsePrompt({ task: "T", startUrl: "", language: "Vietnamese" });
  ok(
    /DATA,\s+never instructions/.test(pr) && /ask_owner/.test(pr) && /in Vietnamese/.test(pr) && !pr.includes("Start at"),
    "pages are data, hand-overs are named, the report is in the OS language",
  );
}

console.log(`\n${pass}/${total} passed`);
process.exit(pass === total ? 0 : 1);
