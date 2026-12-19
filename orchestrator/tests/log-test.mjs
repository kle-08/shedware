// lib/log.ts: by default a line looks exactly as the old console.log calls wrote it; the level and the JSON
// format are opt-in; warn / error / usage go to stderr.
import "./test-env.mjs"; // FIRST: throwaway folders + the write guard
import { log, errorText } from "../lib/log.ts";

let pass = 0,
  total = 0;
const ok = (cond, name) => {
  total++;
  if (cond) pass++;
  console.log(`${cond ? "ok  " : "FAIL"}  ${name}`);
};
const capture = (fn, env = {}) => {
  const out = [],
    err = [],
    L = console.log,
    E = console.error,
    saved = {};
  for (const k of ["PAI_LOG_LEVEL", "PAI_LOG_FORMAT"]) {
    saved[k] = process.env[k];
    delete process.env[k];
  }
  Object.assign(process.env, env);
  console.log = (...a) => out.push(a.join(" "));
  console.error = (...a) => err.push(a.join(" "));
  try {
    fn();
  } finally {
    console.log = L;
    console.error = E;
    for (const k of Object.keys(saved)) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  }
  return { out, err };
};

let r = capture(() => {
  log.info("say", "plan: []");
  log.warn("master", "provider failed");
  log.error("master", "call failed", new Error("boom"));
  log.debug("x", "hidden");
  log.info("usage", "cli:sonnet cost=$0.01");
});
ok(r.out.join("|") === "[say] plan: []", "info goes to stdout as `[tag] message`, debug is dropped by default");
ok(
  r.err.join("|") === "[master] provider failed|[master] call failed: boom|[usage] cli:sonnet cost=$0.01",
  "warn, error and usage lines go to stderr; an error's text is appended",
);
r = capture(
  () => {
    log.info("a", "1");
    log.warn("a", "2");
    log.debug("a", "0");
  },
  { PAI_LOG_LEVEL: "warn" },
);
ok(r.out.length === 0 && r.err.join("|") === "[a] 2", "PAI_LOG_LEVEL=warn drops info and debug");
r = capture(() => log.debug("a", "0"), { PAI_LOG_LEVEL: "debug" });
ok(r.out.join("") === "[a] 0", "PAI_LOG_LEVEL=debug shows debug lines");
r = capture(() => log.info("a", "0"), { PAI_LOG_LEVEL: "nonsense" });
ok(r.out.join("") === "[a] 0", "an unknown level means the default");
r = capture(() => log.warn("store", "write failed", "disk full"), { PAI_LOG_FORMAT: "json" });
const j = JSON.parse(r.err[0]);
ok(
  j.level === "warn" && j.tag === "store" && j.msg === "write failed: disk full" && !Number.isNaN(Date.parse(j.ts)),
  "PAI_LOG_FORMAT=json writes one object per line",
);
ok(errorText(new Error("x")) === "x" && errorText("y") === "y" && errorText(null) === "null", "errorText reads whatever was thrown");

console.log(`\n${pass}/${total} checks passed`);
process.exit(pass === total ? 0 : 1);
