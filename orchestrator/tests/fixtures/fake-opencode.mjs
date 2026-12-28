#!/usr/bin/env node
// A stand-in for `opencode` in the cage: reads the prompt from stdin and its configuration from its home, asks the
// model once through the address it is given, writes what it saw, and prints lines like the real one.
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
let prompt = "";
for await (const c of process.stdin) prompt += c;
const config = readFileSync(`${process.env.XDG_CONFIG_HOME}/opencode/opencode.json`, "utf8");
const { settings } = JSON.parse(config).providers.os;
const print = (o) => console.log(JSON.stringify(o));
const r = await fetch(`${settings.baseURL}/chat/completions`, {
  method: "POST",
  headers: { authorization: `Bearer ${settings.apiKey}` },
  body: JSON.stringify({ model: "model", messages: [{ role: "user", content: prompt }] }),
});
const text = await r.text();
writeFileSync(
  "saw.json",
  JSON.stringify({ argv: process.argv.slice(2), prompt, config, env: process.env, home: readdirSync(process.env.HOME), text }),
);
if (!r.ok) {
  print({ type: "error", error: { type: "provider.auth", message: JSON.parse(text).error.message } });
  process.exit(1);
}
print({ type: "tool_use", part: { tool: "write", state: { status: "completed", input: { path: "src/app.js" } } } });
