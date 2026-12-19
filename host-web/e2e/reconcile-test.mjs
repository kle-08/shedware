// Deterministic tests for the missed-event re-sync helpers (host-web/js/reconcile.js). Pure, no browser:
//   node host-web/e2e/reconcile-test.mjs
// Covers the "design finished but its card only shows after a reload" class: the live design-ready event
// was lost, the stored history has the design, and the thread must pick it up without a reload.
import { missingDesigns, anySince } from "../js/reconcile.js";

let pass = 0,
  fail = 0;
const ok = (n, c, x = "") => {
  c ? pass++ : fail++;
  console.log(`${c ? "✓" : "✗ FAIL"}  ${n}${c ? "" : "  → " + x}`);
};
const u = (created_at, data) => ({ created_at, data });
const none = () => false;

const history = [
  u("2026-12-09T05:00:00.000Z", { role: "user", text: "thiết kế app ghi chú" }),
  u("2026-12-09T05:00:02.000Z", { role: "os", text: "Đang thiết kế…" }),
  u("2026-12-09T05:03:10.000Z", { role: "os", text: "Xong bản thiết kế", design_id: "dsg_a", design_name: "Ghi chú" }),
  u("2026-12-09T05:20:00.000Z", { role: "os", text: "Xong bản thiết kế", design_id: "dsg_b", design_name: "Lịch" }),
];

{
  const m = missingDesigns(history, none);
  ok(
    "D1 an empty thread is missing every stored design, oldest first",
    m.length === 2 && m[0].id === "dsg_a" && m[1].id === "dsg_b",
    JSON.stringify(m),
  );
  ok("D2 name + timestamp come from the stored utterance", m[0].name === "Ghi chú" && m[0].ts === "2026-12-09T05:03:10.000Z");
}
{
  const m = missingDesigns(history, (id) => id === "dsg_a");
  ok("D3 THE BUG: the live event for dsg_b was lost → it is the one reported missing", m.length === 1 && m[0].id === "dsg_b");
  ok("D4 everything already on screen → nothing to add (no duplicate cards)", missingDesigns(history, () => true).length === 0);
}
{
  const dup = [...history, u("2026-12-09T05:21:00.000Z", { role: "os", design_id: "dsg_b", design_name: "Lịch" })];
  ok("D5 a design stored twice yields one card", missingDesigns(dup, none).filter((d) => d.id === "dsg_b").length === 1);
  const shuffled = [history[3], history[0], history[2], history[1]];
  ok(
    "D6 order of the input does not matter",
    missingDesigns(shuffled, none)
      .map((d) => d.id)
      .join() === "dsg_a,dsg_b",
  );
  ok(
    "D7 plain messages, bad ids and junk are ignored",
    missingDesigns([u("x", { role: "os", text: "hi" }), u("x", { design_id: 7 }), u("x", { design_id: "" }), null, {}, u("x", null)], none)
      .length === 0,
  );
  ok(
    "D8 not an array → empty (a failed fetch can't break the thread)",
    missingDesigns(null, none).length === 0 && missingDesigns(undefined, none).length === 0,
  );
}
{
  const m = missingDesigns(history, none);
  const started = Date.parse("2026-12-09T05:18:00.000Z"); // the in-progress card went up here
  ok("S1 a design that landed after the card started clears it", anySince(m, started) === true);
  ok("S2 only OLDER designs missing → the card keeps waiting", anySince(m.slice(0, 1), started) === false);
  ok(
    "S3 numeric timestamps work too; a bad one never counts",
    anySince([{ ts: started + 5 }], started) && !anySince([{ ts: "garbage" }, { ts: undefined }], started),
  );
  ok("S4 nothing missing → keep waiting", anySince([], started) === false);
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
