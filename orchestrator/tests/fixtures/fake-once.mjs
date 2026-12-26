// A stand-in for the model CLI in a one-shot call (tests/claude-once-test.mjs): prints what the CLI prints,
// at the pace the test asks for. Never talks to a model.   node fake-once.mjs <mode>
const mode = process.argv[2];
const line = (o) => process.stdout.write(JSON.stringify(o) + "\n");
const wait = (ms) => new Promise((res) => setTimeout(res, ms));
const RESULT = { type: "result", is_error: false, result: "done", total_cost_usd: 0, usage: {} };
if (mode === "works") {
  // At work for longer than the silence allowed, but never silent that long.
  for (let i = 0; i < 6; i++) {
    line({ type: "assistant", step: i });
    await wait(150);
  }
  line(RESULT);
} else if (mode === "hangs") {
  line({ type: "system", subtype: "init" });
  await wait(20000);
  line(RESULT);
} else if (mode === "once") {
  process.stdout.write(JSON.stringify(RESULT)); // the one object "json" prints at the end
}
