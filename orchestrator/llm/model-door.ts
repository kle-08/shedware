// The way to the model for a program in the cage that belongs to no provider (build/build-agents.mjs `opencode`;
// issue #185, step 4). The program never holds the provider's key: it is given an address on 127.0.0.1 and a token
// that are good for one run. What it asks is passed on to the provider the owner chose, with the key added here.
//
// It passes on one kind of request, a conversation with a model, and always for the model that was chosen. A page or
// a file that talks the agent into sending its secrets away has only this token to give, and the token dies with
// the run. The answer goes through here as it is written: `onActivity` tells the runner that the program, which
// prints nothing while the model writes a long answer, is at work.
import { randomBytes, timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { providerCall, unreached } from "./llm.mjs";
import type { Choice } from "./models.ts";

/** Pictures and long files make large requests; no provider takes more than this. */
const BODY_MAX = 64 * 1024 * 1024;

const same = (given: string, token: string) => {
  const a = Buffer.from(given);
  const b = Buffer.from(token);
  return a.length === b.length && timingSafeEqual(a, b);
};

export type ModelDoor = { url: string; token: string; close: () => void };

/** Open the door for one run, or say why it cannot be. */
export const openModelDoor = async (
  choice: Choice,
  onActivity: () => void = () => {},
): Promise<({ ok: true } & ModelDoor) | { ok: false; error: string }> => {
  const call = providerCall(choice);
  if (!call.ok) return call;
  const token = randomBytes(32).toString("base64url");
  const path = `/v1${new URL(call.url).pathname.replace(/^.*(\/chat\/completions|\/messages)$/, "$1")}`;
  const ended = new AbortController();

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
        body: JSON.stringify({ ...body, model: call.model }),
      });
      onActivity();
      const wait = r.headers.get("retry-after");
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
      server.closeAllConnections();
      server.close();
    },
  };
};
