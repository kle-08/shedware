// Tests for the stdio-MCP cage (mcp-cage.mjs): what a caged server can and cannot reach. Runs a small probe
// (node -e) inside the real cage. Needs bwrap + pasta. Run with node 22.
import "./test-env.mjs"; // FIRST: throwaway folders + the write guard
import { spawn, spawnSync } from "node:child_process";
import { createServer } from "node:http";
import { chmodSync, mkdtempSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { mcpCage, mcpCageReady, toolchainDir, cageUser } from "../integrations/mcp-cage.mjs";
import { createMcpClient } from "../integrations/mcp-client.mjs";
import { normalizeReg, regHash } from "../integrations/mcps.mjs";

const HERE = join(dirname(fileURLToPath(import.meta.url)), ".."); // the orchestrator folder
let pass = 0,
  fail = 0;
const ok = (n, c, x = "") => {
  c ? pass++ : fail++;
  console.log(`${c ? "✓" : "✗ FAIL"}  ${n}${c ? "" : "  → " + x}`);
};

// ── pure checks ─────────────────────────────────────────────────────────────────────────────────
ok("system binary needs no extra mount", toolchainDir("/usr/bin/node") === "");
ok("<prefix>/bin/<cmd> exposes the prefix only", toolchainDir("/opt/node22/bin/npx", "/home/u") === "/opt/node22");
ok(
  "a runtime under home exposes its own prefix, not home",
  toolchainDir("/home/u/.nvm/versions/node/v22/bin/npx", "/home/u") === "/home/u/.nvm/versions/node/v22",
);
let threw = false;
try {
  toolchainDir("/home/u/bin/server", "/home/u");
} catch {
  threw = true;
}
ok("a command in ~/bin is refused (would expose the whole home)", threw);
ok(
  "record accepts `read` (absolute paths) and it changes the signed hash",
  (() => {
    const a = normalizeReg({ id: "x", command: "node" }),
      b = normalizeReg({ id: "x", command: "node", read: ["/srv/x"] });
    return (
      a.ok &&
      b.ok &&
      b.rec.read[0] === "/srv/x" &&
      regHash(a.rec) !== regHash(b.rec) &&
      !normalizeReg({ id: "x", command: "node", read: ["rel/path"] }).ok
    );
  })(),
);
ok("a record without `read` keeps its old hash shape", !("read" in normalizeReg({ id: "x", command: "node" }).rec));

// ── the real cage ───────────────────────────────────────────────────────────────────────────────
const ready = mcpCageReady();
if (!ready.ok) {
  ok(`cage tools present (missing: ${ready.missing.join(", ")})`, false, "install them to run the rest");
} else {
  const home = mkdtempSync(join(tmpdir(), "pai-cage-home-"));
  const shared = mkdtempSync(join(tmpdir(), "pai-cage-read-"));
  writeFileSync(join(shared, "hello.txt"), "shared-ok");
  chmodSync(shared, 0o755); // as root the cage runs as its own user, which must be able to read a shared path
  const server = createServer((_, res) => res.end("host-loopback")).listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  const port = server.address().port;
  process.env.PAI_TEST_HOST_SECRET = "must-not-leak";
  const probe = `
    const fs = require("fs"); const out = {};
    const t = (k, f) => { try { out[k] = f(); } catch (e) { out[k] = "BLOCKED:" + (e.code || e.message); } };
    t("realHome", () => fs.readdirSync(${JSON.stringify(homedir())}).length);
    t("vault", () => fs.readdirSync(${JSON.stringify(join(homedir(), ".config", "pai-os"))}).length);
    t("repo", () => fs.readFileSync(${JSON.stringify(join(HERE, "server.mjs"))}).length);
    t("shared", () => fs.readFileSync(${JSON.stringify(join(shared, "hello.txt"))}, "utf8"));
    t("writeHome", () => (fs.writeFileSync(process.env.HOME + "/w.txt", "1"), "ok"));
    t("writeShared", () => (fs.writeFileSync(${JSON.stringify(join(shared, "w.txt"))}, "1"), "ok"));
    t("writeUsr", () => (fs.writeFileSync("/usr/w.txt", "1"), "ok"));
    out.uid = process.getuid();
    out.env = Object.keys(process.env).sort(); out.declared = process.env.MCP_TOKEN; out.leak = process.env.PAI_TEST_HOST_SECRET || null;
    fetch("http://127.0.0.1:${port}/", { signal: AbortSignal.timeout(3000) }).then((r) => r.text()).then((x) => { out.loopback = x; }, (e) => { out.loopback = "BLOCKED:" + ((e.cause && e.cause.code) || e.name); })
      .then(() => console.log(JSON.stringify(out)));`;
  try {
    const c = mcpCage({ command: process.execPath, args: ["-e", probe], env: { MCP_TOKEN: "tok-123" }, home, read: [shared] });
    ok("the command line is pasta → bwrap → server", c.cmd === "pasta" && c.args.includes("bwrap") && c.args.includes("--no-map-gw"));
    ok(
      "no loopback forwarding in either direction",
      ["-t", "-u", "-T", "-U"].every((f) => c.args[c.args.indexOf(f) + 1] === "none"),
    );
    ok("the whole filesystem is NOT mounted", !c.args.join(" ").includes("--ro-bind / /"));
    if (cageUser()) ok("as root, the cage runs as its own ordinary user", c.uid > 0 && c.gid > 0, JSON.stringify([c.uid, c.gid]));
    const user = c.uid !== undefined ? { uid: c.uid, gid: c.gid } : {};
    const r = spawnSync(c.cmd, c.args, { env: c.env, encoding: "utf8", timeout: 30000, ...user });
    let o = {};
    try {
      o = JSON.parse(r.stdout.trim().split("\n").pop());
    } catch {}
    const blocked = (v) => typeof v === "string" && v.startsWith("BLOCKED");
    ok("probe ran inside the cage", Object.keys(o).length > 0, (r.stderr || "").slice(-300));
    ok(
      "real home is empty inside (only the path to the jail home)",
      o.realHome === 0 || o.realHome === 1 || blocked(o.realHome),
      String(o.realHome),
    );
    ok("vault is not there", blocked(o.vault), String(o.vault));
    ok("OS repo is not there", blocked(o.repo), String(o.repo));
    ok("a path listed in `read` is readable", o.shared === "shared-ok", String(o.shared));
    ok("…but not writable", blocked(o.writeShared), String(o.writeShared));
    ok("its private home is writable", o.writeHome === "ok" && existsSync(join(home, "w.txt")), String(o.writeHome));
    ok("system dirs are read-only", blocked(o.writeUsr), String(o.writeUsr));
    ok("host loopback is unreachable", blocked(o.loopback), String(o.loopback));
    ok("declared env is passed", o.declared === "tok-123");
    ok("the orchestrator's env is not", o.leak === null && !(o.env || []).includes("PAI_TEST_HOST_SECRET"), JSON.stringify(o.env));

    // closing the client leaves no server process behind
    const marker = "pai-cage-marker-" + process.pid;
    const client = createMcpClient({
      command: process.execPath,
      args: [join(HERE, "tests", "mcp-mock-server.mjs"), marker],
      home,
      read: [HERE],
      timeoutMs: 8000,
    });
    await client.listTools();
    const alive = () => spawnSync("pgrep", ["-f", marker], { encoding: "utf8" }).stdout.trim().split("\n").filter(Boolean).length;
    const before = alive();
    client.close();
    await new Promise((r) => setTimeout(r, 800));
    ok("close() kills the whole caged tree", before > 0 && alive() === 0, `before=${before} after=${alive()}`);
  } finally {
    server.close();
    rmSync(home, { recursive: true, force: true });
    rmSync(shared, { recursive: true, force: true });
  }
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
