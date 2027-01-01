// The OS-level cage (bubblewrap / bwrap) for the short-lived processes the orchestrator does not trust: the
// build agent writing an app, the one-shot model calls (reviews, file reading, API lookups), scripts that
// process the owner's files, the PDF renderer.
//
// Model: an ALLOW-LIST of what a caged process can see. It starts from an empty root and is given, read-only,
// the system (/usr, /etc, the libraries, /opt), the toolchains it runs (Node, the model CLI, Rust and its
// tools — found from the commands it needs, not from the whole PATH), and the OS source tree with every place
// the orchestrator keeps data masked out of it. The home folder is an empty, throwaway tmpfs. It can WRITE
// only into its work directory (and what the caller adds). /tmp is a fresh tmpfs, /run is absent (no local
// sockets: Docker, D-Bus, the keyring and SSH agents live there), and the network is OPT-IN.
//
// Until 2026-12-13 it was the other way round: the whole filesystem read-only with a short deny-list on top,
// and `~/.cargo` writable (AUDIT.md S21–S23). A build agent with the network on could read the owner's
// documents and other repositories, reach the Docker socket (root on the machine), and replace
// `~/.cargo/bin/cargo`, which the owner runs outside the cage.
//
// This is the light companion to the CONTAINER sandbox (services.mjs / podman): bwrap starts in milliseconds
// and is right for frequent short confined runs; podman is for long-running networked services.
import { paths, REPO } from "../config/paths.ts";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, lstatSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, realpathSync, rmSync, statSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, delimiter, dirname, join, resolve, sep } from "node:path";
import { agentEnv } from "../lib/child-env.ts";

// The system, read-only. A path that is a symlink (merged /usr: /bin → usr/bin) is recreated as one.
const SYSTEM = ["/usr", "/bin", "/sbin", "/lib", "/lib32", "/lib64", "/libx32", "/etc", "/opt", "/sys"];
// Name resolution: /etc/resolv.conf points here on systemd machines. Nothing else of /run is shown.
const RESOLVER = "/run/systemd/resolve";
// The commands a caged process may need. Their install folders are shown, nothing else of the PATH.
const COMMANDS = [
  "claude",
  "node",
  "npm",
  "npx",
  "cargo",
  "cargo-component",
  "rustc",
  "rustup",
  "wasm-tools",
  "jco",
  "aider",
  "opencode",
  "google-chrome",
  "chromium",
  "python3",
  "sh",
  "bash",
];
// Never shown even when they sit inside something that is (a crates.io token in the cargo home, say).
const SECRET_NAMES = ["credentials", "credentials.toml", ".credentials.json", ".netrc", ".git-credentials", ".pgpass"];

let _ready = null;
/** True if bwrap is present and usable on this host (cached). */
export const sandboxReady = () => {
  if (_ready !== null) return _ready;
  try {
    const r = spawnSync("bwrap", ["--version"], { stdio: "ignore" });
    _ready = r.status === 0;
  } catch {
    _ready = false;
  }
  return _ready;
};

let _netOff;
/**
 * The arguments that cut the network here, or null when none work. bwrap's own new network namespace needs to
 * set up loopback; real root without the network capability (a container started without NET_ADMIN) cannot, and
 * every network-off cage failed to start there (AUDIT.md B51). A user namespace of its own would own that
 * namespace, but inside a container it cannot mount /proc. Probed once, with /proc, exactly as a cage does it.
 * @returns {string[]|null}
 */
export const netOffArgs = () => {
  if (_netOff !== undefined) return _netOff;
  _netOff = null;
  if (!sandboxReady()) return _netOff;
  for (const opt of [["--unshare-net"], ["--unshare-user", "--unshare-net"]]) {
    try {
      // EXACTLY a real cage (the same mounts, /proc and the pid namespace included) plus this way of cutting the
      // network: a simpler probe passed where the cage then failed to mount /proc.
      const dir = mkdtempSync(join(tmpdir(), "pai-netoff-probe-"));
      let r;
      try {
        r = spawnSync("bwrap", [...bwrapArgs({ dir, net: true }), ...opt, "true"], { stdio: "ignore", timeout: 10000 });
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
      if (r.status === 0) return (_netOff = opt);
    } catch {
      /* try the next */
    }
  }
  return _netOff;
};

/**
 * True where the kernel denies a user namespace to any program without an AppArmor profile that allows it:
 * Ubuntu 23.10 and later, by default. bwrap has no such profile there, so no cage starts for an ordinary user
 * (found on a fresh Ubuntu 24.04 VM, 2026-12-15).
 * @returns {boolean}
 */
export const usernsRestricted = () => {
  try {
    return readFileSync("/proc/sys/kernel/apparmor_restrict_unprivileged_userns", "utf8").trim() === "1";
  } catch {
    return false;
  }
};
/** The command that lets bwrap and pasta make their namespaces on such a machine. */
export const APPARMOR_FIX = "sudo tools/install-ubuntu.sh apparmor  (see docs/install-ubuntu.md)";

/**
 * Why no cage can be made, in words for whoever installed the OS — or null when one can. Pure: the facts in.
 * @param {{bwrap:boolean, netOff:boolean, restricted:boolean, root:boolean}} f
 * @returns {string|null}
 */
export const cageProblemFor = ({ bwrap, netOff, restricted, root }) => {
  if (!bwrap) return "bubblewrap (bwrap) is not installed, so nothing can run caged (Debian/Ubuntu: apt install bubblewrap)";
  if (netOff) return null;
  if (restricted && !root)
    return `AppArmor on this machine denies bwrap its user namespace (the default on Ubuntu 23.10 and later), so no cage can start. Fix: ${APPARMOR_FIX}`;
  return "this host cannot run a cage without network (in a container: add the NET_ADMIN capability)";
};
/** The same, for this machine. @returns {string|null} */
export const cageProblem = () =>
  cageProblemFor({ bwrap: sandboxReady(), netOff: !!netOffArgs(), restricted: usernsRestricted(), root: process.getuid?.() === 0 });

let _overlay = null;
/**
 * Can this host give a caged process a writable view of a folder whose writes vanish (`--tmp-overlay`)? Needs a
 * recent bwrap and a kernel that allows overlayfs in a user namespace; a container may not. Cached.
 * @returns {boolean}
 */
export const overlaySupported = () => {
  if (_overlay !== null) return _overlay;
  if (!sandboxReady()) return (_overlay = false);
  const d = mkdtempSync(join(tmpdir(), "pai-overlay-probe-"));
  try {
    // (A fixed, trusted command: the probe itself may see the whole disk.)
    const r = spawnSync("bwrap", ["--dev-bind", "/", "/", "--overlay-src", d, "--tmp-overlay", d, "sh", "-c", `: > ${d}/w`], {
      stdio: "ignore",
      timeout: 10000,
    });
    _overlay = r.status === 0 && !existsSync(join(d, "w"));
  } catch {
    _overlay = false;
  } finally {
    rmSync(d, { recursive: true, force: true });
  }
  return _overlay;
};

const real = (p) => {
  try {
    return realpathSync(p);
  } catch {
    return null;
  }
};
const strip = (p) => (p.length > 1 && p.endsWith(sep) ? p.slice(0, -1) : p);
const under = (p, root) => p === root || p.startsWith(root === sep ? root : root + sep);
const underSystem = (p) => SYSTEM.some((s) => under(p, s));

/** The first executable named `cmd` on the PATH, or null. */
export const which = (cmd) => {
  for (const d of String(process.env.PATH || "").split(delimiter)) {
    if (!d.startsWith(sep)) continue;
    const p = join(d, cmd);
    try {
      if (statSync(p).isFile()) return p;
    } catch {
      /* not here */
    }
  }
  return null;
};

/**
 * The folder to show for a tool found in `binDir`: a toolchain's install prefix when the tool sits in its `bin`
 * inside a dot-folder (~/.nvm/versions/node/v22/bin → …/v22, which also holds the globally installed packages);
 * otherwise the folder itself. Never the home folder, never ~/.local (it also holds the keyrings).
 */
const toolRoot = (binDir) => {
  const home = strip(homedir());
  const parent = dirname(binDir);
  const dotted = binDir.split(sep).some((part) => part.startsWith(".") && part.length > 1);
  if (basename(binDir) === "bin" && dotted && parent !== home && parent !== join(home, ".local")) return parent;
  return binDir;
};

/** The cargo and rustup homes (shown read-only, or as a throwaway writable layer — see `overlay`). */
export const cargoHome = () => process.env.CARGO_HOME || join(homedir(), ".cargo");
const rustupHome = () => process.env.RUSTUP_HOME || join(homedir(), ".rustup");

/** The toolchain folders a caged process is shown (read-only). */
export const toolRoots = () => {
  const out = new Set();
  const consider = (dir) => {
    if (!dir) return;
    const r = strip(dir);
    if (underSystem(r) || r === strip(homedir()) || r === sep) return;
    out.add(toolRoot(r));
  };
  for (const cmd of COMMANDS) {
    const p = which(cmd);
    if (!p) continue;
    consider(dirname(p));
    const rp = real(p);
    if (rp) consider(dirname(rp));
  }
  consider(dirname(process.execPath));
  const rp = real(process.execPath);
  if (rp) consider(dirname(rp));
  const rust = rustupHome();
  if (existsSync(rust) && !underSystem(rust)) out.add(strip(rust));
  // The cargo home is shown by the caller as an overlay (writes vanish) or read-only — never as a tool root,
  // so that it is never made writable through a PATH entry.
  const cargo = strip(cargoHome());
  const roots = [...out].filter((r) => existsSync(r) && r !== cargo && !under(r, cargo));
  return roots.filter((r) => !roots.some((o) => o !== r && under(r, o))); // a folder inside another is already shown
};

/** Where the orchestrator keeps data and secrets: masked wherever they fall inside something that is shown. */
export const dataLocations = () => {
  const repo = strip(REPO);
  const db = paths.db();
  const out = [
    paths.keyDir(),
    paths.browserOwn(),
    paths.registry(),
    paths.workspace(),
    paths.trash(),
    paths.backups(),
    paths.webApps(),
    ...(db === ":memory:" ? [] : [db, `${db}-wal`, `${db}-shm`]),
    // …and where they are by DEFAULT, inside the source tree, whatever the overrides say.
    ...paths.defaultDataPlaces(),
    join(repo, ".git"),
    join(repo, "scratchpad"),
    join(repo, "orchestrator", ".cargo-targets"),
    join(repo, "orchestrator", ".cargo-target"),
  ];
  // Logs and loose databases at the top of the tree and of its two programs (gitignored, but on disk).
  for (const d of [repo, join(repo, "orchestrator"), join(repo, "host-web")]) {
    let names = [];
    try {
      names = readdirSync(d);
    } catch {
      /* not there */
    }
    for (const n of names) if (/\.(log|db|db-wal|db-shm|sqlite|sqlite3)$/.test(n)) out.push(join(d, n));
  }
  return out.map((p) => strip(resolve(p)));
};

/**
 * bwrap argv for one caged process. Append the command and its arguments after it.
 * @param {Object} o
 * @param {string} o.dir the work directory: the only place it can write (unless `extraRw`), and its cwd
 * @param {boolean} [o.net] network on (default off)
 * @param {string[]} [o.extraRw] more folders it may write
 * @param {string[]} [o.extraRo] more files or folders it may read (missing ones are skipped)
 * @param {string[]} [o.overlay] folders it sees and may write, its writes thrown away at the end (the cargo home,
 *   a warm build-target folder); read-only where the host cannot do that (see overlaySupported)
 * @param {string|null} [o.claudeHome] a private, writable copy of the model CLI's sign-in, shown at ~/.claude
 * @returns {string[]}
 */
export const bwrapArgs = ({ dir, net = false, extraRw = [], extraRo = [], overlay = [], claudeHome = null }) => {
  const home = strip(homedir());
  const repo = strip(REPO);
  const a = [];
  for (const s of SYSTEM) {
    let st = null;
    try {
      st = lstatSync(s);
    } catch {
      continue;
    }
    if (st.isSymbolicLink()) a.push("--symlink", readlinkSync(s), s);
    else if (st.isDirectory()) a.push("--ro-bind", s, s);
  }
  a.push("--ro-bind-try", RESOLVER, RESOLVER);
  // An empty, writable, throwaway home: tools write their caches there; nothing of the owner's is in it.
  const homeIsSystem = home === sep || underSystem(home);
  if (!homeIsSystem) a.push("--tmpfs", home);
  const shown = [...SYSTEM];
  for (const r of toolRoots()) {
    a.push("--ro-bind", r, r);
    shown.push(r);
  }
  a.push("--ro-bind", repo, repo);
  shown.push(repo);
  a.push("--tmpfs", "/tmp", "--dev", "/dev", "--proc", "/proc");
  // Cut out of what is shown: the orchestrator's data and secrets, the source history, scratch files, logs.
  for (const p of dataLocations()) {
    if (!shown.some((r) => under(p, strip(r)))) continue;
    let st = null;
    try {
      st = statSync(p);
    } catch {
      continue;
    }
    if (st.isDirectory()) a.push("--tmpfs", p);
    else a.push("--ro-bind", "/dev/null", p);
  }
  // Writable layers whose writes vanish (or read-only views where the host cannot do that).
  const canOverlay = overlay.length > 0 && overlaySupported();
  for (const o of overlay) {
    if (!existsSync(o)) continue;
    if (canOverlay) a.push("--overlay-src", o, "--tmp-overlay", o);
    else a.push("--ro-bind", o, o);
    shown.push(o);
  }
  // A secret file inside a shown folder (a crates.io token in the cargo home).
  for (const r of shown) {
    if (!under(r, home) || r === home) continue;
    for (const n of SECRET_NAMES) {
      const f = join(r, n);
      try {
        if (statSync(f).isFile()) a.push("--ro-bind", "/dev/null", f);
      } catch {
        /* not there */
      }
    }
  }
  // Re-exposed on top of the masks above: the work directory (writable), what the caller adds.
  a.push("--bind", dir, dir);
  for (const d of extraRw) if (existsSync(d)) a.push("--bind", d, d);
  for (const p of extraRo) if (existsSync(p)) a.push("--ro-bind", p, p);
  // A private copy of the model CLI's sign-in (lib/claude-home.ts), writable for its session state.
  if (claudeHome) a.push("--bind", claudeHome, join(home, ".claude"));
  a.push("--chdir", dir, "--die-with-parent", "--unshare-pid", "--unshare-ipc", "--new-session");
  // No network unless asked. Where this host cannot cut it (B51), a network-off cage must not run with the
  // network on: the arguments are left without the cut and wrapCommand refuses to run it.
  if (!net) a.push(...(netOffArgs() || ["--unshare-net"]));
  return a;
};

/**
 * Wrap a command so it runs confined. Returns {cmd,args} ready for child_process.
 * If bwrap is unavailable, returns the command unchanged (caller decides whether
 * that is acceptable — the agent toolset is still restricted either way).
 * @param {string} cmd
 * @param {string[]} args
 * @param {Parameters<typeof bwrapArgs>[0]} opts
 */
export const wrapCommand = (cmd, args, opts) => {
  if (!sandboxReady()) return { cmd, args, sandboxed: false, reason: cageProblem() };
  if (!opts.net && !netOffArgs()) return { cmd, args, sandboxed: false, reason: cageProblem() };
  return { cmd: "bwrap", args: [...bwrapArgs(opts), cmd, ...args], sandboxed: true };
};

/**
 * Run a confined command to completion. For executing untrusted file-processing
 * scripts — network OFF by default. Resolves {ok,code,out,err,timedOut}.
 * @param {string} cmd
 * @param {string[]} args
 * @param {Parameters<typeof bwrapArgs>[0] & {timeoutMs?:number, input?:string}} opts
 */
export const sandboxRun = (cmd, args, opts) =>
  new Promise((resolve) => {
    const w = wrapCommand(cmd, args, opts);
    // Never run it unconfined: no bwrap, or no way to cut the network here, is a refusal.
    if (!w.sandboxed)
      return resolve({ ok: false, code: -1, out: "", err: w.reason || "the sandbox (bwrap) is not available", timedOut: false });
    // The environment an agent gets (lib/child-env.ts), not the orchestrator's own: a caged script, or ffmpeg
    // reading a hostile file, has no use for the settings that hold secrets, and could write them into its output.
    const p = spawn(w.cmd, w.args, { cwd: opts.dir, env: agentEnv(), stdio: ["pipe", "pipe", "pipe"] });
    let out = "",
      err = "",
      timedOut = false;
    const t = setTimeout(() => {
      timedOut = true;
      p.kill("SIGKILL");
    }, opts.timeoutMs || 60000);
    p.stdout.on("data", (d) => (out = (out + d).slice(-100000)));
    p.stderr.on("data", (d) => (err = (err + d).slice(-100000)));
    if (opts.input) {
      p.stdin.write(opts.input);
    }
    p.stdin.end();
    p.on("error", (e) => {
      clearTimeout(t);
      resolve({ ok: false, code: -1, out, err: String(e), timedOut });
    });
    p.on("close", (code) => {
      clearTimeout(t);
      resolve({ ok: code === 0 && !timedOut, code, out, err, timedOut });
    });
  });
