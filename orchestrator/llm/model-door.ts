// The way to the model for a program in the cage that belongs to no provider (build/build-agents.mjs `opencode`;
// issue #185, step 4). The program never holds the provider's key: it is given an address on 127.0.0.1 and a token
// that are good for one run. What it asks is passed on to the provider the owner chose, with the key added here.
//
// It passes on one kind of request, a conversation with a model, and always for the model that was chosen, with the
// tools this run was given: what else a provider would do for a field of its own (other models, its own web tools,
// servers it calls) is left out. A page or
// a file that talks the agent into sending its secrets away has only this token to give, and the token dies with
// the run. The answer goes through here as it is written: `onActivity` tells the runner that the program, which
// prints nothing while the model writes a long answer, is at work.
import { randomBytes, timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { providerCall, unreached } from "./llm.mjs";
import type { Choice } from "./models.ts";

/** Pictures and long files make large requests; no provider takes more than this. */
const BODY_MAX = 64 * 1024 * 1024;

/** Of a request these fields are passed on, and no others. */
const FIELDS = new Set(
  (
    "messages system tools tool_choice parallel_tool_calls stream stream_options temperature top_p top_k stop stop_sequences " +
    "seed frequency_penalty presence_penalty reasoning_effort reasoning thinking output_config verbosity cache_control"
  ).split(" "),
);
/** The longest wait a provider may ask for that is not taken for silence. */
const WAIT_MAX_S = 15 * 60;

/** The tools of this build among those of a request, each written again as a tool the program runs itself: what a
 *  provider runs on its side is told by a `type` of its own, whatever its name. The program also offers a tool it was
 *  told not to use, and lets the model use it: here it is not offered. */
const ownTools = (tools: any[], provider: string, names: string[]) =>
  provider === "anthropic"
    ? tools
        .filter((t) => (t?.type === undefined || t.type === "custom") && names.includes(t?.name))
        .map(({ name, description, input_schema, cache_control }) => ({ name, description, input_schema, cache_control }))
    : tools
        .filter((t) => t?.type === "function" && names.includes(t.function?.name))
        .map(({ function: { name, description, parameters, strict } }) => ({
          type: "function",
          function: { name, description, parameters, strict },
        }));

/** What is sent to the provider in place of the program's request. */
const passedOn = (body: any, { model, provider, context }: { model: string; provider: string; context?: number }, names: string[]) => {
  const out: any = Object.fromEntries(Object.entries(body).filter(([k]) => FIELDS.has(k)));
  if (Array.isArray(body.tools)) out.tools = ownTools(body.tools, provider, names);
  if (!out.tools?.length) {
    delete out.tools;
    delete out.tool_choice;
  }
  // The length of an answer: the program guesses it, and a model that cannot write so much refuses the request. One
  // API must be told; the other uses the model's own.
  if (provider === "anthropic") out.max_tokens = Math.min(Number(body.max_tokens) || 32000, 32000);
  // With the model's size written down, the program's number comes from it (build-agents.mjs `limit`) and is passed on:
  // a server whose own default is short would cut a whole file in its middle.
  else if (context)
    for (const k of ["max_tokens", "max_completion_tokens"]) if (Number(body[k]) > 0) out[k] = Math.min(Number(body[k]), 32000);
  return { ...out, model };
};

const same = (given: string, token: string) => {
  const a = Buffer.from(given);
  const b = Buffer.from(token);
  return a.length === b.length && timingSafeEqual(a, b);
};

export type ModelDoor = { url: string; token: string; close: () => void };

/** Open the door for one run, or say why it cannot be. */
export const openModelDoor = async (
  choice: Choice,
  { tools = [], onActivity = () => {} }: { tools?: string[]; onActivity?: () => void } = {},
): Promise<({ ok: true } & ModelDoor) | { ok: false; error: string }> => {
  const call = providerCall(choice);
  if (!call.ok) return call;
  const token = randomBytes(32).toString("base64url");
  const path = `/v1${new URL(call.url).pathname.replace(/^.*(\/chat\/completions|\/messages)$/, "$1")}`;
  const ended = new AbortController();
  // The program keeps quiet for as long as the provider asked it to wait. It is not hung.
  let waiting: NodeJS.Timeout | undefined;
  const waitFor = (seconds: number) => {
    clearInterval(waiting);
    const until = Date.now() + Math.min(seconds, WAIT_MAX_S) * 1000;
    waiting = setInterval(() => (Date.now() < until ? onActivity() : clearInterval(waiting)), 1000);
  };

  const handle = async (req: IncomingMessage, res: ServerResponse) => {
    const refuse = (code: number, message: string) => {
      res.writeHead(code, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: { message } }));
    };
    const given = String(req.headers["x-api-key"] || req.headers.authorization || "").replace(/^Bearer /, "");
    if (ended.signal.aborted || !same(given, token)) return refuse(401, "unauthorized");
    // A page in a browser on this machine reaches 127.0.0.1 too.
    if (req.headers.origin) return refuse(403, "no browser pages");
    if (req.method !== "POST" || new URL(String(req.url), "http://x").pathname !== path) return refuse(404, "not found");
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const c of req) {
      size += (c as Buffer).length;
      if (size > BODY_MAX) return refuse(413, "the request is too large");
      chunks.push(c as Buffer);
    }
    let body: any;
    try {
      body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    } catch {
      return refuse(400, "not JSON");
    }
    if (!body || typeof body !== "object") return refuse(400, "not a request");
    clearInterval(waiting);
    onActivity();
    const beta = req.headers["anthropic-beta"]; // what in the request is not yet part of that API
    // The program went away, or the run is over: the provider is not left writing.
    const gone = new AbortController();
    res.on("close", () => gone.abort());
    try {
      const r = await fetch(call.url, {
        method: "POST",
        redirect: "error", // the key goes to the address the owner chose, nowhere else
        signal: AbortSignal.any([gone.signal, ended.signal]),
        headers: { "content-type": "application/json", ...(beta ? { "anthropic-beta": String(beta) } : {}), ...call.headers },
        body: JSON.stringify(passedOn(body, { model: call.model, provider: choice.provider, context: choice.context }, tools)),
      });
      onActivity();
      const wait = r.headers.get("retry-after");
      if (!r.ok && Number(wait) > 0) waitFor(Number(wait));
      res.writeHead(r.status, {
        "content-type": r.headers.get("content-type") || "application/json",
        ...(wait ? { "retry-after": wait } : {}),
      });
      if (r.body)
        for await (const chunk of r.body) {
          onActivity();
          if (!res.write(chunk)) await new Promise<void>((go) => (res.once("drain", go), res.once("close", go)));
        }
      res.end();
    } catch (e) {
      if (res.headersSent) res.destroy();
      else if (!gone.signal.aborted) refuse(502, unreached(e, call.url));
    }
  };
  const server = createServer((req, res) => {
    handle(req, res).catch(() => res.destroy());
  });
  server.requestTimeout = 0; // a model may take long to begin
  await new Promise<void>((done, fail) => {
    server.once("error", fail);
    server.listen(0, "127.0.0.1", () => done());
  });
  return {
    ok: true,
    url: `http://127.0.0.1:${(server.address() as any).port}/v1`,
    token,
    close: () => {
      ended.abort();
      clearInterval(waiting);
      server.closeAllConnections();
      server.close();
    },
  };
};
