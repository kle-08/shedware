// A notice that announced an approval is settled when that approval is over: the bell used to keep saying
// "Approval needed" after the owner had approved.   Run: node orchestrator/tests/notif-settle-test.mjs
import "./test-env.mjs"; // FIRST: throwaway folders + the write guard
import { readFileSync } from "node:fs";
import { createNotifications } from "../notify/notifications.ts";

let pass = 0,
  fail = 0;
const ok = (c, m) => {
  console.log((c ? "ok    " : "FAIL  ") + m);
  c ? pass++ : fail++;
};

let n = 0;
const events = [];
const { notifyOwner, notifState, settleNotifs } = createNotifications({
  db: { allApps: () => [] },
  entities: { ulid: () => String(++n).padStart(26, "0") },
  broadcast: (e) => events.push(e),
  tx: (k) => k,
});

await notifyOwner({ source: "os:approval", os: true, tag: "approval-todo", title: "Approval needed", body: "To-Do", push: false });
await notifyOwner({ source: "os:approval", os: true, tag: "approval-notes", title: "Approval needed", body: "Notes", push: false });
await notifyOwner({ source: "os:failed", os: true, tag: "build-todo", title: "Build failed", body: "To-Do", push: false });
ok(notifState().unread === 3, "three notices, all unread");
ok(notifState().items.find((i) => i.body === "Notes").tag === "approval-notes", "a notice keeps what it is about");

events.length = 0;
const r = settleNotifs("approval-todo");
const after = notifState();
ok(r.changed === 1 && after.unread === 2, "settling one approval reads its notice and no other");
ok(
  after.items.find((i) => i.tag === "approval-todo").read === true &&
    after.items.find((i) => i.tag === "approval-notes").read === false &&
    after.items.find((i) => i.tag === "build-todo").read === false,
  "the other app's approval and this app's failed build stay unread",
);
ok(events.length === 1 && events[0].type === "notifications", "open pages are told once");

events.length = 0;
ok(settleNotifs("approval-todo").changed === 0 && events.length === 0, "settling again changes nothing and says nothing");
ok(settleNotifs("").changed === 0 && notifState().unread === 2, "an empty tag settles nothing (untagged notices are not swept)");

// The approval handler settles the notice once the request is over, by the tag the build flow raised it with.
const approvals = readFileSync(new URL("../approvals/approvals.ts", import.meta.url), "utf8");
const flow = readFileSync(new URL("../build/flow.ts", import.meta.url), "utf8");
ok(
  /tag: "approval-" \+ id/.test(flow) && /settleNotifs\("approval-" \+ pending\.spec\.id\)/.test(approvals),
  "the build flow tags the notice and the approval handler settles the same tag",
);

// An approval card drawn again (reload, reconnect) names what the build gains — not every key of its table.
{
  const { pendingList } = await import("../approvals/approvals.ts");
  const pending = new Map([
    [
      5,
      {
        spec: { id: "game", capabilities: { storage: "own", notify: false, quantity: false, canvas: true } },
        bundleHash: "h",
        prevCaps: null,
      },
    ],
    [
      6,
      {
        spec: { id: "notes", capabilities: { storage: "own", net: { hosts: ["a.example"] } } },
        bundleHash: "h",
        prevCaps: { storage: "own" },
      },
    ],
  ]);
  const [game, notes] = pendingList(pending);
  ok(
    game.capsAdded.join() === "canvas,storage" && !game.capsAdded.includes("notify"),
    "a waiting app's card does not list a capability it did not ask for (" + game.capsAdded.join() + ")",
  );
  ok(notes.capsAdded.join() === "net", "…nor one the installed version already holds (" + notes.capsAdded.join() + ")");
}

console.log(`\n${pass}/${pass + fail} checks passed`);
process.exit(fail ? 1 : 0);
