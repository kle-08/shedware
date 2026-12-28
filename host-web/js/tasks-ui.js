// Recurring tasks (docs/tasks.md): the approval card and the list in Settings.
// Part of the shell presentation; split out of app.js verbatim (AUDIT.md Phase 6).
import { t } from "./i18n.js";
import { api } from "./api.js";
import { doDelete, doRestore, findInstalled } from "./app-sheet.js";
import { actionCard, approve } from "./cards.js";
import { sysLine } from "./chat.js";
import { $, el, toast } from "./dom.js";
import { IC, iconBtn, pill, setGroup, setHead, setRow, smallBtn } from "./settings.js";
import { openApp } from "./share-dnd.js";

// Context-pack proposal: the master DRAFTED a pack for an app; the owner reviews/edits/approves it here.
// The draft is NOT stored until approval — the owner can trim/rewrite it in the textarea first, or clear it
// to approve nothing. On approve, the EDITED text (what's in the box) is what gets stored and served to the app.
// ── Recurring tasks (docs/tasks.md): an instruction the master runs on a schedule. It only PROPOSES; this
// card is where the owner decides, seeing what it will do, how often, for how long, and roughly what it costs.
const taskEveryMs = (s) => {
  const m = String(s || "").match(/^(\d+)(m|h|d)$/);
  return m ? Number(m[1]) * { m: 60000, h: 3600000, d: 86400000 }[m[2]] : 0;
};

const taskEveryText = (s) => {
  const m = String(s || "").match(/^(\d+)(m|h|d|w)$/);
  return m ? t("task.every." + m[2], { n: m[1] }) : String(s || "");
};

const taskCostText = (k, runCost) => {
  const perDay = 86400000 / (taskEveryMs(k.every) || 86400000),
    c = Number(runCost) || 0;
  const usd = (n) => "$" + (n < 10 ? n.toFixed(2) : Math.round(n));
  return t("task.cost", {
    perDay: perDay >= 1 ? Math.round(perDay) : "<1",
    day: usd(perDay * c),
    days: k.days,
    total: usd(perDay * c * k.days),
  });
};

export const taskCard = (k, runCost) => {
  if (document.querySelector(`[data-task="${k.id}"]`)) return;
  const card = actionCard(t("task.card.title"), k.title);
  card.dataset.task = k.id;
  card.append(el("div", "a-body muted", k.prompt));
  const ul = el("ul", "a-grants");
  ul.append(
    el("li", null, t("task.card.every", { every: taskEveryText(k.every), days: k.days })),
    el("li", null, taskCostText(k, runCost)),
    el("li", null, t("task.card.tell")),
  );
  card.append(ul);
  const row = el("div", "a-btns");
  const ok = el("button", "btn primary", t("common.approve")),
    no = el("button", "btn destructive", t("common.reject"));
  const decide = async (approve) => {
    card.remove();
    try {
      const r = await api("/tasks/decide", { id: k.id, approve });
      sysLine(
        r && r.ok ? t(approve ? "task.approved" : "task.refused", { name: k.title }) : t("appr.fail", { err: (r && r.error) || "" }),
        r && r.ok ? "good" : "error",
      );
    } catch (e) {
      sysLine(t("appr.fail", { err: String((e && e.message) || e) }), "error");
    }
  };
  ok.onclick = () => decide(true);
  no.onclick = () => decide(false);
  row.append(ok, no);
  card.append(row);
};

export const renderTasks = async (container) => {
  const body = el("div", "set-body");
  container.replaceChildren(setHead(t("set.tab.tasks"), t("task.sub")), body);
  let r = { tasks: [], runCost: 0 };
  try {
    r = await api("/tasks");
  } catch {
    /* the orchestrator is unreachable or refused: what is on screen stays as it is */
  }
  const list = r.tasks || [];
  if (!list.length) {
    body.append(el("div", "set-empty", t("task.empty")));
    return;
  }
  const act = async (id, action) => {
    let res = null;
    try {
      res = await api("/tasks/set", { id, action });
    } catch {
      /* the orchestrator is unreachable or refused: what is on screen stays as it is */
    }
    if (!res || !res.ok) toast(t("common.error"), (res && res.error) || "");
    renderTasks(container);
  };
  const order = { proposed: 0, active: 1, paused: 2, done: 3 };
  const byStatus = (a, b) => (order[a.status] ?? 9) - (order[b.status] ?? 9);
  const stamp = (iso) =>
    new Date(iso).toLocaleString(t("locale"), { hour: "2-digit", minute: "2-digit", day: "2-digit", month: "2-digit" });
  // Reminders (a text told at its time, no model): when, how often, and the same pause / resume / delete.
  const reminders = list.filter((k) => k.kind === "reminder").sort(byStatus);
  if (reminders.length) {
    const rg = setGroup(t("task.remind.title"));
    body.append(rg.wrap);
    for (const k of reminders) {
      const when = k.nextRun
        ? t("task.remind.at", { when: stamp(k.nextRun) })
        : k.lastRun
          ? t("task.remind.said", { when: stamp(k.lastRun) })
          : "";
      const row = setRow(k.prompt || k.title, `${when}${when ? " · " : ""}${k.every ? taskEveryText(k.every) : t("task.remind.once")}`);
      row.row.dataset.task = k.id;
      row.row.dataset.kind = "reminder";
      row.side.append(
        pill(
          t(k.status === "done" ? "task.status.said" : "task.status." + k.status),
          k.status === "active" ? "ok" : k.status === "paused" ? "warn" : "idle",
        ),
      );
      if (k.status === "active") {
        const b = smallBtn(t("task.pause"));
        b.onclick = () => act(k.id, "pause");
        row.side.append(b);
      }
      if (k.status === "paused") {
        const b = smallBtn(t("task.resume"), "primary");
        b.onclick = () => act(k.id, "resume");
        row.side.append(b);
      }
      const d = iconBtn(IC.trash, t("common.delete"), "danger");
      d.onclick = () => act(k.id, "delete");
      row.side.append(d);
      rg.card.append(row.row);
    }
    body.append(el("p", "set-sub", t("task.remind.note")));
  }
  const watches = list.filter((k) => k.kind !== "reminder");
  if (!watches.length) return;
  const g = setGroup(reminders.length ? t("set.tab.tasks") : null);
  body.append(g.wrap);
  for (const k of watches.sort(byStatus)) {
    const last = k.last
      ? k.last.ok
        ? k.last.title
          ? `${k.last.title}${k.last.told ? "" : t("task.last.quiet")}`
          : t("task.last.nothing")
        : t("task.last.failed", { error: k.last.error || "" })
      : t("task.last.never");
    const when =
      k.status === "active" && k.nextRun
        ? t("task.next", {
            when: new Date(k.nextRun).toLocaleString(t("locale"), {
              hour: "2-digit",
              minute: "2-digit",
              day: "2-digit",
              month: "2-digit",
            }),
          })
        : "";
    const row = setRow(k.title, `${taskEveryText(k.every)} · ${last}${when ? " · " + when : ""}`);
    row.row.dataset.task = k.id;
    row.main.append(el("div", "set-row-desc", k.prompt));
    row.side.append(
      pill(t("task.status." + k.status), k.status === "active" ? "ok" : k.status === "proposed" || k.status === "paused" ? "warn" : "idle"),
    );
    if (k.status === "proposed") {
      const a = smallBtn(t("common.approve"), "primary");
      a.onclick = async () => {
        await api("/tasks/decide", { id: k.id, approve: true }).catch(() => {});
        document.querySelector(`.card-action[data-task="${k.id}"]`)?.closest(".turn")?.remove();
        renderTasks(container);
      };
      row.side.append(a);
    }
    if (k.status === "active") {
      const b = smallBtn(t("task.pause"));
      b.onclick = () => act(k.id, "pause");
      row.side.append(b);
    }
    if (k.status === "paused") {
      const b = smallBtn(t("task.resume"), "primary");
      b.onclick = () => act(k.id, "resume");
      row.side.append(b);
    }
    const d = iconBtn(IC.trash, t("common.delete"), "danger");
    d.onclick = () =>
      k.status === "proposed"
        ? api("/tasks/decide", { id: k.id, approve: false })
            .catch(() => {})
            .then(() => {
              document.querySelector(`.card-action[data-task="${k.id}"]`)?.closest(".turn")?.remove();
              renderTasks(container);
            })
        : act(k.id, "delete");
    row.side.append(d);
    g.card.append(row.row);
  }
  body.append(el("p", "set-sub", t("task.note", { cost: "$" + (Number(r.runCost) || 0).toFixed(2) })));
};

export const contextCard = (r) => {
  const card = actionCard(t("cx.title"), t("cx.body", { name: r.name || r.app_id }));
  if (r.current) card.append(el("div", "a-body muted", t("cx.replace")));
  const ta = el("textarea", "ctx-pack");
  ta.value = String(r.pack || "");
  ta.rows = 8;
  ta.spellcheck = false;
  ta.placeholder = t("cx.ph");
  card.append(ta);
  const row = el("div", "a-btns");
  const ok = el("button", "btn primary", t("common.approve"));
  const no = el("button", "btn secondary", t("common.cancel"));
  ok.onclick = async () => {
    const pack = ta.value;
    card.remove();
    try {
      const res = await api("/context/approve", { app_id: r.app_id, install: r.install, pack });
      if (res && res.ok) sysLine(t(pack.trim() ? "cx.done" : "cx.cleared", { name: r.name || r.app_id }), "good");
      else sysLine(t("cx.fail", { err: (res && res.error) || "" }), "error");
    } catch (e) {
      sysLine(t("cx.fail", { err: String((e && e.message) || e) }), "error");
    }
  };
  no.onclick = () => card.remove();
  row.append(ok, no);
  card.append(row);
};

export const deleteCard = (r) => {
  const card = actionCard(t("del.title"), t("del.app.body", { name: r.name || r.app_id }));
  const row = el("div", "a-btns");
  const del = el("button", "btn destructive", t("common.delete"));
  const cancel = el("button", "btn secondary", t("common.cancel"));
  del.onclick = () => {
    card.remove();
    doDelete(r.app_id);
  };
  cancel.onclick = () => card.remove();
  row.append(del, cancel);
  card.append(row);
};

// The assistant offers to bring a deleted app back (restore_app): it comes back with its files, its storage and its
// permissions, so nothing happens until the owner presses Restore, and the device signs (issue #160).
export const restoreCard = (r) => {
  const card = actionCard(t("trash.card.title"), t("trash.card.body", { name: r.name || r.app_id }));
  const row = el("div", "a-btns");
  const back = el("button", "btn primary", t("trash.restore"));
  const cancel = el("button", "btn secondary", t("common.cancel"));
  back.onclick = () => {
    card.remove();
    doRestore(r.entry, r.name || r.app_id);
  };
  cancel.onclick = () => card.remove();
  row.append(back, cancel);
  card.append(row);
};

export const openAppById = async (id, bust) => {
  const m = await findInstalled(id);
  if (m) openApp(m, bust);
};
