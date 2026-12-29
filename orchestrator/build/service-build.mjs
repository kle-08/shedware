// Build a CUSTOM service app (Level 2): the agent (Claude Code) writes the server in a worktree,
// the orchestrator builds its image (rootless podman, with a Dockerfile of its own) and runs + health-checks it, re-prompting
// the agent with the REAL build/run logs until it works. Mirrors the WASM buildVerify retry loop +
// the self-check probe, but for containers.
//
// The agent authors files and may run `node` on them INSIDE the bwrap cage (runAgentPrompt always
// cages: fs read-only except the worktree, vault masked) — so it can execute its own tests instead
// of shipping code that never ran. The image build (npm install etc.) + the container run happen in
// rootless podman (no host-fs/secret mount). Reuses runAgentPrompt + services.mjs.
//
// The health check runs a THROWAWAY probe container (never the real id), so modifying a live service
// leaves it running until its next version is proven. The worktree is saved to the source store on
// success, so a service can be read + modified later (modify = seeded from that source).
import { REPO } from "../config/paths.ts";
import { settings } from "../config/settings.ts";
import { paths } from "../config/paths.ts";
import { createHash } from "node:crypto";
import { cpSync, lstatSync, mkdirSync, readFileSync, readdirSync, readlinkSync, rmSync, writeFileSync } from "node:fs";
import { readPlainFile } from "../lib/no-links.ts";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { request as httpRequest } from "node:http";
import { runAgentPrompt } from "./builder.mjs";
import { throwIfCancelled, openAmendWindow } from "./build-control.mjs";
import { normalizeBucketGrant } from "../runtime/service-bucket.mjs";
import { RESERVED_DATA_TYPES } from "../runtime/capabilities.mjs";
import { oldDockerfileIsPlain } from "../runtime/service-packages.ts";
import { buildImage, startService, statusService, serviceLogs, removeProbe, saveServiceSource } from "../runtime/services.mjs";
import { makeT } from "../i18n/i18n.mjs";
import { MESSAGES } from "../i18n/messages/core.mjs";
import { serviceBuildPrompt } from "../prompts/build/service.ts";

const t = makeT(MESSAGES);

// (the repository root is defined once, in config/paths.ts)
const WORKSPACE = paths.workspace();
const TEMPLATE = join(REPO, "template", "service-template");
const TOOLS = "Read,Write,Edit,Bash(node:*)"; // node only, in the cage: run its own tests/scripts.

/** Fresh worktree: the starter template for a new service, or the stored source for a modify. */
const copyTemplate = (id, seedDir) => {
  const dir = join(WORKSPACE, `svc-${id}`);
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  cpSync(seedDir || TEMPLATE, dir, { recursive: true });
  return dir;
};
/** A mark of everything in a folder: has the agent changed anything? (Links are marked by where they point, not read.) */
const markOf = (dir) => {
  const h = createHash("sha256");
  const walk = (d, rel) => {
    for (const name of readdirSync(d).sort()) {
      const p = join(d, name);
      const st = lstatSync(p);
      h.update(`${rel}/${name}\0`);
      if (st.isDirectory()) walk(p, `${rel}/${name}`);
      else h.update(st.isSymbolicLink() ? readlinkSync(p) : st.isFile() ? readFileSync(p) : "");
      h.update("\0");
    }
  };
  walk(dir, "");
  return h.digest("hex");
};
const parsePort = (dir) => {
  try {
    const m = readPlainFile(join(dir, "service.toml"), "utf8").match(/port\s*=\s*(\d+)/);
    return m ? Number(m[1]) : 8080;
  } catch {
    return 8080;
  }
};
// Parse a `key = ["a","b"]` list from a TOML section slice.
const tomlList = (sec, key) => {
  const m = sec.match(new RegExp(key + "\\s*=\\s*\\[([^\\]]*)\\]"));
  return m
    ? m[1]
        .split(",")
        .map((s) => s.trim().replace(/['"]/g, ""))
        .filter(Boolean)
    : [];
};
const sectionAfter = (toml, header) => toml.split(new RegExp("\\[" + header.replace(/\./g, "\\.") + "\\]"))[1] || "";

// Parse [capabilities.data] read/write/subscribe from service.toml (the agent declares what OS data
// types the service may touch). null when it declares none → no data-socket is attached.
const parseDataGrants = (dir) => {
  try {
    const sec = readPlainFile(join(dir, "service.toml"), "utf8").split(/\[capabilities\.data\]/)[1];
    if (!sec) return null;
    const g = { read: tomlList(sec, "read"), write: tomlList(sec, "write"), subscribe: tomlList(sec, "subscribe") };
    return g.read.length || g.write.length || g.subscribe.length ? g : null;
  } catch {
    return null;
  }
};

/**
 * The full capability ENVELOPE a service DECLARES (AI-written request). The owner approves this;
 * the orchestrator then ENFORCES exactly it (data socket serves only these types, only these secret
 * names are injected from the vault, the mediated net socket allows only these hosts). Declaration
 * is self-limiting: under-declaring just gets less, over-declaring is caught at owner approval.
 * @returns {{data:Object|null, secrets:string[], net:string[]}}
 */
export const parseEnvelope = (dir) => {
  let toml = "";
  try {
    toml = readPlainFile(join(dir, "service.toml"), "utf8");
  } catch {
    /* missing or unreadable: keep the default */
  }
  // One section's own lines only (up to the next [header]).
  const own = (header) => sectionAfter(toml, header).split(/\n\s*\[/)[0];
  const connector = (own("connector").match(/^\s*name\s*=\s*["']([A-Za-z0-9_-]{1,40})["']/m) || [])[1] || null;
  // [config] KEY = "default" — non-secret settings the owner can change WITHOUT a rebuild (injected as env).
  const config = {};
  for (const m of own("config").matchAll(/^\s*([A-Z][A-Z0-9_]{0,63})\s*=\s*(?:"([^"\n]*)"|'([^'\n]*)'|([^\s#]+))/gm))
    config[m[1]] = m[2] ?? m[3] ?? m[4] ?? "";
  // [capabilities.bucket] name="<registered bucket id>" read=[prefixes] write=[prefixes]
  const bsec = own("capabilities.bucket");
  const bucket = normalizeBucketGrant({
    name: (bsec.match(/^\s*name\s*=\s*["']([^"'\n]+)["']/m) || [])[1],
    read: tomlList(bsec, "read"),
    write: tomlList(bsec, "write"),
  });
  // [capabilities.net] ws=[hosts] — hosts the service may open a WebSocket (wss) exchange with.
  const wsHosts = tomlList(own("capabilities.net"), "ws");
  return {
    data: parseDataGrants(dir),
    secrets: tomlList(own("capabilities.secrets"), "env"),
    net: tomlList(own("capabilities.net"), "hosts"),
    ...(wsHosts.length ? { ws: wsHosts } : {}),
    ...(bucket ? { bucket } : {}),
    ...(connector ? { connector } : {}),
    ...(Object.keys(config).length ? { config } : {}),
  };
};

/** Things in a declared envelope the owner must never be asked to approve (returned as fix text). */
export const envelopeProblems = (envelope) => {
  const out = [];
  for (const h of envelope.net || []) {
    if (
      !/^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/.test(h) ||
      /replace|example|placeholder|your[-_]|account[-_]?id|changeme|todo/i.test(h)
    ) {
      out.push(
        `[capabilities.net] host "${h}" is a placeholder / not a real hostname. Declare a REAL host. If part of it is owner-specific and unknown to you (an account id, a tenant), declare the fixed PARENT domain instead (e.g. "r2.cloudflarestorage.com") — subdomains of a declared host are allowed.`,
      );
    }
  }
  for (const h of envelope.ws || []) {
    if (
      !/^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/.test(h) ||
      /replace|example|placeholder|your[-_]|account[-_]?id|changeme|todo/i.test(h)
    )
      out.push(
        `[capabilities.net] ws host "${h}" is a placeholder / not a real hostname. Declare the REAL host the wss:// URL uses (no scheme, no path).`,
      );
  }
  if (envelope.bucket && !envelope.bucket.read.length && !envelope.bucket.write.length)
    out.push(
      `[capabilities.bucket] grants nothing: list the key prefixes the service reads and/or writes (read=[...], write=[...]). An empty list is NOT "whole bucket".`,
    );
  if (envelope.bucket && (envelope.secrets || []).some((n) => /^(R2|S3|AWS)_/.test(n)))
    out.push(
      `The service uses [capabilities.bucket] AND asks for storage credentials (${envelope.secrets.filter((n) => /^(R2|S3|AWS)_/.test(n)).join(", ")}). Remove those secrets and every direct storage call — all storage access goes through the bucket socket; the service must hold no storage key.`,
    );
  // The owner's own types (memory, chat, files, the shell): an app is never granted them, and a service is
  // not either. The data socket would have served them on the strength of the approval card alone.
  const d = envelope.data || {};
  const reserved = [
    ...new Set([...(d.read || []), ...(d.write || []), ...(d.subscribe || [])].filter((x) => RESERVED_DATA_TYPES.has(String(x)))),
  ];
  if (reserved.length)
    out.push(
      `[capabilities.data] names ${reserved.map((x) => `"${x}"`).join(", ")}: ${reserved.length > 1 ? "those types belong" : "that type belongs"} to the OS (the owner's memory, files, the chat) and no service is granted ${reserved.length > 1 ? "them" : "it"}. Use a type of this service's own.`,
    );
  for (const n of envelope.secrets || [])
    if (!/^[A-Z][A-Z0-9_]{1,63}$/.test(n)) out.push(`[capabilities.secrets] "${n}" is not a valid env name (UPPER_SNAKE_CASE).`);
  for (const k of Object.keys(envelope.config || {}))
    if (/^PAI_/.test(k) || (envelope.secrets || []).includes(k)) out.push(`[config] key "${k}" collides with a reserved or secret name.`);
  return out;
};
const getPath = (port, path) =>
  new Promise((res) => {
    const r = httpRequest({ host: "127.0.0.1", port, path, method: "GET", timeout: 4000 }, (x) => {
      let b = "";
      x.on("data", (c) => (b += c));
      x.on("end", () => res({ status: x.statusCode || 0, body: b.slice(0, 2000) }));
    });
    r.on("error", () => res({ status: 0, body: "" }));
    r.on("timeout", () => (r.destroy(), res({ status: 0, body: "" })));
    r.end();
  });
/**
 * Ask a running service whether it can actually do its job (GET /readyz — the builder contract).
 * "Container is up" is not "works": a service with no voice id / no secret is up and useless.
 * @returns {Promise<{known: boolean, ready: boolean, missing: string[], detail: string}>}
 */
export const serviceReadiness = async (hostPort) => {
  const r = await getPath(hostPort, "/readyz");
  if (r.status === 0) return { known: true, ready: false, missing: [], detail: t("svc.noAnswer") };
  if (r.status === 404 || r.status === 405) return { known: false, ready: false, missing: [], detail: t("svc.noReadyz") };
  let j = null;
  try {
    j = JSON.parse(r.body);
  } catch {
    /* not there or not valid JSON: keep the default */
  }
  const missing = Array.isArray(j?.missing) ? j.missing.map((x) => String(x).slice(0, 80)).slice(0, 12) : [];
  return { known: true, ready: r.status === 200 && j?.ok !== false, missing, detail: String(j?.detail || "").slice(0, 200) };
};
const getHealth = (port) =>
  new Promise((res) => {
    const r = httpRequest({ host: "127.0.0.1", port, path: "/healthz", method: "GET", timeout: 4000 }, (x) => {
      x.resume();
      res(x.statusCode || 0);
    });
    r.on("error", () => res(0));
    r.on("timeout", () => (r.destroy(), res(0)));
    r.end();
  });

/** What an agent run left is checked even when it failed. One that never began left the starter, which would pass. */
const unlessNotStarted = (e) => {
  if (e?.notStarted) throw e;
};

/**
 * Build + verify a custom service, WITHOUT granting it anything. The health check runs a THROWAWAY
 * probe container GRANTLESS (no secrets, no data/net socket) on the isolated internal network, so it
 * only proves "the server boots + answers /healthz" and never disturbs a running version. The caller
 * shows the returned `envelope` to the owner for approval, and only after an owner device-signature
 * launches it for real WITH the approved grants. (Build before approval is safe: the build sandbox
 * has no host-fs/secret access, and the grantless health run can touch nothing.)
 * `seedDir` = the stored source of an existing service → the agent MODIFIES it instead of starting
 * from the template. On success the worktree is saved to the source store.
 * @returns {Promise<{ok, id, image?, port?, envelope?, error?}>}
 */
export const buildServiceApp = async ({ id, text, version = "1", seedDir = null, onProgress = () => {} }) => {
  // A service from before the OS wrote the Dockerfile: was its own one the starter's ("plain"), or did it
  // install or start something of its own ("own") that the new image may lack? The caller asks the owner then.
  let seedDockerfile = "none";
  let oldDockerfile = null;
  try {
    if (seedDir) {
      oldDockerfile = readPlainFile(join(seedDir, "Dockerfile"), "utf8");
      seedDockerfile = oldDockerfileIsPlain(oldDockerfile) ? "plain" : "own";
    }
  } catch {
    /* no Dockerfile in the stored source, or not a plain file */
  }
  const dir = copyTemplate(id, seedDir);
  const modify = !!seedDir;
  const ROUNDS = settings.num("PAI_SVC_ROUNDS");
  const probeId = `${id}--probe`;
  let lastErr = "";
  try {
    onProgress({ phase: t(modify ? "svc.phase.modify" : "svc.phase.write") });
    // An owner amendment is folded into this first pass while the agent works; `text` is extended too
    // because every fix round re-states the full request.
    const closeAmend = openAmendWindow((t) => {
      text += `\n\nAlso (added by the owner while this was being built): ${t}`;
    });
    const asGiven = markOf(dir);
    // The last agent run, when it failed. A run that failed and left the folder as it was given (a wrong key, a model
    // that cannot call tools) built nothing: the starter, or the service as it was, would pass the checks below.
    let failed = null;
    const agentRun = (fix) =>
      runAgentPrompt(dir, serviceBuildPrompt(text, fix, modify), onProgress, undefined, TOOLS, true).then(
        () => (failed = null),
        (e) => {
          unlessNotStarted(e);
          failed = e;
        },
      );
    const untouched = () =>
      failed && markOf(dir) === asGiven ? { ok: false, error: String(failed.message || failed).slice(0, 300) } : null;
    await agentRun("").finally(closeAmend);
    throwIfCancelled();
    // A new service: there is only the starter to look at. (A change goes on: a stored service that fails a check gets
    // its fix rounds, and the agent another try.)
    if (!modify && untouched()) return untouched();
    for (let round = 0; round < ROUNDS; round++) {
      throwIfCancelled(); // the agent rounds swallow their errors — a cancel stops here, before another build
      const tag = `localhost/pai-${id}:${version}`;
      let fix = "";
      const problems = envelopeProblems(parseEnvelope(dir));
      if (problems.length) {
        lastErr = "manifest: " + problems[0].slice(0, 200);
        fix = `service.toml is NOT acceptable — fix these before anything else:\n- ${problems.join("\n- ")}`;
      } else {
        onProgress({ phase: "build image" });
        const b = await buildImage({ contextDir: dir, id, version });
        if (!b.ok) {
          lastErr = "build: " + b.log.slice(-300);
          fix = `The image build FAILED:\n${b.log.slice(-1500)}\nFix package.json / service.toml / the code. The Dockerfile is the host's: one of yours is not read.`;
        } else {
          const port = parsePort(dir);
          onProgress({ phase: t("svc.phase.probe") });
          // GRANTLESS health run in a probe container: no secrets, no data/net socket — just prove it
          // boots on the isolated network. Real grants are attached only after owner approval.
          const s = await startService({ id: probeId, image: tag, port, memory: "512m", persist: false });
          if (!s.ok) {
            lastErr = "run: " + s.error;
            fix = `The container failed to start: ${s.error}. Fix it.`;
          } else {
            await new Promise((r) => setTimeout(r, 3500));
            const st = await statusService(probeId);
            const health = st.running ? await getHealth(s.hostPort) : 0;
            const ready = st.running ? await serviceReadiness(s.hostPort) : { known: true };
            const logs = await serviceLogs(probeId, 50);
            await removeProbe(probeId);
            if (st.running && health >= 200 && health < 500 && ready.known) {
              if (untouched()) return untouched(); // it passes as it was: nothing was built
              const envelope = parseEnvelope(dir);
              // What was installed is part of what the owner sees and signs (service-packages.ts).
              const p = b.packages;
              if (p.direct.length || p.indirect.length || p.system.length) envelope.packages = p;
              envelope.built = "os"; // its image is the OS's own (runtime/service-packages.ts)
              // An old service's own Dockerfile is not read, and it stays in the stored source as it was, whatever
              // the agent did with it: the source is saved before the owner answers, and after a "no" it is the
              // only record of what the image that goes on running had.
              rmSync(join(dir, "Dockerfile"), { force: true, recursive: true });
              if (oldDockerfile !== null) writeFileSync(join(dir, "Dockerfile"), oldDockerfile);
              throwIfCancelled(); // the stored source is only replaced by a build the owner let finish
              saveServiceSource(id, dir);
              onProgress({ phase: t("svc.phase.awaiting") });
              return { ok: true, id, image: tag, port, envelope, seedDockerfile };
            }
            if (st.running && health >= 200 && health < 500) {
              lastErr = "no /readyz";
              fix = `The server is up but has NO GET /readyz. Add it (see READINESS above): 200 {"ok":true} or 503 {"ok":false,"missing":[...env names]}, without calling any external API.`;
            } else {
              lastErr = `unhealthy (status=${st.status}, /healthz=${health}): ` + String(logs).slice(-200);
              fix = `The container ran but is NOT healthy (status=${st.status}, GET /healthz returned ${health}). Logs:\n${String(logs).slice(-1500)}\nMake the server stay up and answer GET /healthz with 200.${b.unrun.length ? ` Install scripts are never run here, so these packages may lack what theirs would have built or downloaded: ${b.unrun.join(", ")}. If one of them is the cause, use another package or none.` : ""}`;
            }
          }
        }
      }
      if (round >= ROUNDS - 1) break;
      onProgress({ phase: t("svc.phase.fix", { round: round + 2, total: ROUNDS }) });
      await agentRun(fix);
    }
    await removeProbe(probeId).catch(() => {});
    return { ok: false, error: lastErr };
  } catch (e) {
    if (!e?.notStarted) throw e;
    return { ok: false, error: e.message };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};
