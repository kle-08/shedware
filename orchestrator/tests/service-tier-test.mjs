// Tests for the service tier's "can be operated" layer: manifest parsing (connector / [config]),
// placeholder rejection, the source store, and the master's service tools. Pure — no podman, no agent.
// Run: node orchestrator/tests/service-tier-test.mjs
import "./test-env.mjs"; // FIRST: throwaway folders + the write guard
import { mkdtempSync, writeFileSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseEnvelope, envelopeProblems } from "../build/service-build.mjs";
import { saveServiceSource, readServiceSource, hasServiceSource, serviceSourceDir } from "../runtime/services.mjs";
import { validatePlan } from "../master/master.mjs";
import { serviceBucketOp, normalizeBucketGrant, createBucketSocketServer } from "../runtime/service-bucket.mjs";
import { request as httpRequest } from "node:http";

// An in-memory S3-ish bucket behind a fake fetch (path-style: /<bucket>/<key>). Never a real bucket.
const fakeBucket = (store = new Map()) => {
  const calls = [];
  const fetchImpl = async (url, opts) => {
    const u = new URL(url);
    const key = decodeURIComponent(u.pathname.split("/").slice(2).join("/"));
    calls.push({ method: opts.method, key });
    const res = (status, body = "", headers = {}) => ({
      ok: status >= 200 && status < 300,
      status,
      headers: { get: (h) => headers[h.toLowerCase()] ?? null },
      text: async () => body,
      arrayBuffer: async () => Buffer.from(body),
    });
    if (opts.method === "GET" && !key) {
      const prefix = u.searchParams.get("prefix") || "";
      return res(
        200,
        "<ListBucketResult>" +
          [...store.keys()]
            .filter((k) => k.startsWith(prefix))
            .map((k) => `<Contents><Key>${k}</Key></Contents>`)
            .join("") +
          "</ListBucketResult>",
      );
    }
    if (opts.method === "HEAD")
      return store.has(key) ? res(200, "", { "content-length": String(store.get(key).length), "content-type": "audio/mpeg" }) : res(404);
    if (opts.method === "GET") return store.has(key) ? res(200, store.get(key).toString("utf8")) : res(404);
    if (opts.method === "PUT") {
      store.set(key, Buffer.from(opts.body));
      return res(200);
    }
    return res(405);
  };
  return { store, calls, fetchImpl };
};

const results = [];
const check = (n, c, x = "") => {
  results.push(!!c);
  console.log(`${c ? "ok  " : "FAIL"}  ${n}${x ? "  — " + x : ""}`);
};
const tmp = mkdtempSync(join(tmpdir(), "pai-svc-tier-"));
const ID = "zz-tier-test";

try {
  writeFileSync(
    join(tmp, "service.toml"),
    [
      `name = "TTS"`,
      `port = 8080`,
      ``,
      `[connector]`,
      `name = "tts"`,
      ``,
      `[config]`,
      `VOICE_ID = ""`,
      `MODEL = "eleven_v3"   # default`,
      `MAX_CHARS = 3000`,
      ``,
      `[capabilities.net]`,
      `hosts = ["api.elevenlabs.io", "r2.cloudflarestorage.com"]`,
      ``,
      `[capabilities.secrets]`,
      `env = ["R2_BUCKET", "R2_SECRET_ACCESS_KEY"]`,
    ].join("\n"),
  );
  const env = parseEnvelope(tmp);
  check("connector name parsed", env.connector === "tts");
  check(
    "[config] defaults parsed (quoted, empty, bare)",
    env.config?.VOICE_ID === "" && env.config?.MODEL === "eleven_v3" && env.config?.MAX_CHARS === "3000",
    JSON.stringify(env.config),
  );
  check("[config] does not swallow the next section", !("hosts" in (env.config || {})) && Object.keys(env.config).length === 3);
  check("net + secrets still parsed", env.net.length === 2 && env.secrets.join() === "R2_BUCKET,R2_SECRET_ACCESS_KEY");
  check("a clean manifest has no problems", envelopeProblems(env).length === 0);

  const bad = envelopeProblems({
    net: ["api.elevenlabs.io", "REPLACE_ACCOUNT_ID.r2.cloudflarestorage.com", "example.com", "localhost"],
    secrets: ["ok_lower"],
    config: { PAI_NET_SOCK: "x" },
  });
  check("placeholder / fake hosts rejected", bad.filter((b) => /capabilities\.net/.test(b)).length === 3, String(bad.length));
  // The owner's own data types are not a service's to ask for, and are never served to one.
  const own = envelopeProblems({ data: { read: ["note", "order"], write: ["utterance"], subscribe: [] } });
  check(
    "an envelope that names the owner's memory or chat is refused",
    own.length === 1 && /"note"/.test(own[0]) && /"utterance"/.test(own[0]) && !/"order"/.test(own[0]),
    own.join(" | ").slice(0, 160),
  );
  check("…a service's own types pass", envelopeProblems({ data: { read: ["order"], write: ["order"], subscribe: [] } }).length === 0);
  {
    const { withoutReservedTypes } = await import("../runtime/capabilities.mjs");
    const g = withoutReservedTypes({ read: ["note", "order", "file"], write: ["utterance", "order"] });
    check(
      "the data socket's grants have the owner's types taken out",
      g.read.join() === "order" && g.write.join() === "order" && g.subscribe.length === 0,
      JSON.stringify(g),
    );
    const { redactSecrets } = await import("../lib/redact.ts");
    const log = "boot ok\nPOST https://api.example.com key=sk-live-0123456789abcdef failed 401\nretry with sk-live-0123456789abcdef";
    const red = redactSecrets(log, { API_KEY: "sk-live-0123456789abcdef", SHORT: "ab", EMPTY: null });
    check(
      "a secret value a service printed is removed before a model reads its log",
      !red.includes("sk-live-0123456789abcdef") && (red.match(/\[secret API_KEY removed\]/g) || []).length === 2 && red.includes("boot ok"),
      red.slice(0, 120),
    );
    check(
      "a value too short to be a secret is left alone (it would blank ordinary words)",
      redactSecrets("abc ab", { SHORT: "ab" }) === "abc ab",
    );
    check(
      "a secret that contains another is removed whole",
      redactSecrets("x=longer-secret-value", { A: "secret-value", B: "longer-secret-value" }) === "x=[secret B removed]",
    );
  }
  check("bad secret name + reserved config key rejected", bad.some((b) => /ok_lower/.test(b)) && bad.some((b) => /PAI_NET_SOCK/.test(b)));

  check("no ws list declared → key absent", !("ws" in env));
  const dWs = mkdtempSync(join(tmpdir(), "pai-svc-tier3-"));
  writeFileSync(
    join(dWs, "service.toml"),
    [
      `port = 8080`,
      `[capabilities.net]`,
      `hosts = ["api.elevenlabs.io"]`,
      `ws = ["speech.platform.bing.com"]`,
      `[config]`,
      `VOICE = "x"`,
    ].join("\n"),
  );
  const eWs = parseEnvelope(dWs);
  check(
    "ws hosts parsed apart from https hosts",
    eWs.ws?.join() === "speech.platform.bing.com" && eWs.net.join() === "api.elevenlabs.io" && envelopeProblems(eWs).length === 0,
  );
  check(
    "placeholder ws host rejected",
    envelopeProblems({ ws: ["wss://speech.example.com/path"] }).some((b) => /ws host/.test(b)),
  );
  rmSync(dWs, { recursive: true, force: true });

  writeFileSync(join(tmp, "plain.toml"), "");
  const d2 = mkdtempSync(join(tmpdir(), "pai-svc-tier2-"));
  writeFileSync(join(d2, "service.toml"), "port = 8080\n");
  const e2 = parseEnvelope(d2);
  check(
    "no connector/config declared → keys absent (old envelope shape)",
    !("connector" in e2) && !("config" in e2) && e2.net.length === 0,
  );
  rmSync(d2, { recursive: true, force: true });

  // bucket capability for services
  const d3 = mkdtempSync(join(tmpdir(), "pai-svc-tier3-"));
  writeFileSync(
    join(d3, "service.toml"),
    `port = 8080\n[capabilities.bucket]\nname = "audio-library"\nread = ["audio/audiobook/"]\nwrite = ["audio/audiobook/"]\n[capabilities.secrets]\nenv = ["R2_BUCKET"]\n`,
  );
  const e3 = parseEnvelope(d3);
  rmSync(d3, { recursive: true, force: true });
  check(
    "[capabilities.bucket] parsed",
    e3.bucket?.name === "audio-library" && e3.bucket.read[0] === "audio/audiobook/" && e3.bucket.write[0] === "audio/audiobook/",
    JSON.stringify(e3.bucket),
  );
  check(
    "bucket cap + storage secrets together is rejected",
    envelopeProblems(e3).some((b) => /storage credentials/.test(b)),
  );
  check(
    "a bucket grant with no prefixes is rejected",
    envelopeProblems({ bucket: { name: "b", read: [], write: [] } }).some((b) => /grants nothing/.test(b)),
  );
  check(
    "bad bucket name / traversal prefix dropped",
    normalizeBucketGrant({ name: "a b" }) === null &&
      normalizeBucketGrant({ name: "b", write: ["../x", "/abs", "ok/"] }).write.join() === "ok/",
  );

  const CFG = { host: "acct.r2.cloudflarestorage.com", bucket: "bk", accessKey: "AK", secretKey: "SK" };
  const GRANT = { read: ["audio/audiobook/"], write: ["audio/audiobook/"] };
  const fb = fakeBucket(
    new Map([
      ["audio/audiobook/Sach A/1.mp3", Buffer.from("OLD")],
      ["audio/music/x.mp3", Buffer.from("M")],
    ]),
  );
  const bop = (op, body, grant = GRANT) => serviceBucketOp({ cfg: CFG, grant, op, body, fetchImpl: fb.fetchImpl });
  const bytes = Buffer.from([0xff, 0xfb, 0x00, 0x80, 0x0d, 0x0a, 0xfe]);
  let r = await bop("list", { prefix: "audio/audiobook/" });
  check("list inside the read prefix", r.ok && r.keys.join() === "audio/audiobook/Sach A/1.mp3");
  r = await bop("list", { prefix: "audio/" });
  check("list of a WIDER prefix refused", !r.ok);
  r = await bop("get", { key: "audio/music/x.mp3" });
  check("get outside the read prefix refused", !r.ok);
  r = await bop("put", { key: "audio/audiobook/Sach A/2.mp3", body_base64: bytes.toString("base64"), content_type: "audio/mpeg" });
  check(
    "put new object stores the exact bytes",
    r.ok && r.bytes === bytes.length && fb.store.get("audio/audiobook/Sach A/2.mp3").equals(bytes),
  );
  r = await bop("put", { key: "audio/audiobook/Sach A/1.mp3", body_base64: bytes.toString("base64") });
  check(
    "put over an existing object refused, old bytes kept",
    !r.ok && r.exists === true && fb.store.get("audio/audiobook/Sach A/1.mp3").toString() === "OLD",
  );
  r = await bop("put", { key: "audio/audiobook/Sach A/1.mp3", body_base64: bytes.toString("base64"), overwrite: true });
  check("overwrite:true replaces it", r.ok && fb.store.get("audio/audiobook/Sach A/1.mp3").equals(bytes));
  r = await bop("put", { key: "audio/music/y.mp3", body: "x" });
  check("put outside the write prefix refused, nothing sent", !r.ok && !fb.store.has("audio/music/y.mp3"));
  r = await bop("put", { key: "audio/audiobook/../../etc", body: "x" });
  check("traversal key refused", !r.ok);
  r = await bop("put", { key: "audio/audiobook/Sach A/3.mp3", body: "" });
  check("empty object refused", !r.ok);
  r = await bop("head", { key: "audio/audiobook/Sach A/9.mp3" });
  check("head of a missing key → exists:false", r.ok && r.exists === false);
  r = await bop("put", { key: "audio/audiobook/Sach A/4.mp3", body: "x" }, { read: [], write: [] });
  check("an empty grant allows nothing", !r.ok);
  check("no response carries the credentials", !JSON.stringify(await bop("list", { prefix: "audio/audiobook/" })).includes("SK"));

  // the same ops over a real unix socket (what a service container actually talks to)
  const sockPath = join(tmp, "b.sock");
  let grantNow = GRANT;
  const ops = [];
  const srv = createBucketSocketServer({
    getGrant: () => grantNow,
    resolveCfg: (name) => (name === "audio-library" ? { ok: true, cfg: CFG } : { ok: false, error: "bucket not registered" }),
    onOp: (op, b, res) => ops.push([op, res.ok]),
    fetchImpl: fb.fetchImpl,
    maxBody: 4096,
  });
  await new Promise((res) => srv.listen(sockPath, res));
  const call = (path, payload, method = "POST") =>
    new Promise((resolve) => {
      const data = Buffer.from(JSON.stringify(payload));
      const q = httpRequest(
        { socketPath: sockPath, path, method, headers: { "content-type": "application/json", "content-length": data.length } },
        (x) => {
          let t = "";
          x.on("data", (c) => (t += c));
          x.on("end", () => resolve({ status: x.statusCode, json: JSON.parse(t) }));
        },
      );
      q.end(data);
    });
  grantNow = { name: "audio-library", ...GRANT };
  let sr = await call("/bucket/put", {
    key: "audio/audiobook/Sach B/1.mp3",
    body_base64: bytes.toString("base64"),
    content_type: "audio/mpeg",
  });
  check("socket: put lands in the bucket", sr.status === 200 && sr.json.ok && fb.store.get("audio/audiobook/Sach B/1.mp3")?.equals(bytes));
  sr = await call("/bucket/list", { prefix: "audio/audiobook/Sach B/" });
  check("socket: list sees it", sr.json.ok && sr.json.keys.length === 1);
  sr = await call("/bucket/delete", { key: "audio/audiobook/Sach B/1.mp3" });
  check("socket: no delete op exists", sr.status === 404);
  sr = await call("/bucket/put", { key: "audio/audiobook/big.mp3", body: "x".repeat(8000) });
  check("socket: oversized request refused", sr.status === 413);
  grantNow = { name: "other", ...GRANT };
  sr = await call("/bucket/list", { prefix: "audio/audiobook/" });
  check("socket: an unregistered bucket is refused", !sr.json.ok && /not registered/.test(sr.json.error));
  check("socket: every op reported to the host log hook", ops.length >= 3);
  await new Promise((res) => srv.close(res));

  // source store
  mkdirSync(join(tmp, "lib"));
  mkdirSync(join(tmp, "node_modules", "x"), { recursive: true });
  mkdirSync(join(tmp, "test"));
  writeFileSync(join(tmp, "server.js"), "// SERVER\n");
  writeFileSync(join(tmp, "lib", "a.js"), "// LIB\n" + "x".repeat(3000));
  writeFileSync(join(tmp, "test", "a.test.js"), "// TEST\n");
  writeFileSync(join(tmp, "README.md"), "# README\n");
  writeFileSync(join(tmp, "package-lock.json"), "{}");
  writeFileSync(join(tmp, "node_modules", "x", "i.js"), "// DEP\n");
  saveServiceSource(ID, tmp);
  check("source saved to the store", hasServiceSource(ID));
  const src = readServiceSource(ID, 100000);
  check(
    "manifest first, README next, tests last",
    src.files[0] === "service.toml" && src.files[1] === "README.md" && src.files.at(-1) === "test/a.test.js",
    src.files.join(","),
  );
  check("node_modules + lock file never included", !src.text.includes("// DEP") && !src.files.includes("package-lock.json"));
  const cut = readServiceSource(ID, 1500);
  check("bounded read reports truncation", cut.truncated && cut.text.length <= 1500, String(cut.text.length));

  // master tools
  const ctx = { apps: [], openApp: null, services: [{ id: "tts-doc-sach" }] };
  const v = (a) => validatePlan({ reply: "x", actions: [a] }, ctx).actions;
  check(
    "modify_service on a known service",
    v({ tool: "modify_service", id: "tts-doc-sach", text: "đọc voice id từ env" })[0]?.tool === "modify_service",
  );
  check("modify_service on an unknown id dropped", v({ tool: "modify_service", id: "nope", text: "x" }).length === 0);
  const cfg = v({ tool: "set_service_config", id: "tts-doc-sach", env: { VOICE_ID: "abc", MAX: 5, "bad key": "x", nested: { a: 1 } } })[0];
  check(
    "set_service_config keeps only valid KEY=scalar pairs",
    cfg && cfg.env.VOICE_ID === "abc" && cfg.env.MAX === "5" && Object.keys(cfg.env).length === 2,
    JSON.stringify(cfg),
  );
  check(
    "set_service_config with nothing valid dropped",
    v({ tool: "set_service_config", id: "tts-doc-sach", env: { "x y": 1 } }).length === 0,
  );
  check(
    "start_service / ask_secrets need a known id",
    v({ tool: "start_service", id: "tts-doc-sach" }).length === 1 &&
      v({ tool: "ask_secrets", id: "tts-doc-sach" }).length === 1 &&
      v({ tool: "ask_secrets", id: "zz" }).length === 0,
  );
} catch (e) {
  check(
    "exception",
    false,
    String((e && e.stack) || e)
      .split("\n")
      .slice(0, 2)
      .join(" "),
  );
} finally {
  rmSync(tmp, { recursive: true, force: true });
  rmSync(serviceSourceDir(ID), { recursive: true, force: true });
}
const passed = results.filter(Boolean).length;
console.log(`\n${passed}/${results.length} checks passed`);
process.exit(passed === results.length ? 0 : 1);
