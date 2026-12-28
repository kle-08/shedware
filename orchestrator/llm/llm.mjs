// One provider-pluggable COMPLETION surface for the OS "brain" calls (master, distill, data-edit,
// export, file-organize, docread, improver, feedback). These were hardwired to `claude -p` — the #1
// OSS lock-in. This is the completion sibling of the build-agent adapter (build-agents.mjs): same idea,
// pick a backend, default to the status quo. DEFAULT = claude-cli (byte-equivalent to the old inline
// spawn), so NOTHING changes until the owner configures a provider.
//
// Providers:
//   claude-cli — the logged-in Claude Code CLI (no key). The default.
//   anthropic  — Anthropic Messages API (vault key "anthropic"|"ANTHROPIC"|"ANTHROPIC_API_KEY").
//   openai     — ANY OpenAI-compatible /chat/completions endpoint: OpenAI, Ollama, LM Studio,
//                OpenRouter, Groq, LiteLLM, vLLM… (base_url + optional vault key). Covers local + hosted.
//
// complete({ prompt, model, json, system, maxTokens, timeoutMs, provider, baseUrl, keyName, images })
//   -> { ok:true, text } | { ok:false, error }
// `images` ([{ mime, data: base64 }]) are pictures the model is SHOWN with the prompt, inside the message: it
// still has no tool and reads no file.
// Tool-less by design (prompt-injection boundary) — exactly like the calls it replaces. Callers keep
// doing their own JSON extraction on `text` (the models already return the same shape).
import { agentEnv } from "../lib/child-env.ts";
import { log } from "../lib/log.ts";
import { readVault, readVaultSecret } from "../security/vault.ts";
import { paths } from "../config/paths.ts";
import { spawn } from "node:child_process";
import { readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { homedir } from "node:os";
import { COMPONENT_SYSTEM } from "../prompts/system.ts";

const CFG = paths.keyDir();

/** Read a provider key from the local vault — never leaves this process, never logged. */
export const loadSecret = (name) => {
  const vault = readVault();
  // B3: the environment is consulted only when there is no readable vault at all, never per key.
  return vault ? vault[name] || null : process.env[`PAI_${String(name).toUpperCase()}_KEY`] || null;
};

// Provider defaults for an OpenAI-compatible endpoint + the vault key names we accept for it.
const OPENAI_BASE = "https://api.openai.com/v1";
const firstSecret = (names) => {
  for (const n of names) {
    const v = loadSecret(n);
    if (v) return v;
  }
  return null;
};

/** Resolve the OS brain provider: env override → providers.json "os" section → default claude-cli.
 *  Pure wrt inputs (reads env + the config file). Shape: { provider, model?, base_url?, key_name? }. */
export const resolveOsProvider = (env = process.env) => {
  if (env.PAI_LLM_PROVIDER) {
    return {
      provider: env.PAI_LLM_PROVIDER,
      model: env.PAI_LLM_MODEL || undefined,
      base_url: env.PAI_LLM_BASE_URL || undefined,
      key_name: env.PAI_LLM_KEY_NAME || undefined,
    };
  }
  const p = join(CFG, "providers.json");
  if (existsSync(p)) {
    try {
      const cfg = JSON.parse(readFileSync(p, "utf8"));
      if (cfg && cfg.os && cfg.os.provider) return cfg.os;
    } catch {
      /* fall through */
    }
  }
  return { provider: "claude-cli" };
};

/** The effective model: for claude-cli honour the caller's shorthand (sonnet/opus/haiku — the previous
 *  behaviour); for an API provider those shorthands are invalid, so the configured model wins. */
export const effectiveModel = (provider, cfgModel, callerModel) =>
  provider === "claude-cli" ? callerModel || cfgModel || "sonnet" : cfgModel || (isCliShorthand(callerModel) ? undefined : callerModel);
// The CLI's short names ("sonnet", "opus[1m]") mean nothing to an API. With no configured model they used to
// be sent as the model id (AUDIT.md B4); now the provider's built-in default applies instead.
const isCliShorthand = (m) => typeof m === "string" && /^(sonnet|opus|haiku|fable|default)(\[[^\]]*\])?$/i.test(m.trim());

// What a tool-less brain call is told when the caller gives no system text of its own: every caller's
// prompt already carries its full instructions, so this only says "do that, nothing else".
const CLI_SYSTEM = COMPONENT_SYSTEM;

/**
 * Arguments for a tool-less `claude -p` call. By default the CLI loads everything a coding session wants —
 * its own long system prompt, every built-in tool's definition, the user's MCP servers and skills, the
 * project's CLAUDE.md and the user's memory — about 37k input tokens that a brain call neither needs nor
 * should see (CLAUDE.md told the master it was "the platform dev agent"). The lean set removes all of it.
 * There is no way back to the old arguments: `PAI_CLI_LEAN=0` did that, and dropped the tool restriction of the
 * master's own call with it (removed 2026-12-13).
 * @param {string} model
 * @param {string} system
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {string[]}
 */
export const claudeCliArgs = (model, system = "", env = process.env, stream = false) => {
  // A message that carries a picture is not plain text: it goes in as one JSON line, and the CLI then answers
  // as a stream of JSON lines too (it accepts the one only with the other).
  const format = stream ? ["--input-format", "stream-json", "--output-format", "stream-json", "--verbose"] : ["--output-format", "json"];
  const base = ["-p", "--model", model || "sonnet", ...format, "--permission-mode", "acceptEdits"];
  return [
    ...base,
    "--tools",
    "",
    "--strict-mcp-config",
    "--disable-slash-commands",
    "--setting-sources",
    "",
    "--system-prompt",
    system || CLI_SYSTEM,
  ];
};

/** The pictures a call may carry: a known picture type and base64 data. Anything else is left out. */
export const usableImages = (images) =>
  (Array.isArray(images) ? images : []).filter(
    (i) => i && /^image\/(png|jpeg|gif|webp)$/.test(i.mime) && typeof i.data === "string" && i.data.length > 0,
  );

/** What the CLI reads on stdin for a message with pictures: one line, the pictures first, then the text. */
export const cliPictureInput = (prompt, images) =>
  JSON.stringify({
    type: "user",
    message: {
      role: "user",
      content: [
        ...images.map((i) => ({ type: "image", source: { type: "base64", media_type: i.mime, data: i.data } })),
        { type: "text", text: prompt },
      ],
    },
  }) + "\n";

/** The final event of a stream of JSON lines (the one a plain call prints alone); null when there is none. */
export const cliStreamResult = (out) => {
  const lines = String(out || "")
    .split("\n")
    .filter(Boolean);
  for (let i = lines.length - 1; i >= 0; i--) {
    try {
      const j = JSON.parse(lines[i]);
      if (j && j.type === "result") return j;
    } catch {
      /* not a JSON line: keep looking */
    }
  }
  return null;
};

// claude-cli: the logged-in Claude Code CLI as a plain completion (tool-less, JSON out).
const callClaudeCli = (prompt, model, timeoutMs, system = "", images = []) =>
  new Promise((resolve) => {
    const env = agentEnv();
    const stream = images.length > 0;
    // Prompt via STDIN, not argv. A large master prompt (full app context — transcript, app list,
    // diagnostics) passed as a CLI arg overflows the OS ARG_MAX and spawn throws E2BIG (reproducible at
    // ~128KB+). claude -p reads the prompt from stdin when given no positional argument. No size limit.
    const a = spawn("claude", claudeCliArgs(model, system, process.env, stream), { env, stdio: ["pipe", "pipe", "pipe"] });
    let out = "",
      err = "",
      timedOut = false;
    a.stdin.on("error", () => {}); // claude may exit before we finish writing -> ignore EPIPE
    a.stdin.end(stream ? cliPictureInput(prompt, images) : prompt);
    a.stdout.on("data", (d) => (out += d));
    a.stderr.on("data", (d) => (err += d));
    const t = setTimeout(() => {
      timedOut = true;
      a.kill("SIGKILL");
    }, timeoutMs);
    a.on("error", (e) => (clearTimeout(t), resolve({ ok: false, error: `provider spawn failed: ${String(e.message || e)}` })));
    a.on("close", (code, signal) => {
      clearTimeout(t);
      // A SIGKILL from our timeout leaves code=null + empty stdout/stderr -> report it as a TIMEOUT, not an
      // empty "provider failed:" (which surfaced to the owner as a useless "chưa hiểu"). The model being
      // overloaded/rate-limited is the usual cause of a >timeout hang with no output.
      if (timedOut)
        return resolve({
          ok: false,
          error: `provider timeout (killed after ${Math.round(timeoutMs / 1000)}s, no output — model overloaded/rate-limited?)`,
        });
      if (code !== 0)
        return resolve({
          ok: false,
          // The CLI says why in its result ("Not logged in · …"), in the middle of a long JSON line.
          error: `provider exited ${code}${signal ? `/${signal}` : ""}: ${String(cliStreamResult(out)?.result || err || out).slice(-200) || "(no output)"}`,
        });
      if (stream) {
        const j = cliStreamResult(out);
        if (!j) return resolve({ ok: false, error: "the model call ended without a result" });
        logUsage("cli:" + (model || "?"), j);
        if (j.is_error) return resolve({ ok: false, error: String(j.result || "the model call reported an error").slice(0, 300) });
        return resolve({ ok: true, text: j.result || "" });
      }
      try {
        const j = JSON.parse(out);
        logUsage("cli:" + (model || "?"), j);
        resolve({ ok: true, text: j.result || "" });
      } catch {
        resolve({ ok: true, text: out });
      }
    });
  });

/**
 * The CLI's own word on its sign-in (`claude auth status`; no model is called), in the environment a call gets, so
 * a key in it counts. "unknown": an older CLI without this command, an answer that cannot be read, or none in time.
 * @param {number} timeoutMs
 * @returns {Promise<"in"|"out"|"missing"|"unknown">}
 */
export const cliSignIn = (timeoutMs) =>
  new Promise((resolve) => {
    const p = spawn("claude", ["auth", "status"], { env: agentEnv(), stdio: ["ignore", "pipe", "ignore"] });
    let out = "";
    const timer = setTimeout(() => p.kill("SIGKILL"), timeoutMs);
    p.stdout.on("data", (d) => (out = (out + d).slice(0, 20000)));
    p.on("error", (e) => {
      clearTimeout(timer);
      resolve(/** @type {NodeJS.ErrnoException} */ (e).code === "ENOENT" ? "missing" : "unknown");
    });
    p.on("close", () => {
      clearTimeout(timer);
      try {
        const { loggedIn } = JSON.parse(out);
        resolve(loggedIn === false ? "out" : loggedIn ? "in" : "unknown");
      } catch {
        resolve("unknown");
      }
    });
  });

/**
 * The one usage line every model call logs. `in` is everything sent; `fresh`, `write` and `read` split it by
 * how it was billed: fresh input, input written to the prompt cache (dearer), input read from it (a tenth of
 * the price). A prompt change that is meant to make the cache work shows up as `read` going up.
 * @param {string} tag which call this was
 * @param {{total_cost_usd?:number, usage?:Object}} ev the provider's final event
 * @returns {string} "" when the event carries no cost (non-claude providers)
 */
export const usageLine = (tag, ev) => {
  if (!ev || ev.total_cost_usd == null) return "";
  const u = ev.usage || {};
  const fresh = u.input_tokens || 0,
    write = u.cache_creation_input_tokens || 0,
    read = u.cache_read_input_tokens || 0;
  return `[usage] ${tag} cost=$${Number(ev.total_cost_usd).toFixed(4)} in=${fresh + write + read} (fresh=${fresh} write=${write} read=${read}) out=${u.output_tokens || 0}`;
};

// Cost/usage visibility: claude -p (json + stream-json) reports total_cost_usd + token usage on its final
// event. Log one line per call (to stderr → `docker logs`) so a run's total spend can be summed. No-op if
// the fields are absent (non-claude providers). The cost is the API-equivalent even on a subscription.
export const logUsage = (tag, ev) => {
  try {
    const line = usageLine(tag, ev);
    if (line) log.info("usage", line.replace(/^\[usage\] /, ""));
  } catch {
    /* never let telemetry break a call */
  }
};

/** The user message's content for the Messages API: the text alone, or the pictures and then the text. */
export const anthropicContent = (prompt, images) =>
  images.length
    ? [
        ...images.map((i) => ({ type: "image", source: { type: "base64", media_type: i.mime, data: i.data } })),
        { type: "text", text: prompt },
      ]
    : prompt;

/** The same for an OpenAI-compatible endpoint: pictures as data URLs. */
export const openAiContent = (prompt, images) =>
  images.length
    ? [...images.map((i) => ({ type: "image_url", image_url: { url: `data:${i.mime};base64,${i.data}` } })), { type: "text", text: prompt }]
    : prompt;

const callAnthropic = async (prompt, model, { system, maxTokens, timeoutMs, images = [] }) => {
  const key = firstSecret(["anthropic", "ANTHROPIC", "ANTHROPIC_API_KEY"]);
  if (!key) return { ok: false, error: "anthropic key not configured on the VM" };
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const r = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      signal: ctrl.signal,
      headers: { "content-type": "application/json", "x-api-key": key, "anthropic-version": "2023-06-01" },
      body: JSON.stringify({
        model: model || "claude-sonnet-5",
        max_tokens: maxTokens,
        ...(system ? { system } : {}),
        messages: [{ role: "user", content: anthropicContent(prompt, images) }],
      }),
    });
    const j = await r.json();
    const text = Array.isArray(j?.content)
      ? j.content
          .filter((b) => b.type === "text")
          .map((b) => b.text)
          .join("")
      : j?.content?.[0]?.text;
    return text ? { ok: true, text } : { ok: false, error: j?.error?.message || "no text from provider" };
  } catch (e) {
    return { ok: false, error: String(e.name === "AbortError" ? "provider timeout" : e) };
  } finally {
    clearTimeout(t);
  }
};

// Any OpenAI-compatible /chat/completions endpoint (OpenAI, Ollama, LM Studio, OpenRouter, Groq, …).
const callOpenAI = async (prompt, model, { system, json, maxTokens, timeoutMs, baseUrl, keyName, images = [] }) => {
  const base = (baseUrl || OPENAI_BASE).replace(/\/+$/, "");
  const key = firstSecret([keyName || "OPENAI", "OPENAI_API_KEY", "openai"]); // local servers (Ollama) need no key
  const messages = [...(system ? [{ role: "system", content: system }] : []), { role: "user", content: openAiContent(prompt, images) }];
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const r = await fetch(`${base}/chat/completions`, {
      method: "POST",
      signal: ctrl.signal,
      headers: { "content-type": "application/json", ...(key ? { authorization: `Bearer ${key}` } : {}) },
      body: JSON.stringify({
        model: model || "gpt-4o",
        messages,
        max_tokens: maxTokens,
        ...(json ? { response_format: { type: "json_object" } } : {}),
      }),
    });
    const j = await r.json();
    const text = j?.choices?.[0]?.message?.content;
    return typeof text === "string" && text ? { ok: true, text } : { ok: false, error: j?.error?.message || `no text from ${base}` };
  } catch (e) {
    return { ok: false, error: String(e.name === "AbortError" ? "provider timeout" : e) };
  } finally {
    clearTimeout(t);
  }
};

/** One completion from the configured provider (or an explicitly passed one). Tool-less. */
export const complete = async ({
  prompt,
  model,
  json = false,
  system = "",
  maxTokens = 4096,
  timeoutMs = 90000,
  provider,
  baseUrl,
  keyName,
  images,
} = {}) => {
  if (typeof prompt !== "string" || !prompt.trim()) return { ok: false, error: "empty prompt" };
  const shown = usableImages(images);
  const cfg = provider ? { provider, model, base_url: baseUrl, key_name: keyName } : resolveOsProvider();
  const prov = cfg.provider || "claude-cli";
  const mdl = effectiveModel(prov, cfg.model, model);
  const opts = { system, json, maxTokens, timeoutMs, baseUrl: cfg.base_url || baseUrl, keyName: cfg.key_name || keyName, images: shown };
  if (prov === "claude-cli") return callClaudeCli(prompt, mdl, timeoutMs, system, shown);
  if (prov === "anthropic") return callAnthropic(prompt, mdl, opts);
  if (prov === "openai") return callOpenAI(prompt, mdl, opts);
  return { ok: false, error: `unknown LLM provider "${prov}"` };
};
