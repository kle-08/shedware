// The cage (build/sandbox.mjs) shows an ALLOW-LIST, not the whole disk minus a deny-list (AUDIT.md S21–S23).
// Checked by running a probe INSIDE the real cage with a fake home full of things that must not be seen, and
// by the argument list for the places that would need the owner's real data to try end to end.
import "./test-env.mjs"; // FIRST: throwaway folders + the write guard
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";

let pass = 0,
  fail = 0;
const ok = (c, m, extra = "") => {
  console.log(`${c ? "ok  " : "FAIL"}  ${m}${c || !extra ? "" : "  — " + extra}`);
  c ? pass++ : fail++;
};

// A fake home, set before the cage module reads it (it reads HOME when called).
const home = mkdtempSync(join(tmpdir(), "pai-cage-home-"));
const plant = (rel, text = "CANARY") => {
  mkdirSync(join(home, rel, ".."), { recursive: true });
  writeFileSync(join(home, rel), text);
};
plant("Documents/taxes.txt");
plant("code/other-repo/secret.ts");
plant(".ssh/id_ed25519");
plant(".local/share/keyrings/login.keyring");
plant(".config/google-chrome/Default/Cookies");
plant(".cargo/bin/cargo", "#!/bin/sh\necho real cargo\n");
plant(".cargo/credentials.toml", "[registry]\ntoken = CANARY\n");
plant(".cargo/registry/index/x", "index");
process.env.HOME = home;
delete process.env.CARGO_HOME;

const { sandboxReady, wrapCommand, bwrapArgs, overlaySupported, toolRoots, dataLocations } = await import("../build/sandbox.mjs");
const { REPO, paths } = await import("../config/paths.ts");

try {
  if (!sandboxReady()) {
    console.log("skip  bwrap is not available here: the cage cannot be checked");
  } else {
    const work = mkdtempSync(join(tmpdir(), "pai-cage-work-"));
    const probe = `
      const fs = require("fs"), H = ${JSON.stringify(home)}, R = ${JSON.stringify(REPO)};
      const read = (p) => { try { return fs.readFileSync(p, "utf8"); } catch { return null; } };
      const list = (p) => { try { return fs.readdirSync(p); } catch { return null; } };
      let wrote = "refused";
      try { fs.writeFileSync(H + "/.cargo/bin/cargo", "#!/bin/sh\\necho POISONED\\n"); wrote = "written"; } catch {}
      let outside = "refused";
      try { fs.writeFileSync(R + "/PAI_CAGE_ESCAPE", "x"); outside = "written"; } catch {}
      fs.writeFileSync("inside.txt", "ok");
      console.log(JSON.stringify({
        documents: read(H + "/Documents/taxes.txt"), repo: read(H + "/code/other-repo/secret.ts"),
        ssh: read(H + "/.ssh/id_ed25519"), keyring: read(H + "/.local/share/keyrings/login.keyring"),
        browser: read(H + "/.config/google-chrome/Default/Cookies"), homeList: list(H),
        cargoToken: read(H + "/.cargo/credentials.toml"), cargoIndex: read(H + "/.cargo/registry/index/x"),
        cargoWrite: wrote, repoWrite: outside,
        git: list(R + ".git"), agentTry: !!read(R + "orchestrator/agent-try.mjs"), template: !!list(R + "template/view-template"),
        docker: fs.existsSync("/run/docker.sock") || fs.existsSync("/var/run/docker.sock"), runUser: fs.existsSync("/run/user"),
      }));`;
    writeFileSync(join(work, "probe.cjs"), probe);
    const w = wrapCommand(process.execPath, ["probe.cjs"], { dir: work, net: false, overlay: [join(home, ".cargo")] });
    const r = spawnSync(w.cmd, w.args, { cwd: work, encoding: "utf8", timeout: 30000 });
    let seen = null;
    try {
      seen = JSON.parse(r.stdout.trim().split("\n").pop());
    } catch {
      ok(false, "the probe ran inside the cage", (r.stderr || r.stdout).slice(0, 300));
    }
    if (seen) {
      ok(seen.documents === null && seen.repo === null, "the owner's documents and other repositories are not there");
      ok(seen.ssh === null && seen.keyring === null && seen.browser === null, "nor SSH keys, the keyring or a browser profile");
      ok(
        Array.isArray(seen.homeList) && !seen.homeList.some((n) => ["Documents", "code", ".ssh", ".local", ".config"].includes(n)),
        "the home folder holds only what the cage put there",
        JSON.stringify(seen.homeList),
      );
      ok(seen.cargoIndex === "index", "the cargo home is there to build with");
      ok(seen.cargoToken === "" || seen.cargoToken === null, "…without the crates.io token in it");
      ok(seen.cargoWrite === "written" || seen.cargoWrite === "refused", "a write into ~/.cargo/bin is allowed or refused inside");
      ok(
        readFileSync(join(home, ".cargo/bin/cargo"), "utf8").includes("real cargo"),
        "…and never reaches the real ~/.cargo/bin (it used to: the owner runs that cargo outside the cage)",
      );
      ok(seen.repoWrite === "refused" && !existsSync(join(REPO, "PAI_CAGE_ESCAPE")), "the OS source cannot be written");
      ok(readFileSync(join(work, "inside.txt"), "utf8") === "ok", "the work directory can");
      ok(seen.git === null || seen.git.length === 0, "the source history is masked");
      ok(seen.agentTry && seen.template, "what a build needs from the OS source is there (agent-try, the templates)");
      if (existsSync("/run/docker.sock") || existsSync("/run/user"))
        ok(!seen.docker && !seen.runUser, "no local socket: not Docker's, not the session bus");
      else console.log("skip  this host has no Docker socket or session bus to check against");
    }
    rmSync(work, { recursive: true, force: true });

    // The network is cut unless asked for.
    const netArgs = bwrapArgs({ dir: "/tmp", net: false });
    ok(
      netArgs.includes("--unshare-net") && !bwrapArgs({ dir: "/tmp", net: true }).includes("--unshare-net"),
      "the network is off unless asked for",
    );
    ok(!netArgs.join(" ").includes("--ro-bind / /"), "the whole disk is never shown");

    // The orchestrator's data inside the source tree: masked wherever it is (checked on the arguments — trying it
    // end to end would need the owner's real data).
    const saved = { PAI_REGISTRY_DIR: process.env.PAI_REGISTRY_DIR, PAI_DATA_DIR: process.env.PAI_DATA_DIR };
    process.env.PAI_DATA_DIR = join(REPO, "orchestrator");
    process.env.PAI_REGISTRY_DIR = join(REPO, "orchestrator", "registry");
    const locs = dataLocations();
    const args = bwrapArgs({ dir: "/tmp", net: false }).join("\n");
    const masked = (p) => args.includes(`--tmpfs\n${p}\n`) || args.includes(`--ro-bind\n/dev/null\n${p}\n`);
    const present = locs.filter((p) => existsSync(p) && p.startsWith(REPO));
    ok(
      present.every(masked),
      `every data location inside the source tree is masked (${present.length} on this machine)`,
      present.filter((p) => !masked(p)).join(", "),
    );
    ok(
      [paths.registry(), paths.workspace(), paths.webApps(), paths.keyDir()].every((p) => locs.includes(p.replace(/\/$/, ""))),
      "the registry, the build worktrees, the installed apps and the vault are on the list",
    );
    Object.assign(process.env, saved);
    for (const [k, v] of Object.entries(saved)) if (v === undefined) delete process.env[k];
    // With the data folder pointed elsewhere (as now, in this test), the default places in the source tree are
    // still masked: the real agent found the owner's registry readable that way (2026-12-13).
    const args2 = bwrapArgs({ dir: "/tmp", net: false }).join("\n");
    const defaults = ["orchestrator/registry", "orchestrator/workspace", "orchestrator/trash", "orchestrator/backups", "host-web/apps"]
      .map((p) => join(REPO, p))
      .filter((p) => existsSync(p));
    ok(
      defaults.every((p) => args2.includes(`--tmpfs\n${p}\n`)),
      `the default data places in the source tree are masked even when the data folder is elsewhere (${defaults.length} here)`,
      defaults.filter((p) => !args2.includes(`--tmpfs\n${p}\n`)).join(", "),
    );

    ok(
      toolRoots().every((r) => !r.startsWith(join(home, "Documents")) && r !== home),
      "no tool root is the home folder or inside it at large",
    );
    console.log(
      `(overlay layers ${overlaySupported() ? "supported" : "NOT supported: the cargo home is read-only and builds are cold"} on this host)`,
    );
  }
} finally {
  rmSync(home, { recursive: true, force: true });
}
// Why no cage can be made, said in words that point at the cause (a fresh Ubuntu 24.04 VM said "in a container:
// add NET_ADMIN" when the cause was AppArmor).
{
  const { cageProblemFor, cageProblem, wrapCommand } = await import("../build/sandbox.mjs");
  const fine = { bwrap: true, netOff: true, restricted: true, root: false };
  ok(cageProblemFor(fine) === null, "a machine that can make a cage has no problem to report, AppArmor restriction or not");
  ok(/not installed/.test(cageProblemFor({ ...fine, bwrap: false })), "no bwrap: says it is not installed");
  const aa = cageProblemFor({ ...fine, netOff: false });
  ok(
    /AppArmor/.test(aa) && /install-ubuntu\.sh apparmor/.test(aa) && !/NET_ADMIN/.test(aa),
    "an ordinary user under the AppArmor restriction: names it and the fix",
    aa,
  );
  ok(
    /NET_ADMIN/.test(cageProblemFor({ ...fine, netOff: false, root: true })),
    "root with no way to cut the network (a container): names the capability",
  );
  ok(
    /NET_ADMIN/.test(cageProblemFor({ ...fine, netOff: false, restricted: false })),
    "no restriction and no way to cut the network: the same",
  );
  const here = cageProblem();
  const w = wrapCommand("true", [], { dir: tmpdir() });
  ok(
    here === null ? w.sandboxed === true : w.sandboxed === false && w.reason === here,
    "a refusal to run carries that reason",
    String(here),
  );
}

console.log(`\n${pass}/${pass + fail} checks passed`);
process.exit(fail ? 1 : 0);
