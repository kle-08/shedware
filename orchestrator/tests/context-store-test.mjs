// Tests for the per-app context-pack store: set/get/has/remove + persistence across a reload. Run with node 22.
import "./test-env.mjs"; // FIRST: throwaway folders + the write guard
import { mkdtempSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createContextStore } from "../master/context-store.mjs";

let pass = 0,
  fail = 0;
const ok = (n, c, x = "") => {
  c ? pass++ : fail++;
  console.log(`${c ? "✓" : "✗ FAIL"}  ${n}${c ? "" : "  " + x}`);
};

const root = mkdtempSync(join(tmpdir(), "pai-ctx-"));
const file = join(root, "sub", "context-packs.json"); // parent missing → store must mkdir

try {
  const s = createContextStore(file);
  ok("get on empty → ''", s.get("app1") === "" && s.has("app1") === false);
  s.set("app1", "Viết ngắn gọn, lịch sự. Ký tên An.");
  ok("set then get", s.get("app1") === "Viết ngắn gọn, lịch sự. Ký tên An." && s.has("app1"));
  ok("file written", existsSync(file));

  const s2 = createContextStore(file); // reload
  ok("pack survives reload", s2.get("app1").includes("ngắn gọn"));
  ok("other app still empty", s2.get("app2") === "");

  s2.set("app2", "pack2");
  s2.set("app1", ""); // clearing via empty
  const s3 = createContextStore(file);
  ok("empty set clears the pack", s3.get("app1") === "" && !s3.has("app1"));
  ok("unrelated app unaffected", s3.get("app2") === "pack2");

  s3.remove("app2");
  ok("remove works + persists", !createContextStore(file).has("app2"));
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
