// The cage for a stdio MCP server (a connector backend that is a LOCAL command, e.g. `npx some-mcp-server`).
// That command is third-party code, so it never runs as a plain child of the orchestrator. It gets:
//   - FILES: a bwrap jail that mounts ONLY system dirs (/usr, /etc), the toolchain the command lives in
//     (e.g. the node install), any paths the owner listed in the record's `read`, and one private writable
//     home. The owner's home, the vault, the OS repo and its database do not exist inside.
//   - NETWORK: a private network namespace with user-mode networking (pasta). It can reach the internet
//     (an MCP server talks to its provider) but NOT this machine's loopback, so it cannot call the
//     orchestrator's own API or any local service.
//   - ENV: only what is listed here plus the record's vault-resolved variables — never the orchestrator's.
// Like the build-agent cage (sandbox.mjs), an allow-list of mounts; unlike it, it has the internet but never
// this machine's loopback. No fallback: without
// bwrap + pasta the server is refused, never run unconfined.
// When the OS runs as root (the Docker image), the cage runs as the ordinary user CAGE_USER (see cageUser).
// Residual: it shares the host kernel, and it can reach other machines on the LAN.
import { APPARMOR_FIX, usernsRestricted } from "../build/sandbox.mjs";
import { spawnSync } from "node:child_process";
import { chownSync, existsSync, mkdirSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { basename, delimiter, dirname, isAbsolute, join, resolve, sep } from "node:path";

const SYSTEM = ["/usr", "/bin", "/sbin", "/lib", "/lib64", "/etc"];
const under = (p, root) => p === root || p.startsWith(root.endsWith(sep) ? root : root + sep);

/** The ordinary user the cage runs as when the OS itself runs as root (the Docker image). */
export const CAGE_USER = "pai-mcp";
let _user;
/**
 * Who starts the cage. pasta started by root switches to `nobody` and then cannot set up its own namespace (it
 * hangs), and with `--runas 0` the namespace has no user mapping and bwrap inside fails (AUDIT.md B52). So as
 * root the cage runs as CAGE_USER, an ordinary user with nothing of its own. Not root: as itself.
 * @returns {{uid:number, gid:number}|null|false} null = run as this process; false = root, and no CAGE_USER
 */
export const cageUser = () => {
  if (_user !== undefined) return _user;
  if (typeof process.getuid !== "function" || process.getuid() !== 0) return (_user = null);
  const id = (flag) => {
    const r = spawnSync("id", [flag, CAGE_USER], { encoding: "utf8" });
    return r.status === 0 ? Number(r.stdout.trim()) : NaN;
  };
  const uid = id("-u"),
    gid = id("-g");
  return (_user = Number.isInteger(uid) && uid > 0 && Number.isInteger(gid) ? { uid, gid } : false);
};
const asUser = () => {
  const u = cageUser();
  return u ? { uid: u.uid, gid: u.gid } : {};
};

/**
 * Does the cage start here: pasta, and bwrap inside it with its own /proc? Killed after 10 s: where pasta cannot
 * set up, it waits forever. Shaped like the real cage: pasta alone started in a container where the cage then
 * failed to mount /proc.
 */
const pastaStarts = () => {
  try {
    const jail = ["--ro-bind", "/usr", "/usr"];
    for (const l of ["bin", "lib", "lib64"]) if (existsSync("/" + l)) jail.push("--symlink", "usr/" + l, "/" + l);
    jail.push("--dev", "/dev", "--proc", "/proc", "--unshare-pid", "--", "true");
    const args = ["--config-net", "--no-map-gw", "--quiet", "-t", "none", "-u", "none", "-T", "none", "-U", "none", "--", "bwrap", ...jail];
    return spawnSync("pasta", args, { stdio: "ignore", timeout: 10000, killSignal: "SIGKILL", ...asUser() }).status === 0;
  } catch {
    return false;
  }
};

let _ready = null;
/** @returns {{ok:boolean, missing:string[]}} are bwrap and pasta both usable here (cached) */
export const mcpCageReady = () => {
  if (_ready) return _ready;
  const has = (cmd) => {
    try {
      return spawnSync(cmd, ["--version"], { stdio: "ignore" }).status === 0;
    } catch {
      return false;
    }
  };
  const missing = [
    ["bwrap", "bubblewrap"],
    ["pasta", "passt"],
  ]
    .filter(([cmd]) => !has(cmd))
    .map(([, pkg]) => pkg);
  if (cageUser() === false) missing.push(`the ${CAGE_USER} user (the OS runs as root; the cage must not)`);
  // Installed is not enough: in a container pasta cannot write its user mapping and then HANGS instead of
  // failing (AUDIT.md B52). Start it once, with the cage's own options and a hard deadline.
  if (!missing.length && !pastaStarts())
    missing.push(
      usernsRestricted() && process.getuid?.() !== 0
        ? `passt (installed, but AppArmor denies it a user namespace — fix: ${APPARMOR_FIX})`
        : "passt (installed, but it cannot start here)",
    );
  return (_ready = { ok: missing.length === 0, missing });
};

/** Find `command` on PATH (or take it as given when it is a path). @returns {string} absolute path or "" */
const whichCommand = (command, pathVar) => {
  if (command.includes("/")) return isAbsolute(command) && existsSync(command) ? command : "";
  for (const d of String(pathVar || "").split(delimiter)) {
    if (d && existsSync(join(d, command))) return join(d, command);
  }
  return "";
};

/**
 * The directory to expose read-only so `commandPath` can run: nothing for a system binary, the install prefix
 * for `<prefix>/bin/<cmd>` (node + its bundled npm/npx live there), else the command's own directory.
 * @returns {string} "" when no extra mount is needed
 * @throws {Error} when exposing it would expose the owner's home or the filesystem root
 */
export const toolchainDir = (commandPath, home = homedir()) => {
  const dir = dirname(commandPath);
  if (SYSTEM.some((s) => under(dir, s))) return "";
  const expose = basename(dir) === "bin" ? dirname(dir) : dir;
  if (expose === sep || under(home, expose))
    throw new Error(
      `mcp cage: refusing to expose ${expose} (it contains the home directory) — install the server's runtime in its own directory`,
    );
  return expose;
};

/**
 * The confined command line for a stdio MCP server.
 * @param {Object} o
 * @param {string} o.command the server command (a name on PATH, or an absolute path)
 * @param {string[]} [o.args]
 * @param {Object<string,string>} [o.env] variables the record declares (vault-resolved)
 * @param {string} o.home private writable directory for this server (created if missing)
 * @param {string[]} [o.read] extra paths the owner allows it to READ
 * @returns {{cmd:string, args:string[], env:Object<string,string>, uid?:number, gid?:number}} spawn it with uid/gid when set
 * @throws {Error} when the cage cannot be built — the caller must NOT run the server another way
 */
export const mcpCage = ({ command, args = [], env = {}, home, read = [] }) => {
  const ready = mcpCageReady();
  if (!ready.ok) throw new Error(`mcp cage unavailable (install: ${ready.missing.join(", ")}) — refusing to run an MCP server unconfined`);
  if (!home) throw new Error("mcp cage: a private home directory is required");
  const cmdPath = whichCommand(command, process.env.PATH);
  if (!cmdPath) throw new Error(`mcp cage: command not found: ${command}`);
  const tool = toolchainDir(cmdPath);
  mkdirSync(home, { recursive: true });
  const jailHome = resolve(home);
  const user = asUser();
  if (user.uid !== undefined) chownSync(jailHome, user.uid, user.gid); // its private home is its own

  const mounts = ["--ro-bind", "/usr", "/usr"];
  for (const l of ["bin", "sbin", "lib", "lib64"]) if (existsSync("/" + l)) mounts.push("--symlink", "usr/" + l, "/" + l);
  mounts.push("--ro-bind", "/etc", "/etc");
  // DNS: /etc/resolv.conf is often a symlink to systemd's stub (a LOOPBACK resolver, unreachable from the
  // private network). Put the real upstream list at the path that symlink points to.
  try {
    const target = realpathSync("/etc/resolv.conf");
    if (!under(target, "/etc")) {
      const upstream = "/run/systemd/resolve/resolv.conf";
      mounts.push("--dir", dirname(target), "--ro-bind", existsSync(upstream) ? upstream : target, target);
    }
  } catch {
    /* missing or unreadable: keep the default */
  }
  mounts.push("--tmpfs", "/tmp", "--dev", "/dev", "--proc", "/proc");
  if (tool) mounts.push("--ro-bind", tool, tool);
  for (const p of read) {
    const abs = resolve(String(p));
    if (abs === sep || under(homedir(), abs)) throw new Error(`mcp cage: refusing to expose ${abs} (it contains the home directory)`);
    if (existsSync(abs)) mounts.push("--ro-bind", abs, abs);
  }
  mounts.push("--bind", jailHome, jailHome, "--chdir", jailHome, "--die-with-parent", "--unshare-pid", "--unshare-ipc", "--unshare-uts");

  return {
    cmd: "pasta",
    // No port forwarding in either direction (-t/-u: host→jail, -T/-U: jail→host loopback) and no gateway
    // alias for the host: the jail reaches the internet through pasta, and nothing on this machine.
    args: [
      "--config-net",
      "--no-map-gw",
      "--quiet",
      "-t",
      "none",
      "-u",
      "none",
      "-T",
      "none",
      "-U",
      "none",
      "--",
      "bwrap",
      ...mounts,
      "--",
      cmdPath,
      ...args.map(String),
    ],
    env: {
      PATH: [dirname(cmdPath), "/usr/bin", "/bin"].join(delimiter),
      HOME: jailHome,
      LANG: "C.UTF-8",
      npm_config_cache: join(jailHome, ".npm"),
      npm_config_update_notifier: "false",
      ...Object.fromEntries(Object.entries(env).map(([k, v]) => [k, String(v)])),
    },
    ...user,
  };
};
