// Pure tests for host-web/js/data-refresh.js (no browser):  node host-web/e2e/data-refresh-test.mjs
// A home tile that runs an app is told about a change to the data its app reads (AUDIT.md B67).
import { readFileSync } from "node:fs";
const { appsForChange } = await import("../js/data-refresh.js");
let pass = 0,
  fail = 0;
const ok = (c, m) => {
  console.log(`${c ? "ok  " : "FAIL"}  ${m}`);
  c ? pass++ : fail++;
};
const player = { id: "player", dataTypes: ["music_track"] };
const tasks = { id: "tasks", dataTypes: ["task", "project"] };
const clock = { id: "clock", dataTypes: [] };
const bare = { id: "bare" };
const ids = (list) => list.map((h) => h.id).join(",");
const all = [player, tasks, clock, bare];

ok(ids(appsForChange(all, [{ type: "music_track" }])) === "player", "a change of one type goes to the app that reads it");
ok(ids(appsForChange(all, [{ type: "note" }])) === "", "a change of a type nobody reads goes to nobody");
ok(ids(appsForChange(all, [{ type: "project" }, { type: "music_track" }])) === "player,tasks", "several types, several apps");
ok(ids(appsForChange(all, undefined)) === "player,tasks", "a change that names no type goes to every app that reads data");
ok(ids(appsForChange(all, [{}])) === "player,tasks", "…also when its operations carry no type");
ok(ids(appsForChange(new Map([[1, player]]).values(), [{ type: "music_track" }])) === "player", "takes the values of a map of handles");

// The shell uses it for the tiles, and a tile's handle carries what its app reads.
const app = readFileSync(new URL("../js/app.js", import.meta.url), "utf8");
const stage = readFileSync(new URL("../js/stage.js", import.meta.url), "utf8");
ok(/appsForChange\(widgetApps\.values\(\), d\.ops\)/.test(app), "on a data change the shell refreshes the tiles that read it");
ok(/handle\.dataTypes = /.test(stage), "a tile's handle is given the data types its app reads");

console.log(`\n${pass}/${pass + fail} checks passed`);
process.exit(fail ? 1 : 0);
