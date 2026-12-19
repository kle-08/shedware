// Run the master eval cases against the REAL model (AUDIT.md step 0.4). Costs money — run by hand:
//
//   node orchestrator/evals/run-master.ts                 run all, compare with the saved baseline
//   node orchestrator/evals/run-master.ts --only=remove   only cases whose id contains "remove"
//   node orchestrator/evals/run-master.ts --save          also save this run as the new baseline
//
// Reports, per case: pass/fail, the tools emitted, how many model calls the turn took and what it cost.
// And for the run: pass rate, calls per turn, total cost, and the share of input read from the prompt
// cache — the numbers a prompt change is judged by.
import { AsyncLocalStorage } from "node:async_hooks";
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { planActions } from "../master/master.mjs";
import { BASE, CASES, type Action, type Case } from "./master-cases.ts";

const HERE = dirname(fileURLToPath(import.meta.url));
const BASELINE = join(HERE, "master-baseline.json");
const args = process.argv.slice(2);
const only = (args.find((a) => a.startsWith("--only=")) || "").slice(7);
const SAVE = args.includes("--save");
const CONCURRENCY = 4;

type Usage = { calls: number; cost: number; fresh: number; write: number; read: number };
type Result = { id: string; pass: boolean; why: string; tools: string[]; reply: string } & Usage;

// Every model call logs one "[usage] …" line to stderr. Catch those lines and add them to the case that
// was running in that async context, so calls and cost are known per turn.
const store = new AsyncLocalStorage<Usage>();
const realError = console.error;
console.error = (...parts: unknown[]) => {
  const line = parts.map(String).join(" ");
  const m = line.match(/^\[usage\] \S+ cost=\$([\d.]+) in=\d+(?: \(fresh=(\d+) write=(\d+) read=(\d+)\))? out=\d+/);
  const u = store.getStore();
  if (m && u) {
    u.calls++;
    u.cost += Number(m[1]);
    u.fresh += Number(m[2] || 0);
    u.write += Number(m[3] || 0);
    u.read += Number(m[4] || 0);
    return;
  }
  realError(...parts);
};

const sameSet = (a: string[], b: string[]) => a.length === b.length && [...a].sort().join() === [...b].sort().join();

const judge = (c: Case, actions: Action[]): string => {
  const tools = actions.map((a) => a.tool).filter((t) => t !== "answer");
  const real = actions.filter((a) => a.tool !== "answer");
  if (c.expect.tools && !sameSet(tools, c.expect.tools)) return `expected [${c.expect.tools.join(", ")}]`;
  if (c.expect.anyOf && !c.expect.anyOf.some((set) => sameSet(tools, set)))
    return `expected one of ${c.expect.anyOf.map((s) => `[${s.join(", ")}]`).join(" / ")}`;
  return (c.expect.check && c.expect.check(real)) || "";
};

const runCase = async (c: Case): Promise<Result> => {
  const usage: Usage = { calls: 0, cost: 0, fresh: 0, write: 0, read: 0 };
  let actions: Action[] = [],
    reply = "",
    why = "";
  try {
    const plan = await store.run(usage, () => planActions({ ...BASE, ...(c.ctx || {}), message: c.say } as any));
    actions = (plan.actions || []) as Action[];
    reply = String(plan.reply || "");
    why = judge(c, actions);
  } catch (e) {
    why = "threw: " + String((e as Error)?.message || e);
  }
  return {
    id: c.id,
    pass: !why,
    why,
    tools: actions.map((a) => a.tool).filter((t) => t !== "answer"),
    reply: reply.replace(/\s+/g, " ").slice(0, 90),
    ...usage,
  };
};

const cases = CASES.filter((c) => !only || c.id.includes(only));
const queue = [...cases];
const results: Result[] = [];
const worker = async () => {
  for (let c = queue.shift(); c; c = queue.shift()) {
    const r = await runCase(c);
    results.push(r);
    realError(`${r.pass ? "ok  " : "FAIL"}  ${r.id}`);
  }
};
const t0 = Date.now();
await Promise.all(Array.from({ length: CONCURRENCY }, worker));
results.sort((a, b) => cases.findIndex((c) => c.id === a.id) - cases.findIndex((c) => c.id === b.id));

const baseline: Record<string, boolean> = existsSync(BASELINE) ? JSON.parse(readFileSync(BASELINE, "utf8")).cases : {};
console.log("");
for (const r of results) {
  const was = baseline[r.id];
  const mark = was === undefined ? "" : was && !r.pass ? "  ← REGRESSION" : !was && r.pass ? "  ← fixed" : "";
  console.log(
    `${r.pass ? "ok  " : "FAIL"}  ${r.id.padEnd(30)} calls=${r.calls} $${r.cost.toFixed(3)}  [${r.tools.join(", ")}]${r.pass ? "" : "  — " + r.why}${mark}`,
  );
  if (!r.pass) console.log(`        said: ${r.reply}`);
}
const sum = (f: (r: Result) => number) => results.reduce((n, r) => n + f(r), 0);
const totalIn = sum((r) => r.fresh + r.write + r.read);
const totals = {
  cases: results.length,
  passed: results.filter((r) => r.pass).length,
  calls: sum((r) => r.calls),
  callsPerTurn: Number((sum((r) => r.calls) / Math.max(1, results.length)).toFixed(2)),
  cost: Number(sum((r) => r.cost).toFixed(3)),
  costPerTurn: Number((sum((r) => r.cost) / Math.max(1, results.length)).toFixed(4)),
  cacheReadShare: totalIn ? Number((sum((r) => r.read) / totalIn).toFixed(3)) : 0,
};
console.log(
  `\n${totals.passed}/${totals.cases} passed · ${totals.calls} model calls (${totals.callsPerTurn} per turn) · $${totals.cost} ($${totals.costPerTurn} per turn) · cache-read ${(totals.cacheReadShare * 100).toFixed(1)}% of input · ${Math.round((Date.now() - t0) / 1000)} s`,
);
if (SAVE) {
  writeFileSync(
    BASELINE,
    JSON.stringify(
      { at: new Date().toISOString().slice(0, 10), totals, cases: Object.fromEntries(results.map((r) => [r.id, r.pass])) },
      null,
      1,
    ) + "\n",
  );
  console.log(`baseline saved to ${BASELINE}`);
}
process.exit(0);
