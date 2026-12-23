// The per-source notification switch (Settings → Notifications, and the master's set_notifications): a throwaway
// orchestrator in-process, a scheduled app that notifies, a fake device. Run: node orchestrator/tests/push-source-test.mjs
import "./test-env.mjs"; // FIRST: throwaway folders + the write guard
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createECDH } from "node:crypto";
const DIR = mkdtempSync(join(tmpdir(), "pai-mute-"));
Object.assign(process.env, {
  PORT: "8871",
  HOST: "127.0.0.1",
  PAI_DB: join(DIR, "t.db"),
  PAI_SKIN_STATE: DIR,
  PAI_DESIGNS_DIR: join(DIR, "designs"),
  PAI_ACTIVITY_LOG: join(DIR, "activity.log"),
  PAI_NO_SERVICES: "1",
  PAI_DEVICE_PUB: join(DIR, "device.pub"),
  PAI_KEY_DIR: join(DIR, "keys"),
  PAI_NOTIFY_PREFS: join(DIR, "notify-prefs.json"),
  PAI_NOTIF_FILE: join(DIR, "notifications.json"),
  PAI_TASKS_FILE: join(DIR, "tasks.json"),
  PAI_PENDING_FILE: join(DIR, "pending.json"),
});
const realFetch = globalThis.fetch;
const pushes = [];
globalThis.fetch = async (url, init) => {
  if (String(url).includes("fcm.googleapis.com")) {
    pushes.push(String(url));
    return { status: 201 };
  }
  return realFetch(url, init);
};
const { createOrchestrator } = await import("../server.mjs");
const o = createOrchestrator({ useAgent: false });
await new Promise((r) => o.server.listen(8871, "127.0.0.1", r));
let pass = 0,
  fail = 0;
const ok = (c, m) => {
  console.log((c ? "ok    " : "FAIL  ") + m);
  c ? pass++ : fail++;
};
const O = "http://127.0.0.1:8871";
const post = async (p, b) =>
  (await realFetch(O + p, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(b) })).json();
try {
  const web = join(DIR, "bundles", "nhac-viec", "web");
  mkdirSync(web, { recursive: true });
  writeFileSync(
    join(web, "app.js"),
    `export function instantiate(g, imports) { return { init() {}, onEvent(j) { if (JSON.parse(j).source === "schedule") imports["pai:os/notify"].post("Uống nước", "Đã 2 tiếng", undefined); } }; }`,
  );
  o.db.addVersion({
    appId: "nhac-viec",
    version: "0.1.0",
    caps: { schedule: { every: "1m" }, notify: true },
    signedBy: "agent",
    bundleDir: join(DIR, "bundles", "nhac-viec"),
    name: "Nhắc việc",
  });
  o.db.addVersion({
    appId: "chi-toast",
    version: "0.1.0",
    caps: { notify: true },
    signedBy: "agent",
    bundleDir: join(DIR, "bundles", "nhac-viec"),
    name: "Chỉ toast",
  });
  const dev = createECDH("prime256v1");
  dev.generateKeys();
  await post("/push/subscribe", {
    subscription: {
      endpoint: "https://fcm.googleapis.com/fcm/send/fake",
      keys: { p256dh: dev.getPublicKey().toString("base64url"), auth: Buffer.alloc(16, 3).toString("base64url") },
    },
    label: "test",
  });
  let st = await (await realFetch(O + "/push/state")).json();
  ok(
    JSON.stringify(st.sources.map((s) => s.id)) === '["os:chat","os:tasks","os:reminders","os:approval","os:failed","app:nhac-viec"]' &&
      st.sources.every((s) => s.on),
    "sources: the OS's own notices + only the app that can notify while closed: " + st.sources.map((s) => `${s.id}=${s.name}`).join(", "),
  );
  await o.runner.runScheduled("nhac-viec");
  await new Promise((r) => setTimeout(r, 300));
  ok(pushes.length === 1, "ON: the scheduled app's notification is sent to the device");
  let r = await post("/push/source", { source: "app:nhac-viec", on: false });
  ok(r.ok && r.on === false, "the switch turns the app off");
  await o.runner.runScheduled("nhac-viec");
  await new Promise((r2) => setTimeout(r2, 300));
  ok(pushes.length === 1, "OFF: the app still runs, nothing is sent");
  st = await (await realFetch(O + "/push/state")).json();
  ok(
    st.sources.find((s) => s.id === "app:nhac-viec").on === false && st.sources.find((s) => s.id === "os:failed").on === true,
    "the state shows it off, the others untouched",
  );
  r = await post("/push/source", { source: "app:nhac-viec", on: true });
  await o.runner.runScheduled("nhac-viec");
  await new Promise((r2) => setTimeout(r2, 300));
  ok(pushes.length === 2, "back ON: sent again");
  r = await post("/push/source", { source: "app:khong-co", on: false });
  ok(r.ok === false, "an unknown source cannot be switched: " + r.error);

  // ── the background run shares the app's storage with the screen ──
  const web2 = join(DIR, "bundles", "nhac-hen", "web");
  mkdirSync(web2, { recursive: true });
  writeFileSync(
    join(web2, "app.js"),
    `export function instantiate(g, imports) { const S = imports["pai:os/storage"], dec = (b) => b ? new TextDecoder().decode(b) : ""; return { init() {}, onEvent(j) { if (JSON.parse(j).source !== "schedule") return; const due = dec(S.get("due")); if (due && dec(S.get("notified")) !== due) { imports["pai:os/notify"].post(due, "", undefined); S.put("notified", new TextEncoder().encode(due)); } } }; }`,
  );
  o.db.addVersion({
    appId: "nhac-hen",
    version: "0.1.0",
    caps: { schedule: { every: "1m" }, notify: true, storage: "own" },
    signedBy: "agent",
    bundleDir: join(DIR, "bundles", "nhac-hen"),
    name: "Nhắc hẹn",
  });
  await post("/app/kv/set", { app_id: "nhac-hen", key: "due", value: Buffer.from("Họp 3 giờ").toString("base64") }); // what the on-screen app saved
  const before = pushes.length;
  await o.runner.runScheduled("nhac-hen");
  await new Promise((r2) => setTimeout(r2, 300));
  ok(pushes.length === before + 1, "the background run sees what the owner entered on screen, and notifies");
  const kv = (await post("/app/kv/get", { app_id: "nhac-hen" })).kv;
  ok(kv.notified && Buffer.from(kv.notified, "base64").toString() === "Họp 3 giờ", "what the run records is visible to the on-screen app");
  await o.runner.runScheduled("nhac-hen");
  await new Promise((r2) => setTimeout(r2, 300));
  ok(pushes.length === before + 1, "the next wake does not repeat it");

  // ── the inbox: what got through is kept, unread until read ──
  const get = async (p) => (await realFetch(O + p)).json();
  let box = await get("/notifications");
  ok(
    box.items.length === 3 && box.unread === 3 && box.items[0].title === "Nhắc hẹn: Họp 3 giờ" && box.items[0].app === "nhac-hen",
    "every notification that was sent is in the inbox, newest first, unread: " + box.items.map((n) => n.title).join(" | "),
  );
  const p0 = pushes.length;
  r = await post("/notify/app", { app_id: "chi-toast", title: "Đã lưu", body: "3 mục" }); // an app ON SCREEN
  box = await get("/notifications");
  ok(
    r.ok && box.items[0].title === "Chỉ toast: Đã lưu" && pushes.length === p0,
    "an on-screen app's notification is kept too, and is NOT pushed to devices",
  );
  r = await post("/notify/app", { app_id: "khong-co", title: "x" });
  ok(r.ok === false, "an app without the notify grant cannot add to the inbox");
  await post("/push/source", { source: "app:nhac-viec", on: false });
  await o.runner.runScheduled("nhac-viec");
  await new Promise((r2) => setTimeout(r2, 300));
  ok((await get("/notifications")).items.length === 4, "a switched-off source adds nothing to the inbox either");
  r = await post("/notifications/read", { ids: [box.items[0].id] });
  ok(r.unread === 3, "one item can be marked read");
  r = await post("/notifications/read", {});
  ok(r.unread === 0 && (await get("/notifications")).unread === 0, "and all of them at once");

  r = await post("/push/test", {});
  box = await get("/notifications");
  ok(
    r.sent === 1 && box.items[0].source === "os:test" && box.unread === 1,
    "the test button's notification goes the same way: sent and in the inbox",
  );

  // ── a chat message becomes a notification only when nobody is looking at an OS page ──
  await post("/notifications/read", {});
  let pc = pushes.length;
  o.broadcast({ type: "reply", text: "**Thời tiết** đã dựng xong.\n\n- mở thử nhé" });
  await new Promise((r2) => setTimeout(r2, 200));
  box = await get("/notifications");
  ok(
    pushes.length === pc + 1 && box.items[0].source === "os:chat" && box.items[0].body === "Thời tiết đã dựng xong. - mở thử nhé",
    "nobody watching: the chat message is sent and kept, as plain text: " + box.items[0].body,
  );
  await post("/presence", { id: "page-1", visible: true });
  pc = pushes.length;
  o.broadcast({ type: "reply", text: "Đang sửa vòng 2" });
  await new Promise((r2) => setTimeout(r2, 200));
  ok(
    pushes.length === pc && (await get("/notifications")).items.length === box.items.length,
    "a page on screen: nothing is sent, nothing added",
  );
  await post("/presence", { id: "page-1", visible: false });
  o.broadcast({ type: "reply", text: "Xong rồi" });
  await new Promise((r2) => setTimeout(r2, 200));
  ok(pushes.length === pc + 1, "the page was hidden again: sent again");
  await post("/push/source", { source: "os:chat", on: false });
  o.broadcast({ type: "reply", text: "Thêm một tin" });
  await new Promise((r2) => setTimeout(r2, 200));
  ok(pushes.length === pc + 1, "and it has its own switch");

  // ── when devices may be reached: quiet hours and the gap (the inbox keeps everything either way) ──
  await post("/push/source", { source: "os:chat", on: true });
  await post("/notifications/read", {});
  const hm = (d) => String(d.getHours()).padStart(2, "0") + ":" + String(d.getMinutes()).padStart(2, "0");
  const nowD = new Date();
  r = await post("/push/timing", { quiet: { from: hm(new Date(nowD - 3600e3)), to: hm(new Date(+nowD + 3600e3)) } });
  ok(r.ok && r.quiet, "quiet hours can be set");
  pc = pushes.length;
  o.broadcast({ type: "reply", text: "Tin trong giờ yên lặng 1" });
  o.broadcast({ type: "reply", text: "Tin trong giờ yên lặng 2" });
  await new Promise((r2) => setTimeout(r2, 200));
  ok(pushes.length === pc && (await get("/notifications")).unread === 2, "in quiet hours nothing is sent, and both are in the inbox");
  ok((await o.flushHeld()) === 0 && pushes.length === pc, "still quiet: still held");
  // A reminder is for a time the owner chose: it goes out on time, quiet hours or not, and it has its own switch.
  const { localStamp } = await import("../master/tasks.mjs");
  const remindNow = async (text) => {
    const set = o.tasks.remind({ text, at: localStamp(Date.now()) });
    const told = o.tasks.remindDue();
    await new Promise((r2) => setTimeout(r2, 200));
    return set.ok && told === 1;
  };
  ok((await remindNow("Gọi cho An")) && pushes.length === pc + 1, "a reminder is sent at its time, in quiet hours too");
  let box2 = await get("/notifications");
  ok(
    box2.items[0].source === "os:reminders" && box2.items[0].body === "Gọi cho An" && box2.unread === 3,
    "it is in the inbox as a reminder, with the owner's words",
  );
  ok(
    o.entities
      .query({ filter: { type: "utterance", limit: 200 }, grants: { all: true } })
      .items.some((u) => /Gọi cho An/.test(u.data.text)),
    "and it is kept in the chat",
  );
  await post("/push/source", { source: "os:reminders", on: false });
  ok((await remindNow("Đã tắt")) && pushes.length === pc + 1, "with its switch off a reminder reaches no device");
  await post("/push/source", { source: "os:reminders", on: true });
  ok((await o.flushHeld()) === 0, "a reminder does not let out what quiet hours hold");
  pc = pushes.length;
  await post("/push/timing", { quiet: "off" });
  ok((await o.flushHeld()) === 2 && pushes.length === pc + 1, "quiet hours over: the two held go out as ONE notification");
  await post("/push/timing", { gap: 60 });
  o.broadcast({ type: "reply", text: "Ngay sau đó" });
  await new Promise((r2) => setTimeout(r2, 200));
  ok(pushes.length === pc + 1, "with a 60-minute gap, a send right after another is held");
  ok((await o.flushHeld(Date.now() + 61 * 60000)) === 1 && pushes.length === pc + 2, "…and goes out once the gap has passed");
  r = await post("/push/test", {});
  ok(r.sent === 1, "the owner's own test button is never held");
  ok(
    (await post("/push/timing", { quiet: "25:00-07:00" })).ok === false && (await post("/push/timing", { gap: 999 })).ok === false,
    "nonsense timing is refused",
  );
  await post("/push/timing", { gap: 0 });
} finally {
  o.server.close();
  rmSync(DIR, { recursive: true, force: true });
}
console.log(`${pass}/${pass + fail}`);
process.exit(fail ? 1 : 0);
