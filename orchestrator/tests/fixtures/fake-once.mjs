// A stand-in for the model CLI in a one-shot call (tests/claude-once-test.mjs): prints what the CLI prints,
// at the pace the test asks for, and only when it was asked the way the real CLI needs. Never talks to a model.
//   node fake-once.mjs <mode> <the arguments the CLI would get>
const [mode, ...args] = process.argv.slice(2);
const line = (o) => process.stdout.write(JSON.stringify(o) + "\n");
const wait = (ms) => new Promise((res) => setTimeout(res, ms));
const RESULT = { type: "result", is_error: false, result: "done", total_cost_usd: 0, usage: {} };
const after = (flag) => args[args.indexOf(flag) + 1];
// The real CLI prints a line for every chunk it writes only when asked for all three of these. Asked for less,
// it prints nothing while it writes one long answer: this stand-in then stays quiet for as long as it "writes".
const chunked = after("--output-format") === "stream-json" && args.includes("--verbose") && args.includes("--include-partial-messages");
if (mode === "works") {
  // Writing one answer for longer than the silence allowed.
  for (let i = 0; i < 6; i++) {
    if (chunked) line({ type: "stream_event", chunk: i });
    await wait(150);
  }
  if (after("--output-format") === "stream-json") line(RESULT);
  else process.stdout.write(JSON.stringify(RESULT));
} else if (mode === "hangs") {
  line({ type: "system", subtype: "init" });
  await wait(20000);
  line(RESULT);
} else if (mode === "mute") {
  await wait(20000); // never prints a line
} else if (mode === "once") {
  process.stdout.write(JSON.stringify(RESULT)); // the one object "json" prints at the end
}
