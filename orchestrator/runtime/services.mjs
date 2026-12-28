// Service tier — rootless container lifecycle on the VM. Each service = one rootless podman
// container: isolated (NO host-fs/secret mount), resource-capped (cgroup v2), reachable ONLY
// through the orchestrator proxy (/svc/<id>/*) via a 127.0.0.1 port, and on an INTERNAL network
// so it has NO raw internet egress (deny-default). Approved outbound hosts + user data + secrets
// all flow through host-mediated channels bound to the owner-approved envelope. Verified on this
// host: rootless=true, cgroup v2, no-host-fs, 127.0.0.1 bind, internal-net egress blocked.
// See docs/design/service-tier.md + docs/services.md.
import { writeJsonAtomic } from "../lib/json-file.ts";
import { log } from "../lib/log.ts";
import { REPO } from "../config/paths.ts";
import { readJsonOr } from "../lib/json-file.ts";
import { settings } from "../config/settings.ts";
import { paths } from "../config/paths.ts";
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { readFileSync, writeFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, cpSync, readdirSync, statSync, lstatSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { readPlainFile } from "../lib/no-links.ts";
import {
  IMAGE_IGNORE,
  NPM_FLAGS,
  SERVICE_BASE,
  badSystemPackages,
  lockProblems,
  packagesOf,
  serviceDockerfile,
  systemPackages,
  unrunScripts,
  versionAfter,
} from "./service-packages.ts";
import { makeT } from "../i18n/i18n.mjs";
import { MESSAGES } from "../i18n/messages/core.mjs";

const t = makeT(MESSAGES);

// (the repository root is defined once, in config/paths.ts)
const REGISTRY = paths.registry("services.json");
const SRC_ROOT = paths.registry("services-src");
const NAME = (id) => `pai-svc-${id}`;
// podman rootless requires fully-qualified image names (short names don't resolve).
const qualify = (image) => (image.includes("/") ? image : `docker.io/library/${image}`);

// Deterministic egress deny-default: service containers run on a netavark INTERNAL network
// (no gateway to the internet), so a service has NO raw outbound — proven on this host
// (docs/design/service-tier.md). Inbound still works via `-p 127.0.0.1` (probed). A service that
// needs an approved host reaches it ONLY through the orchestrator's mediated net socket
// (host enforces the allowlist); with raw egress off, that mediation can't be bypassed.
export const SVC_NETWORK = settings.str("PAI_SVC_NETWORK");

// Level 1 — a CURATED catalog of trusted prebuilt images to stand up as backing stores (Redis,
// Postgres…). No AI-written code: just `podman run` a well-known image on the internal network, so
// other services reach it by name (`pai-svc-<id>`) while it has NO internet egress. `dataPath` is
// where THAT image persists state (Redis → /data, Postgres → /var/lib/postgresql/data); `secrets`
// are env names the orchestrator fills from the vault (auto-generated if missing) so a consuming
// service can share the same value via its own [capabilities.secrets]. Only these images run — no
// arbitrary pulls (that would be running untrusted code the owner can't vet). `desc` is a getter so the
// line follows the OS language at the time it is read.
export const SERVICE_CATALOG = {
  redis: {
    image: "docker.io/library/redis:7-alpine",
    port: 6379,
    dataPath: "/data",
    env: {},
    secrets: [],
    get desc() {
      return t("svc.redisDesc");
    },
  },
  postgres: {
    image: "docker.io/library/postgres:16-alpine",
    port: 5432,
    dataPath: "/var/lib/postgresql/data",
    env: { POSTGRES_USER: "pai", POSTGRES_DB: "pai" },
    secrets: ["POSTGRES_PASSWORD"],
    get desc() {
      return t("svc.postgresDesc");
    },
  },
};
export const catalogEntry = (kind) =>
  SERVICE_CATALOG[
    String(kind || "")
      .toLowerCase()
      .trim()
  ] || null;
let _netReady = false;
export const ensureNetwork = async () => {
  if (_netReady) return true;
  const have = await podman(["network", "exists", SVC_NETWORK], 10000);
  if (!have.ok) {
    const c = await podman(["network", "create", "--internal", SVC_NETWORK], 20000);
    if (!c.ok && !/already exists/i.test(c.err || "")) return false; // error-text-ok: podman's words
  }
  _netReady = true;
  return true;
};

// Variable names a service may not set. A service's variables travel in podman's OWN environment (see
// containerEnv), so a name that podman, the programs it starts, the loader or the Go runtime read would change
// what runs on the host, outside any container: `PATH` decides which file is run as "podman",
// `CONTAINERS_CONF_OVERRIDE` which configuration (and so which runtime program) it uses. Such a name is
// refused, whatever its value. It is a list of names: a variable podman honours that is not on it would pass.
const RESERVED_ENV_NAMES = new Set(
  (
    "PATH HOME USER LOGNAME SHELL PWD OLDPWD TMPDIR TMP TEMP IFS ENV BASH_ENV HOSTNAME NOTIFY_SOCKET " +
    "REGISTRY_AUTH_FILE DOCKER_HOST DOCKER_CONFIG DOCKER_CERT_PATH SSL_CERT_FILE SSL_CERT_DIR " +
    "GODEBUG GOTRACEBACK GOMAXPROCS GOGC GOMEMLIMIT GOCOVERDIR " +
    "HTTP_PROXY HTTPS_PROXY NO_PROXY ALL_PROXY FTP_PROXY"
  ).split(" "),
);
const RESERVED_ENV_PREFIXES = [
  "LD_",
  "CONTAINERS_",
  "CONTAINER_",
  "PODMAN_",
  "BUILDAH_",
  "STORAGE_",
  "XDG_",
  "DBUS_",
  "LISTEN_",
  "SYSTEMD_",
];

/** @param {string} name */
export const isReservedEnvName = (name) => {
  const n = String(name).toUpperCase(); // the proxy variables are read in lower case too
  return RESERVED_ENV_NAMES.has(n) || RESERVED_ENV_PREFIXES.some((p) => n.startsWith(p));
};

/**
 * A container's environment as podman arguments WITHOUT the values: `-e NAME` makes podman take the value from
 * its own environment, so a secret is never on a command line (where `ps` shows it to every user of the
 * machine — AUDIT.md S16). Returns the arguments and the environment to start podman with, and the names that
 * were refused because podman's own process reads them (isReservedEnvName): the caller must not start the
 * container when there is one.
 * @param {Record<string, string>} env
 * @returns {{args: string[], env: Record<string, string>, refused: string[]}}
 */
export const containerEnv = (env) => {
  const wellFormed = Object.keys(env || {}).filter((k) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(k));
  const names = wellFormed.filter((k) => !isReservedEnvName(k));
  return {
    args: names.flatMap((k) => ["-e", k]),
    env: Object.fromEntries(names.map((k) => [k, String(env[k])])),
    refused: wellFormed.filter(isReservedEnvName),
  };
};

const podman = (args, timeout = 120000, extraEnv = null) =>
  new Promise((resolve) => {
    // Checked here too, whoever the caller is: nothing given for a container may replace a variable this
    // process itself runs by.
    const given = Object.fromEntries(Object.entries(extraEnv || {}).filter(([k]) => !isReservedEnvName(k)));
    const p = spawn("podman", args, { stdio: ["ignore", "pipe", "pipe"], ...(extraEnv ? { env: { ...process.env, ...given } } : {}) });
    let out = "",
      err = "";
    p.stdout.on("data", (d) => (out += d));
    p.stderr.on("data", (d) => (err += d));
    const t = setTimeout(() => p.kill("SIGKILL"), timeout);
    p.on("error", (e) => (clearTimeout(t), resolve({ ok: false, err: String(e) })));
    p.on("close", (code) => (clearTimeout(t), resolve({ ok: code === 0, out: out.trim(), err: err.trim(), code })));
  });

const freePort = () =>
  new Promise((resolve, reject) => {
    const s = createServer();
    s.on("error", reject);
    s.listen(0, "127.0.0.1", () => {
      const p = s.address().port;
      s.close(() => resolve(p));
    });
  });

/**
 * Resolve the packages of a service into its package-lock.json (service-packages.ts, step 1), in a container that
 * is given package.json and the lock file and nothing else. Versions already in the lock file are kept while they
 * satisfy package.json. No package's code is run.
 * @returns {Promise<{ok: boolean, lock?: any, log?: string}>}
 */
const lockPackages = async (contextDir) => {
  const work = mkdtempSync(join(tmpdir(), "pai-svc-lock-"));
  const file = join(contextDir, "package-lock.json");
  try {
    writeFileSync(join(work, "package.json"), readPlainFile(join(contextDir, "package.json"), "utf8"));
    if (lstatSync(file, { throwIfNoEntry: false })) writeFileSync(join(work, "package-lock.json"), readPlainFile(file, "utf8"));
    const npm = ["npm", "install", "--package-lock-only", ...NPM_FLAGS];
    // (:Z: with SELinux a rootless container may not read a folder that is not labelled for it.)
    const run = ["run", "--rm", "--pull=newer", "--memory", "1g", "--pids-limit", "256", "-v", `${work}:/work:Z`, "-w", "/work"];
    const r = await podman([...run, SERVICE_BASE, ...npm], settings.num("PAI_SVC_BUILD_MS"));
    if (!r.ok) return { ok: false, log: "npm could not resolve the packages in package.json:\n" + (r.err || r.out).slice(-1500) };
    const text = readPlainFile(join(work, "package-lock.json"), "utf8");
    const lock = JSON.parse(text);
    const problems = lockProblems(lock);
    if (problems.length) return { ok: false, log: "These packages are refused:\n- " + problems.slice(0, 20).join("\n- ") };
    rmSync(file, { force: true, recursive: true }); // whatever the agent left there, a link too
    writeFileSync(file, text);
    return { ok: true, lock };
  } catch (e) {
    return { ok: false, log: `package.json or package-lock.json cannot be used: ${String((e && e.message) || e).slice(0, 300)}` };
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
};

/**
 * Build a service's image from its source. The Dockerfile is the OS's (service-packages.ts), whatever the source
 * holds: no step of the build runs code of the agent's or of a package. The build has the network only when
 * there is something to install.
 * @returns {Promise<{ok: boolean, tag: string, log: string, packages?: import("./service-packages.ts").ServicePackages, unrun?: string[]}>}
 */
export const buildImage = async ({ contextDir, id, version = "latest", memory = "2g" }) => {
  const tag = `localhost/pai-${id}:${version}`;
  let toml = "";
  try {
    toml = readPlainFile(join(contextDir, "service.toml"), "utf8");
  } catch {
    /* no manifest: no system packages */
  }
  const system = systemPackages(toml);
  const bad = badSystemPackages(system);
  if (bad.length) return { ok: false, tag, log: `[image] packages in service.toml: not a package name: ${bad.join(", ")}` };
  const npm = !!lstatSync(join(contextDir, "package.json"), { throwIfNoEntry: false });
  const locked = npm ? await lockPackages(contextDir) : { ok: true, lock: null };
  if (!locked.ok) return { ok: false, tag, log: locked.log };
  const own = mkdtempSync(join(tmpdir(), "pai-svc-image-"));
  try {
    writeFileSync(join(own, "Dockerfile"), serviceDockerfile({ npm, system, port: Number(toml.match(/port\s*=\s*(\d+)/)?.[1] || 8080) }));
    writeFileSync(join(own, "ignore"), IMAGE_IGNORE);
    const files = ["-f", join(own, "Dockerfile"), "--ignorefile", join(own, "ignore")];
    const net = npm || system.length ? [] : ["--network", "none"];
    const args = ["build", "-t", tag, "--memory", String(memory), "--pull=newer", ...net, ...files, contextDir];
    const r = await podman(args, settings.num("PAI_SVC_BUILD_MS"));
    const log = ((r.err || "") + "\n" + (r.out || "")).slice(-2000);
    return { ok: r.ok, tag, log, packages: packagesOf(locked.lock, system), unrun: unrunScripts(locked.lock) };
  } finally {
    rmSync(own, { recursive: true, force: true });
  }
};

// --- persisted registry: id -> {image, port, hostPort, memory, cpus, pids, enabled} ---
const load = () => readJsonOr(REGISTRY, {});
const save = (reg) => {
  try {
    writeJsonAtomic(REGISTRY, reg, { indent: 2 });
  } catch (e) {
    log.warn("runtime/services", "writeFileSync failed", e);
  }
};
export const listServices = () => Object.entries(load()).map(([id, s]) => ({ id, ...s }));
export const getService = (id) => load()[id] || null;

/**
 * Start (or restart) a service container. Isolation: a PERSISTENT volume at /data (the service's
 * own private storage — survives restart/rebuild), plus any explicit `mounts` (e.g. the per-service
 * data-API unix socket) — but NO broad host-fs/secret mount. Resource caps, 127.0.0.1-only port,
 * env injects secrets/data-socket path at runtime (never in the image).
 * @param {string[]} mounts extra `-v host:cont[:opts]` binds (single files/volumes only)
 * @returns {Promise<{ok, id, hostPort, error?}>}
 */
export const startService = async ({
  id,
  image,
  port = 80,
  memory = "512m",
  cpus = "1",
  pids = 256,
  env = {},
  mounts = [],
  dataGrants = null,
  envelope = undefined,
  network = SVC_NETWORK,
  dataPath = "/data",
  persist = true,
  meta = {},
}) => {
  // Before anything is stopped or started: a variable that would change how podman itself runs.
  const cenv = containerEnv(env);
  if (cenv.refused.length) return { ok: false, id, error: t("svc.reservedEnv", { names: cenv.refused.join(", ") }) };
  const reg = load();
  // persist:false = a throwaway PROBE container (build-time health check): it never touches the
  // registry row, so a live service keeps running + keeps its row while its next version is verified.
  const hostPort = (persist && reg[id]?.hostPort) || (await freePort());
  if (network) {
    const n = await ensureNetwork();
    if (!n) return { ok: false, id, error: t("svc.noNetwork") };
  }
  await podman(["rm", "-f", NAME(id)]); // drop any stale container (the named volume persists)
  const args = [
    "run",
    "-d",
    "--name",
    NAME(id),
    "--memory",
    String(memory),
    "--pids-limit",
    String(pids),
    "--cpus",
    String(cpus),
    ...(network ? ["--network", network] : []), // internal net → NO raw egress (deny-default)
    "-p",
    `127.0.0.1:${hostPort}:${port}`, // localhost-only inbound (works on internal net)
    "-v",
    `pai-svc-${id}-data:${dataPath}`, // private persistent storage (image-specific path)
    ...mounts.flatMap((m) => ["-v", m]), // extra controlled binds (data/net API sockets)
    "--restart",
    "on-failure:3",
    ...cenv.args, // secrets injected at runtime, never baked in — and by NAME: the values travel in podman's environment
    qualify(image),
  ];
  const r = await podman(args, 300000, cenv.env); // first run may pull the image
  if (!r.ok) return { ok: false, id, error: (r.err || r.out).slice(-300) };
  if (persist) {
    const prev = reg[id] || {};
    reg[id] = {
      ...prev,
      ...meta,
      image,
      port,
      hostPort,
      memory,
      cpus,
      pids,
      enabled: true,
      dataPath,
      dataGrants: dataGrants || prev.dataGrants || null,
      envelope: envelope !== undefined ? envelope : prev.envelope,
    };
    save(reg);
  }
  return { ok: true, id, hostPort, container: r.out.slice(0, 12) };
};

/** Remove a throwaway probe container + its volume (see startService persist:false). */
export const removeProbe = async (id) => {
  await podman(["rm", "-f", NAME(id)]);
  await podman(["volume", "rm", "-f", `pai-svc-${id}-data`], 20000);
};

/** Patch a service's registry row (connector name, version…) without touching the container. */
export const updateService = (id, patch) => {
  const reg = load();
  if (!reg[id]) return null;
  reg[id] = { ...reg[id], ...patch };
  save(reg);
  return reg[id];
};

// --- service SOURCE store: the code an agent wrote, kept so the service can be READ + MODIFIED later
// (before this the worktree was deleted after the build and the only copy lived inside the image). ---
const SKIP_DIRS = new Set(["node_modules", ".git"]);
export const serviceSourceDir = (id) => join(SRC_ROOT, id);
export const hasServiceSource = (id) => existsSync(join(SRC_ROOT, id, "service.toml")) || existsSync(join(SRC_ROOT, id, "Dockerfile"));
export const saveServiceSource = (id, fromDir) => {
  const to = serviceSourceDir(id);
  rmSync(to, { recursive: true, force: true });
  mkdirSync(to, { recursive: true });
  cpSync(fromDir, to, { recursive: true, filter: (src) => !SKIP_DIRS.has(src.split("/").pop()) });
  return to;
};
/**
 * Make sure a service's source is in the store. A service built before the store existed has its
 * code only inside its image → copy it out of the image's WORKDIR once (no container is started).
 * @returns {Promise<string|null>} the source dir, or null when it can't be recovered
 */
export const ensureServiceSource = async (id) => {
  if (hasServiceSource(id)) return serviceSourceDir(id);
  const svc = getService(id);
  if (!svc || !/^localhost\//.test(svc.image || "")) return null; // catalog images have no source of ours
  const wd = await podman(["image", "inspect", svc.image, "--format", "{{.Config.WorkingDir}}"], 15000);
  if (!wd.ok) return null;
  const tmp = `pai-src-${id}`;
  await podman(["rm", "-f", tmp]);
  const c = await podman(["create", "--name", tmp, svc.image], 30000);
  if (!c.ok) return null;
  const to = serviceSourceDir(id);
  rmSync(to, { recursive: true, force: true });
  mkdirSync(to, { recursive: true });
  const cp = await podman(["cp", `${tmp}:${wd.out || "/app"}/.`, to], 60000);
  await podman(["rm", "-f", tmp]);
  if (!cp.ok) {
    rmSync(to, { recursive: true, force: true });
    return null;
  }
  rmSync(join(to, "node_modules"), { recursive: true, force: true });
  return hasServiceSource(id) ? to : null;
};
/**
 * The service's source as one bounded text block (for the master to read / diagnose). Manifest +
 * README first, then code, tests last; lock files and anything binary are skipped.
 * @returns {{text: string, files: string[], truncated: boolean}}
 */
export const readServiceSource = (id, max = 24000) => {
  const root = serviceSourceDir(id);
  if (!hasServiceSource(id)) return { text: "", files: [], truncated: false };
  const all = [];
  const walk = (dir) => {
    for (const name of readdirSync(dir)) {
      if (SKIP_DIRS.has(name) || name === "package-lock.json") continue;
      const p = join(dir, name);
      const st = lstatSync(p); // a link is neither a folder nor a file here: it is skipped, never followed
      if (st.isDirectory()) walk(p);
      else if (st.isFile() && st.size <= 200000 && /\.(js|mjs|cjs|json|toml|md|py|sh|txt|ya?ml|sql)$|^Dockerfile$/i.test(name))
        all.push(relative(root, p));
    }
  };
  walk(root);
  const rank = (f) =>
    f === "service.toml"
      ? 0
      : /^readme/i.test(f)
        ? 1
        : f === "Dockerfile" || f === "package.json"
          ? 3
          : /(^|\/)tests?\//.test(f) || /\.test\./.test(f)
            ? 9
            : 2;
  all.sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
  let text = "",
    truncated = false;
  const files = [];
  for (const f of all) {
    const body = readFileSync(join(root, f), "utf8");
    const block = `--- ${f} ---\n${body}\n`;
    if (text.length + block.length > max) {
      const room = max - text.length - 200;
      if (room > 400) {
        text += `--- ${f} (cut) ---\n${body.slice(0, room)}\n`;
        files.push(f);
      }
      truncated = true;
      continue;
    }
    text += block;
    files.push(f);
  }
  return { text, files, truncated };
};
/**
 * Next image version for a service: registry rows hold `localhost/pai-<id>:<n>`. `waiting` names the images of
 * builds that wait for the owner: a second build made before the first was answered used to get the same tag,
 * and the approval of the first then started the image of the second.
 * @param {string} id
 * @param {string[]} [waiting]
 */
export const nextVersion = (id, waiting = []) => versionAfter([getService(id)?.image, ...waiting]);

export const stopService = async (id) => {
  await podman(["rm", "-f", NAME(id)]);
  // Trust ACTUAL absence, not the exit code: rootless teardown of an internal-network container can
  // exit non-zero on a netns-cleanup warning while the container IS removed. Success = it's gone.
  const chk = await podman(["container", "exists", NAME(id)], 10000);
  const gone = !chk.ok; // `container exists` → 0 if present, non-zero if absent
  const reg = load();
  if (reg[id]) {
    reg[id].enabled = false;
    save(reg);
  }
  return { ok: gone, id };
};

export const statusService = async (id) => {
  // Guard .State.Health — a container with no healthcheck has nil Health, which errors a
  // naive {{.State.Health.Status}} template.
  const r = await podman(["inspect", NAME(id), "--format", "{{.State.Status}}|{{if .State.Health}}{{.State.Health.Status}}{{end}}"]);
  if (!r.ok) return { id, running: false, status: "none" };
  const [status, health] = r.out.split("|");
  const reg = load();
  return { id, running: status === "running", status, health: health || null, hostPort: reg[id]?.hostPort };
};

export const serviceLogs = async (id, tail = 100) => {
  const r = await podman(["logs", "--tail", String(tail), NAME(id)]);
  return r.ok ? r.out : r.err;
};

/** On boot, re-start every enabled service (supervisor). Best-effort, non-blocking. */
export const resumeServices = async (logActivity = () => {}) => {
  for (const [id, s] of Object.entries(load())) {
    if (!s.enabled) continue;
    const r = await startService({ id, ...s });
    logActivity(
      "service",
      r.ok ? t("svc.started", { id, port: r.hostPort }) : t("svc.startFailed", { id, error: String(r.error).slice(0, 80) }),
    );
  }
};

/** podman present + rootless? (so the server can skip wiring if not available). */
export const podmanReady = async () => {
  const r = await podman(["info", "--format", "{{.Host.Security.Rootless}}"], 10000);
  return r.ok && r.out === "true";
};
