// Tests for the per-app review store + the chat / master renderings of a verdict. Run with node 22.
import "./test-env.mjs"; // FIRST: throwaway folders + the write guard
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createReviewStore, reviewMessage, reviewForMaster } from "../master/review-store.mjs";
import { promptFor } from "../master/master.mjs";

let pass = 0,
  fail = 0;
const check = (name, ok) => {
  if (ok) {
    pass++;
    console.log(`✓  ${name}`);
  } else {
    fail++;
    console.log(`✗  ${name}`);
  }
};

const root = mkdtempSync(join(tmpdir(), "pai-review-"));
const file = join(root, "sub", "reviews.json");
const issues = Array.from({ length: 6 }, (_, i) => `issue ${i + 1} ` + "x".repeat(300));
try {
  const store = createReviewStore(file);
  check("empty store → get null, latest null", store.get("a") === null && store.latest() === null);
  const rec = store.set({ ok: true, app_id: "doc-sach", name: "Đọc sách", good: false, issues }, "0.1.15");
  check("set keeps every issue in full", rec.issues.length === 6 && rec.issues[5] === issues[5]);
  check("persists across a reload", createReviewStore(file).get("doc-sach").issues.length === 6);
  await new Promise((r) => setTimeout(r, 5));
  store.set({ ok: true, app_id: "ghi-chu", name: "Ghi chú", good: true, issues: [] }, "0.1.2");
  check("latest = most recent review", store.latest().app_id === "ghi-chu");

  const msg = reviewMessage(rec, "vi");
  check(
    "chat message lists all 6 issues, numbered, uncut",
    issues.every((s, i) => msg.includes(`${i + 1}. ${s}`)),
  );
  check("chat message states the count", msg.startsWith("Xem lại Đọc sách xong: 6 vấn đề."));
  check("good verdict → short ok line", /ổn/.test(reviewMessage(store.get("ghi-chu"), "vi")));
  check(
    "failed review → says so with the reason",
    reviewMessage(store.set({ ok: false, app_id: "x", name: "X", error: "không chụp được màn hình" }, ""), "vi").includes(
      "không chụp được màn hình",
    ),
  );
  check("english message", reviewMessage(rec, "en").startsWith("Reviewed Đọc sách: 6 issues."));

  const forMaster = reviewForMaster(rec, "0.1.15");
  check(
    "master view carries all 6 issues verbatim",
    issues.every((s) => forMaster.includes(s)),
  );
  check("master view: same version → not marked stale", !forMaster.includes("may already be fixed"));
  check("master view: newer app version → marked stale", reviewForMaster(rec, "0.1.19").includes("the app is now 0.1.19"));
  check("master view: failed review / none → empty", reviewForMaster(store.get("x")) === "" && reviewForMaster(null) === "");

  const prompt = promptFor({
    apps: [{ id: "doc-sach", name: "Đọc sách" }],
    openApp: "doc-sach",
    message: "5 vấn đề nào",
    recent: [],
    diagnostics: { recent: [], openApp: null, review: forMaster },
  });
  check(
    "master prompt contains the full review",
    issues.every((s) => prompt.includes(s)),
  );
  check(
    "master prompt without a review has no LAST REVIEW block",
    !promptFor({ apps: [], openApp: null, message: "hi", recent: [], diagnostics: { recent: [] } }).includes("LAST REVIEW of app"),
  );
  check("master is told the verdict lands in chat", prompt.includes("posts the FULL verdict in chat"));
} finally {
  rmSync(root, { recursive: true, force: true });
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
