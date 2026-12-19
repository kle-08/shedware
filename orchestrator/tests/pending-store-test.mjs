// Tests for pending-store: a mutation survives a "restart" (a fresh store on the same file), the Map API
// behaves, and a stale entry (its bundleDir gone) is dropped on load. Run: node orchestrator/tests/pending-store-test.mjs
import "./test-env.mjs"; // FIRST: throwaway folders + the write guard
import { mkdtempSync, mkdirSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createPendingStore } from "../build/pending-store.mjs";

let pass = 0,
  fail = 0;
const ok = (n, c, x = "") => {
  c ? pass++ : fail++;
  console.log(`${c ? "✓" : "✗ FAIL"}  ${n}${c ? "" : "  " + x}`);
};

const root = mkdtempSync(join(tmpdir(), "pai-pend-"));
const file = join(root, "sub", "pending.json"); // parent dir does not exist yet → store must mkdir it
const bundle = join(root, "bundle-0.1.0");
mkdirSync(bundle, { recursive: true });

try {
  // 1) set persists; a fresh store (= a restart) reloads it.
  const s1 = createPendingStore(file);
  s1.set("req-1", { spec: { id: "app", version: "0.1.0" }, bundleDir: bundle, bundleHash: "h1", prevCaps: { net: true } });
  s1.set("svc-1", { kind: "service", bundleHash: "h2", svc: { id: "db", port: 5432 } });
  ok("file written on set", existsSync(file));
  const s2 = createPendingStore(file); // simulate restart
  ok("app entry survives restart", JSON.stringify(s2.get("req-1")?.spec) === JSON.stringify({ id: "app", version: "0.1.0" }));
  ok("service entry (no bundleDir) survives restart", s2.get("svc-1")?.svc?.id === "db");
  ok("size restored", s2.size === 2);

  // 2) delete persists.
  s2.delete("svc-1");
  const s3 = createPendingStore(file);
  ok("delete survives restart", !s3.has("svc-1") && s3.has("req-1"));

  // 3) a stale entry (bundleDir removed) is dropped on the next load.
  rmSync(bundle, { recursive: true, force: true });
  const s4 = createPendingStore(file);
  ok("stale entry (bundleDir gone) dropped on load", !s4.has("req-1") && s4.size === 0);

  // 4) Map API: entries()/iteration/keys work (server + pipeline rely on these).
  const s5 = createPendingStore(join(root, "p2.json"));
  s5.set("a", { bundleHash: "x" });
  s5.set("b", { bundleHash: "y" });
  ok("entries() yields the pairs", [...s5.entries()].length === 2);
  ok(
    "for..of iterates",
    (() => {
      let n = 0;
      for (const _ of s5) n++;
      return n === 2;
    })(),
  );
  ok("keys() works", [...s5.keys()].sort().join(",") === "a,b");

  // 5) corrupt file → start empty, never throw.
  const bad = join(root, "bad.json");
  mkdirSync(root, { recursive: true });
  const { writeFileSync } = await import("node:fs");
  writeFileSync(bad, "{not json");
  const s6 = createPendingStore(bad);
  ok("corrupt file → empty store, no throw", s6.size === 0);
} catch (e) {
  ok(
    "exception",
    false,
    String((e && e.stack) || e)
      .split("\n")
      .slice(0, 3)
      .join(" | "),
  );
} finally {
  rmSync(root, { recursive: true, force: true });
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
