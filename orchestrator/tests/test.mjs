// End-to-end test of the M3 pipeline with the mock builder: create -> approval
// -> publish; modify (no cap change) -> agent-signed; modify needing notify ->
// approval; and the agent-command security contract.
import { TEST_REGISTRY, TEST_WEB_APPS, cleanupTestDirs } from "./test-env.mjs"; // FIRST: redirect build outputs to temp
import { ensureKeys, verifyWith } from "../security/keys.mjs";
import { openDb } from "../storage/db.mjs";
import { specFromRequest, mockBuilder, agentArgv } from "../build/builder.mjs";
import { process_, finalizeApproval, createWorktree, REPO, cargoErrorSummary } from "../build/pipeline.mjs";
import { generateKeyPairSync, createPrivateKey, sign } from "node:crypto";
import { readFileSync, writeFileSync, existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

const results = [];
const check = (name, cond, extra = "") => {
  results.push({ name, ok: !!cond });
  console.log(`${cond ? "ok  " : "FAIL"}  ${name}${extra ? "  — " + extra : ""}`);
};

const pub = ensureKeys();

// Simulated device key (the Flip holds this in WebCrypto).
const device = generateKeyPairSync("ed25519", {
  publicKeyEncoding: { type: "spki", format: "pem" },
  privateKeyEncoding: { type: "pkcs8", format: "pem" },
});
const deviceSign = (msg) => {
  const ts = Date.now();
  return `${ts}.${sign(null, Buffer.from(`${msg}\n${ts}`), createPrivateKey(device.privateKey)).toString("base64")}`;
};

const dbPath = join(tmpdir(), `pai-orch-${process.pid}.db`);
const db = openDb(dbPath);
// These checks were written for the fixed-card tier, whose mock builder honours the `quantity` and `buggy`
// flags. A plain request resolves to the view tier today, where the mock ignores them and a "modify" would
// change nothing (and be rejected as a no-op). Pin the card tier so the pipeline is exercised as intended.
const cards = (spec) => ({ ...spec, tier: "cards", view: false, template: "app-template" });
const ctx = { db, specFromRequest: (...a) => cards(specFromRequest(...a)), pending: new Map() };

try {
  // A — create a new app: new app => owner approval required.
  const idA = db.enqueue("create_app", "Danh sách đi chợ");
  const a = await process_(ctx, db.getRequest(idA), mockBuilder);
  const appId = a.spec.id; // derived from the request text
  check("create needs owner approval", a.status === "awaiting_approval" && a.signer === "owner", a.status + " " + (a.error || ""));
  check("new app flags storage as added capability", a.capsAdded?.includes("storage"));

  const approvedA = finalizeApproval(
    ctx,
    idA,
    { decision: "approve", signature: deviceSign(`${idA}:${a.bundleHash}:approve`) },
    device.publicKey,
  );
  check("owner approval publishes with owner signature", approvedA.ok && approvedA.signer === "owner", approvedA.error || "");
  check("app installed into host-web", existsSync(join(TEST_WEB_APPS, appId, "app.js")));

  const sums = readFileSync(join(TEST_REGISTRY, appId, "0.1.0", "SHA256SUMS"));
  const sigs = JSON.parse(readFileSync(join(TEST_REGISTRY, appId, "0.1.0", "SIGNATURES"), "utf8"));
  check("owner signature verifies against owner pubkey", verifyWith(pub.owner, sums, sigs.owner));
  check("bad device signature is rejected", !finalizeApproval(ctx, 999, {}, device.publicKey).ok);

  // The public keys the shell trusts are copied next to the apps folder of THIS run, never into the real shell.
  check("trust keys were written beside the test's own apps folder", existsSync(join(TEST_WEB_APPS, "..", "keys", "owner.pub")));

  // MA0 — the published bundle persists its source so a later modify can seed from it.
  check("published bundle persists src/lib.rs", existsSync(join(TEST_REGISTRY, appId, "0.1.0", "src", "lib.rs")));

  // MA0 — createWorktree seeds the worktree from spec.seedSrc (modify/heal start
  // from the app's current code, not the blank template).
  const marker = "// SEED-MARKER-" + process.pid;
  const seedFile = join(tmpdir(), `pai-seed-${process.pid}.rs`);
  writeFileSync(seedFile, `${marker}\n#![no_std]\n`);
  const wt = createWorktree({ id: "seed-probe", version: "0.1.0", template: "app-template", seedSrc: seedFile });
  check("createWorktree seeds src from spec.seedSrc", readFileSync(join(wt, "src", "lib.rs"), "utf8").includes(marker));
  rmSync(wt, { recursive: true, force: true });
  rmSync(seedFile, { force: true });

  // (MA2's conversation table was replaced by `utterance` entities at E3/D6 — the
  //  master's memory is now entity-based; see entity-test.mjs.)

  // B — modify, add quantity field: no capability change => agent-signed, no approval.
  const idB = db.enqueue("modify_app", "thêm ô số lượng", appId);
  const b = await process_(ctx, db.getRequest(idB), mockBuilder);
  check(
    "modify (quantity) auto-publishes, agent-signed",
    b.status === "published" && b.signer === "agent",
    b.status + " " + (b.error || ""),
  );
  check("version bumped to 0.1.1", b.spec.version === "0.1.1", b.spec.version);

  // C — modify that needs notify: capability increase => owner approval.
  const idC = db.enqueue("modify_app", "nhắc tôi khi thêm món", appId);
  const c = await process_(ctx, db.getRequest(idC), mockBuilder);
  check("notify request requires approval", c.status === "awaiting_approval" && c.signer === "owner", c.status + " " + (c.error || ""));
  check("notify listed as added capability", c.capsAdded?.includes("notify"));

  // C2 — the same change asked for by a pass with nobody there (the nightly improver): what it built needs
  // the owner, so it is not installed and NOTHING is left waiting (AUDIT.md S33).
  {
    const before = ctx.pending.size;
    const live = db.latestVersion(appId).version;
    const u = await process_(ctx, { kind: "modify_app", app_id: appId, text: "nhắc tôi khi thêm món", unattended: true }, mockBuilder);
    check("an unattended change that needs the owner is not installed", u.status === "needs_owner", u.status + " " + (u.error || ""));
    check("…it says which permission it wanted", u.capsAdded?.includes("notify"), JSON.stringify(u.capsAdded));
    check("…and leaves nothing pending, under no request id either", ctx.pending.size === before && !ctx.pending.has(undefined));
    check("…and the installed version is the one from before", db.latestVersion(appId).version === live, db.latestVersion(appId).version);
  }

  // D — security contract on the real agent command.
  const argv = agentArgv({ title: "x" }, "/tmp/wt");
  check("agent toolset restricted", argv.includes("--allowedTools") && /Bash\(cargo/.test(argv.join(" ")));
  check("agent command never references the key dir", !argv.join(" ").includes("pai-os"));
  const settings = readFileSync(join(REPO, ".claude", "settings.json"), "utf8");
  check("owner key path denied to Claude Code", settings.includes("pai-os"));

  // E — build-error reporting surfaces the REAL rustc diagnostics, not the useless tail footer a blind
  //     slice(-N) grabs (the chat/activity error line the owner actually reads).
  const clog = `error[E0152]: found duplicate lang item \`panic_impl\`\nerror[E0432]: unresolved import \`crate::bindings\`\nwarning: generated 3 warnings\nerror: aborting due to 2 previous errors\nSome errors have detailed explanations: E0152, E0432.\nerror: could not compile \`app\``;
  const sum = cargoErrorSummary(clog);
  check("cargoErrorSummary surfaces the real error code", sum.includes("E0152") && sum.includes("duplicate lang item"));
  check("cargoErrorSummary drops the useless footer", !sum.includes("Some errors have detailed") && !sum.includes("could not compile"));
  check(
    "cargoErrorSummary trims long output at a word boundary with ellipsis",
    (() => {
      const s = cargoErrorSummary("error[E0001]: alpha beta gamma delta epsilon zeta eta theta iota kappa lambda", 40);
      return s.endsWith("…") && s.length <= 41 && !s.slice(0, -1).endsWith(" ");
    })(),
  );
  check(
    "cargoErrorSummary falls back to tail when no error line",
    cargoErrorSummary("linker failed\nld: symbol not found").includes("symbol not found"),
  );
} catch (e) {
  check("exception", false, String(e).split("\n")[0]);
} finally {
  db._db.close();
  rmSync(dbPath, { force: true });
  cleanupTestDirs();
}

const failed = results.filter((r) => !r.ok).length;
console.log(`\n${results.length - failed}/${results.length} checks passed`);
process.exit(failed ? 1 : 0);
