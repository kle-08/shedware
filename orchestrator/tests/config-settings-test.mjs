// config/settings.ts: defaults, fallbacks, and that no module reads PAI_* from the environment on its own.
import "./test-env.mjs"; // FIRST: throwaway folders + the write guard
import { readFileSync, readdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { sourceFiles } from "../lib/source-files.mjs";
import { settings, SETTINGS } from "../config/settings.ts";
import { STATE_OVERRIDES } from "../config/paths.ts";

const HERE = join(dirname(fileURLToPath(import.meta.url)), ".."); // the orchestrator folder
let pass = 0,
  total = 0;
const ok = (cond, name) => {
  total++;
  if (cond) pass++;
  console.log(`${cond ? "ok  " : "FAIL"}  ${name}`);
};
const withEnv = (vars, fn) => {
  const saved = {};
  for (const k of Object.keys(process.env))
    if (k.startsWith("PAI_")) {
      saved[k] = process.env[k];
      delete process.env[k];
    }
  Object.assign(process.env, vars);
  try {
    return fn();
  } finally {
    for (const k of Object.keys(process.env)) if (k.startsWith("PAI_")) delete process.env[k];
    Object.assign(process.env, saved);
  }
};

withEnv({}, () => {
  ok(
    settings.str("PAI_MASTER_MODEL") === "sonnet" &&
      settings.str("PAI_LIGHT_MODEL") === "haiku" &&
      settings.str("PAI_AGENT_MODEL_HARD") === "opus",
    "default models",
  );
  ok(
    settings.num("PAI_AGENT_IDLE_MS") === 300000 && settings.num("PAI_BUILD_SLOTS") === 3 && settings.num("PAI_TASK_RUN_USD") === 0.05,
    "default numbers",
  );
  ok(
    settings.raw("PAI_API_DOCS") === undefined && settings.num("PAI_SCHED_TIMEOUT_MS") === 0,
    "an unset switch is undefined; a setting with a computed default reads 0",
  );
});
withEnv({ PAI_AGENT_MODEL: "opus" }, () => ok(settings.str("PAI_RESEARCH_MODEL") === "opus", "research falls back to the build model"));
withEnv({ PAI_AGENT_MODEL: "opus", PAI_RESEARCH_MODEL: "haiku" }, () =>
  ok(settings.str("PAI_RESEARCH_MODEL") === "haiku", "…unless it has its own"),
);
withEnv({ PAI_BUILD_SLOTS: "7", PAI_NIGHTLY_HOUR: "abc", PAI_AGENT_IDLE_MS: "0", PAI_DISTILL_HOUR: "-2", PAI_NIGHTLY_MAX: " " }, () =>
  ok(
    settings.num("PAI_BUILD_SLOTS") === 7 &&
      settings.num("PAI_NIGHTLY_HOUR") === 3 &&
      settings.num("PAI_AGENT_IDLE_MS") === 300000 &&
      settings.num("PAI_DISTILL_HOUR") === 4 &&
      settings.num("PAI_NIGHTLY_MAX") === 2,
    "a number is honoured; garbage, a negative, blank — or 0 for a time limit — means the default",
  ),
);
withEnv({ PAI_NIGHTLY_HOUR: "0", PAI_PUSH_PER_DAY: "0", PAI_NIGHTLY_MAX: "0", PAI_RESEARCH_DAILY: "0" }, () =>
  ok(
    settings.num("PAI_NIGHTLY_HOUR") === 0 &&
      settings.num("PAI_PUSH_PER_DAY") === 0 &&
      settings.num("PAI_NIGHTLY_MAX") === 0 &&
      settings.num("PAI_RESEARCH_DAILY") === 0,
    "an explicit 0 is honoured where 0 is a real value: midnight, or off (B30)",
  ),
);
withEnv({}, () => {
  settings.set("PAI_MASTER_MODEL", "opus");
  ok(settings.str("PAI_MASTER_MODEL") === "opus", "a setting can be changed while running");
});
{
  let threw = 0;
  for (const f of [
    () => settings.str("PAI_NOPE"),
    () => settings.num("PAI_NOPE"),
    () => settings.raw("PAI_NOPE"),
    () => settings.set("PAI_NOPE", "x"),
  ])
    try {
      f();
    } catch {
      threw++;
    }
  ok(threw === 4, "a setting that is not in the table is refused");
}
ok(
  Object.values(SETTINGS).every((s) => typeof s.doc === "string" && s.doc.length > 15),
  "every setting has a description",
);

// nothing reads PAI_* by itself any more (the one exception: text inside the service builder's prompt)
const sources = sourceFiles().filter((f) => !f.startsWith("config/"));
const strays = sources.flatMap((f) =>
  readFileSync(join(HERE, f), "latin1")
    .split("\n")
    .filter((l) => /process\.env\.PAI_/.test(l) && !/_SOCK/.test(l))
    .map(() => f),
);
ok(
  strays.length === 0,
  `no module reads PAI_* from the environment by itself${strays.length ? ": " + [...new Set(strays)].join(", ") : ""}`,
);
const used = new Set(
  sources.flatMap((f) =>
    [...readFileSync(join(HERE, f), "latin1").matchAll(/settings\.(?:raw|str|num|set)\("(PAI_[A-Z0-9_]+)"/g)].map((m) => m[1]),
  ),
);
// The models' settings are read by the kind of work they are for: the table in llm/models.ts names them.
const ELSEWHERE = new Set(
  [...readFileSync(join(HERE, "llm/models.ts"), "utf8").matchAll(/: "(PAI_[A-Z_]+_MODEL[A-Z_]*)"/g)].map((m) => m[1]),
);
const unused = Object.keys(SETTINGS).filter((k) => !used.has(k) && !ELSEWHERE.has(k));
ok(unused.length === 0, `every listed setting is used${unused.length ? " — unused: " + unused.join(", ") : ""}`);
ok(
  Object.keys(SETTINGS).every((k) => !(k in STATE_OVERRIDES)),
  "no variable is both a setting and a location",
);

// the generated reference is up to date
const { renderConfigDoc } = await import("../../tools/config-doc.mjs");
ok(
  readFileSync(join(HERE, "..", "docs", "configuration.md"), "utf8") === renderConfigDoc(),
  "docs/configuration.md matches the tables (run: node tools/config-doc.mjs)",
);

console.log(`\n${pass}/${total} checks passed`);
process.exit(pass === total ? 0 : 1);
