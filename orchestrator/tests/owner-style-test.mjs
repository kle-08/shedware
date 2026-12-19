// Tests for the owner's standing app-style rules: storage as notes, the prompt block, reach into the
// build/design/master prompts, and that the distiller cannot see or write them. Run with node 22.
import "./test-env.mjs"; // FIRST: throwaway folders + the write guard
import { rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { openDb } from "../storage/db.mjs";
import { makeEntities, ALL_GRANTS } from "../storage/entities.mjs";
import { STYLE_TOPIC, ownerStyle, styleBlock, withoutStyle, withoutStyleOps } from "../master/owner-style.mjs";
import { jsAuthoringPrompt, designPromptFor } from "../build/builder.mjs";
import { promptFor, validatePlan } from "../master/master.mjs";
import { applyMemoryOps, currentMemory } from "../master/distill.mjs";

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

const dbPath = join(tmpdir(), `pai-style-${process.pid}.db`);
const db = openDb(dbPath);
const E = makeEntities(db._db);
const note = (text, topic, source = "remember") =>
  E.commit({ actor: "master", grants: ALL_GRANTS, ops: [{ kind: "create", type: "note", data: { text, topic, source } }] });
const RULE = "Ít nút: chỉ để các hành động chính, phần phụ gom vào menu.";
try {
  E.seedCoreTypes();
  check("no notes → no rules, empty block", ownerStyle(E, ALL_GRANTS).length === 0 && styleBlock([]) === "");
  note("An thích cà phê", "chung");
  note(RULE, STYLE_TOPIC);
  note("Luôn có dark mode.", STYLE_TOPIC);
  const rules = ownerStyle(E, ALL_GRANTS);
  check("only app-style notes are rules", rules.length === 2 && rules.includes(RULE) && !rules.includes("An thích cà phê"));

  const block = styleBlock(rules);
  check("block lists every rule verbatim", block.includes(`- ${RULE}`) && block.includes("- Luôn có dark mode."));
  check(
    "block: request wins, no rework of untouched parts",
    block.includes("current request wins") && block.includes("do NOT rework untouched parts"),
  );

  const spec = (o) => ({ id: "x", title: "X", version: "0.1.1", runtime: "js", view: true, brief: "app ghi chú", changeText: "", ...o });
  check("JS create prompt carries the rules", jsAuthoringPrompt(spec({ isModify: false, ownerStyle: rules })).includes(`- ${RULE}`));
  check(
    "JS modify prompt carries the rules",
    jsAuthoringPrompt(spec({ isModify: true, changeText: "thêm tìm kiếm", ownerStyle: rules })).includes(`- ${RULE}`),
  );
  check(
    "no rules → no block in the build prompt",
    !jsAuthoringPrompt(spec({ isModify: false, ownerStyle: [] })).includes("STANDING PREFERENCES"),
  );
  check("designer prompt + block", (designPromptFor("app ghi chú", { langName: "Vietnamese" }) + block).includes(`- ${RULE}`));

  const mp = promptFor({ apps: [], openApp: null, message: "hi", recent: [], appStyle: rules });
  check("master sees the rules in their own section", mp.includes("STANDING APP-STYLE RULES") && mp.includes(`- ${RULE}`));
  check("master is told not to repeat them in build text", mp.includes("do NOT repeat them"));
  check(
    "master without rules shows none",
    promptFor({ apps: [], openApp: null, message: "hi", recent: [] }).includes("STANDING APP-STYLE RULES"),
  );

  const v = validatePlan(
    {
      reply: "ok",
      actions: [
        { tool: "remember", text: RULE, topic: "app-style" },
        { tool: "remember", text: "mua sữa", topic: "whatever" },
      ],
    },
    { apps: [], openApp: null },
  );
  check("remember keeps topic app-style", v.actions[0].topic === "app-style");
  check("remember drops any other topic", v.actions[1].topic === undefined);

  const cur = currentMemory(E, ALL_GRANTS);
  const seen = withoutStyle(cur);
  check("distiller is not shown the rules", cur.length === 3 && seen.length === 1 && seen[0].text === "An thích cà phê");
  const ops = withoutStyleOps([
    { op: "add", topic: STYLE_TOPIC, text: "Thích màu tím" },
    { op: "add", topic: "general", text: "Ở Sài Gòn" },
  ]);
  check("distiller cannot add a rule", ops.length === 1 && ops[0].topic === "general");
  applyMemoryOps(E, ALL_GRANTS, ops);
  check("rules unchanged after a distill pass", ownerStyle(E, ALL_GRANTS).length === 2);
} finally {
  try {
    db._db.close();
  } catch {}
  rmSync(dbPath, { force: true });
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
