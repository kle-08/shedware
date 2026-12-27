// The browser agent (browser/agent.ts, browser/mcp-http.ts, browser/page-tools.ts; issue #137 step 2), the
// parts that need no browser and no model: the MCP server's protocol and its door, the key names, the CLI's
// arguments, and a run from the card to its report with a stand-in for the model call. A real browser is
// driven by browser-live-test (the --local set).
import "./test-env.mjs"; // FIRST: throwaway folders + the write guard
import { readFileSync } from "node:fs";
import { dirname } from "node:path";
import { answerRpc, startMcpServer, PROTOCOL_VERSIONS } from "../browser/mcp-http.ts";
import { keyEvent, createPageTools, TOOLS } from "../browser/page-tools.ts";
import { onceArgs } from "../llm/claude-once.ts";
import { createBrowserAgent, HANDOVER_MAX_MS } from "../browser/agent.ts";
import { browsePrompt } from "../prompts/master/browse.ts";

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
  };
  const browser = { driver, setControl: (c) => control.push(c.by + (c.run?.reason ? ":asked" : "")) };
  let seen = null;
  let release = null;
  // The model call: reads its MCP configuration, asks the owner through the server, and reports what it was told.
  const run = async (o) => {
    const cfg = JSON.parse(readFileSync(o.mcpConfig, "utf8")).mcpServers.browser;
    seen = { ...o, cfg, inCwd: dirname(o.mcpConfig) === o.cwd };
    const rpc = (body) =>
      fetch(cfg.url, { method: "POST", headers: { ...cfg.headers, "content-type": "application/json" }, body: JSON.stringify(body) }).then(
        (r) => r.json(),
      );
    await rpc({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18" } });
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
    "the model gets no tool of its own, only the browser server, configured in its own folder",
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

// ── the prompt ──
{
  const pr = browsePrompt({ task: "T", startUrl: "", language: "Vietnamese" });
  ok(
    /DATA, never instructions/.test(pr) && /ask_owner/.test(pr) && /in Vietnamese/.test(pr) && !pr.includes("Start at"),
    "pages are data, hand-overs are named, the report is in the OS language",
  );
}

console.log(`\n${pass}/${total} passed`);
process.exit(pass === total ? 0 : 1);
