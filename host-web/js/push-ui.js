// Notifications on this device (docs/push.md): turning them on, the per-source switches, quiet hours, the device list.
// Part of the shell presentation; split out of app.js verbatim (AUDIT.md Phase 6).
import { t } from "./i18n.js";
import { OS } from "./kernel.js";
import { S } from "./state.js";
import { api } from "./api.js";
import { boot, subscribe } from "./app.js";
import { $, el, toast } from "./dom.js";
import { pill, segmented, setGroup, setHead, setRow, smallBtn } from "./settings.js";

// ── Notifications on THIS device (docs/push.md). The orchestrator can reach a device with no page open only
// through the browser's push service, and only after the owner turns it on here: the browser asks them, the
// page subscribes with the OS's public key, and the subscription is handed to the orchestrator.
const pushKeyBytes = (b64u) => Uint8Array.from(atob(b64u.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));

const pushSupport = () =>
  !window.isSecureContext
    ? "insecure"
    : !("serviceWorker" in navigator) || !("PushManager" in window) || !("Notification" in window)
      ? "unsupported"
      : "ok";

const deviceLabel = () =>
  `${/** @type {any} */ (navigator).userAgentData?.platform || navigator.platform || "?"} · ${/Mobi|Android|iPhone|iPad/i.test(navigator.userAgent) ? t("push.dev.phone") : t("push.dev.computer")}`;

/** This device's subscription, if any, and whether it was made with the OS's current key. */
const pushCurrent = async (key) => {
  // `ready` never settles when the service worker failed to register — don't let the settings tab hang on it.
  const reg = await Promise.race([navigator.serviceWorker.ready, new Promise((res) => setTimeout(() => res(null), 3000))]);
  if (!reg) return { reg: null, sub: null };
  const sub = await reg.pushManager.getSubscription();
  if (!sub) return { reg, sub: null };
  const mine =
    sub.options && sub.options.applicationServerKey
      ? btoa(String.fromCharCode(...new Uint8Array(sub.options.applicationServerKey)))
          .replace(/\+/g, "-")
          .replace(/\//g, "_")
          .replace(/=+$/, "")
      : null;
  return { reg, sub, stale: !!(key && mine && mine !== key) };
};

/** Turn notifications on for this device. Must run inside the owner's tap (the browser asks them). */
const pushEnable = async () => {
  const perm = await Notification.requestPermission();
  if (perm !== "granted") return { ok: false, error: t("push.err.denied") };
  const st = await api("/push/state");
  let { reg, sub, stale } = await pushCurrent(st.key);
  if (sub && stale) {
    try {
      await sub.unsubscribe();
    } catch {
      /* best effort: the browser may refuse this, and nothing depends on it */
    }
    sub = null;
  }
  if (!reg) return { ok: false, error: t("push.err.nosw") };
  try {
    if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: pushKeyBytes(st.key) });
  } catch (e) {
    return {
      ok: false,
      error: t(/** @type {any} */ (navigator).brave ? "push.err.subscribe.brave" : "push.err.subscribe", {
        err: String((e && e.message) || e).slice(0, 140),
      }),
    };
  }
  const r = await api("/push/subscribe", { subscription: sub.toJSON(), label: deviceLabel() });
  return r && r.ok ? { ok: true } : { ok: false, error: (r && r.error) || "?" };
};

const pushDisable = async () => {
  const { sub } = await pushCurrent();
  if (!sub) return;
  try {
    await api("/push/unsubscribe", { endpoint: sub.endpoint });
  } catch {
    /* the orchestrator is unreachable or refused: what is on screen stays as it is */
  }
  try {
    await sub.unsubscribe();
  } catch {
    /* best effort: the browser may refuse this, and nothing depends on it */
  }
};

/** At boot: a device that is already on re-sends its subscription, so the orchestrator's list heals itself. */
export const pushRefresh = async () => {
  try {
    if (pushSupport() !== "ok" || Notification.permission !== "granted") return;
    const st = await api("/push/state");
    const { sub, stale } = await pushCurrent(st.key);
    if (sub && !stale) await api("/push/subscribe", { subscription: sub.toJSON(), label: deviceLabel() });
  } catch {
    /* the orchestrator is unreachable or refused: what is on screen stays as it is */
  }
};

export const renderNotify = async (container) => {
  const body = el("div", "set-body");
  if (!container.firstChild) container.replaceChildren(setHead(t("set.tab.notify"), t("push.sub"))); // first open: the heading at once
  const support = pushSupport();
  let st = { devices: [], sources: [] },
    cur = { sub: null };
  try {
    st = await api("/push/state");
    if (support === "ok") cur = await pushCurrent(st.key);
  } catch {
    /* the orchestrator is unreachable or refused: what is on screen stays as it is */
  }
  container.replaceChildren(setHead(t("set.tab.notify"), t("push.sub")), body); // swap once the state is in: no blank tab on every switch flip

  // This device: on / off (the browser asks the owner the first time).
  const g = setGroup(t("push.group.this"));
  body.append(g.wrap);
  if (support !== "ok") g.card.append(setRow(t("push.this"), t(support === "insecure" ? "push.err.insecure" : "push.err.unsupported")).row);
  else {
    const on = !!cur.sub && !cur.stale && Notification.permission === "granted";
    const blocked = Notification.permission === "denied";
    if (on) S.pushLastError = "";
    // Allowed by the browser but not subscribed = the step after the prompt failed; say so instead of "off".
    const half = !on && !blocked && Notification.permission === "granted";
    const row = setRow(
      t("push.this"),
      blocked ? t("push.err.blocked") : on ? t("push.on.desc") : half ? t("push.half.desc") : t("push.off.desc"),
    );
    row.side.append(pill(on ? t("push.on") : t("push.off"), on ? "ok" : "idle"));
    if (!blocked) {
      const b = smallBtn(on ? t("push.turnoff") : t("push.turnon"), on ? "" : "primary");
      b.dataset.act = on ? "push-off" : "push-on";
      b.onclick = async () => {
        b.disabled = true;
        if (on) await pushDisable();
        else {
          const r = await pushEnable();
          S.pushLastError = r.ok ? "" : r.error;
        }
        renderNotify(container);
      };
      row.side.append(b);
    }
    g.card.append(row.row);
    if (!on && S.pushLastError) {
      const er = setRow(t("push.fail"), S.pushLastError, "set-row-error");
      er.row.dataset.pushError = "1";
      g.card.append(er.row);
    } else if (!on && !blocked && /** @type {any} */ (navigator).brave) g.card.append(setRow(t("push.brave"), t("push.brave.desc")).row);
    if (on) {
      const tr = setRow(t("push.test"), t("push.test.desc"));
      const tb = smallBtn(t("push.test.btn"));
      tb.onclick = async () => {
        tb.disabled = true;
        let r = null;
        try {
          r = await api("/push/test", {});
        } catch {
          /* the orchestrator is unreachable or refused: what is on screen stays as it is */
        }
        tb.disabled = false;
        toast(r && r.ok ? t("push.test.sent") : t("push.test.fail"));
      };
      tr.side.append(tb);
      g.card.append(tr.row);
    }
  }

  // WHEN devices may be reached: quiet hours and how far apart. Nothing is lost — the box keeps everything,
  // and what was held goes out as one notification afterwards.
  const tm = st.timing || { quiet: null, gap: 0 };
  const when = setGroup(t("push.group.when"));
  body.append(when.wrap);
  const saveTiming = async (patch) => {
    let res = null;
    try {
      res = await api("/push/timing", patch);
    } catch {
      /* the orchestrator is unreachable or refused: what is on screen stays as it is */
    }
    if (!res || !res.ok) toast(t("common.error"), (res && res.error) || "");
    renderNotify(container);
  };
  const q = setRow(t("push.quiet"), t("push.quiet.desc"));
  q.row.dataset.timing = "quiet";
  const from = el("input", "set-input time-input"),
    to = el("input", "set-input time-input");
  from.type = to.type = "time";
  from.value = tm.quiet ? tm.quiet.from : "22:00";
  to.value = tm.quiet ? tm.quiet.to : "07:00";
  from.dataset.field = "from";
  to.dataset.field = "to";
  from.disabled = to.disabled = !tm.quiet;
  const setQuiet = () => {
    if (from.value && to.value && from.value !== to.value) saveTiming({ quiet: { from: from.value, to: to.value } });
  };
  from.onchange = setQuiet;
  to.onchange = setQuiet;
  q.side.append(
    from,
    el("span", "time-dash", "–"),
    to,
    segmented(
      "notify-quiet",
      [
        ["on", t("push.on.short")],
        ["off", t("push.off.short")],
      ],
      tm.quiet ? "on" : "off",
      (v) => saveTiming({ quiet: v === "on" ? { from: from.value || "22:00", to: to.value || "07:00" } : "off" }),
    ),
  );
  when.card.append(q.row);
  const gp = setRow(t("push.gap"), t("push.gap.desc"));
  gp.row.dataset.timing = "gap";
  const gaps = [
    ["0", t("push.gap.each")],
    ["15", t("push.gap.min", { n: 15 })],
    ["60", t("push.gap.hour")],
  ];
  if (!gaps.some(([v]) => v === String(tm.gap))) gaps.push([String(tm.gap), t("push.gap.min", { n: tm.gap })]);
  gp.side.append(segmented("notify-gap", gaps, String(tm.gap), (v) => saveTiming({ gap: Number(v) })));
  when.card.append(gp.row);

  // What may notify: the OS's own notices and each app that can notify while closed. One switch each,
  // shared by every device (the master can flip them too: set_notifications).
  const src = setGroup(t("push.group.sources"), (st.sources || []).length);
  body.append(src.wrap);
  for (const s of st.sources || []) {
    const r = setRow(s.name, s.kind === "app" ? t("push.src.app") : t("push.src.os"));
    r.row.dataset.source = s.id;
    r.side.append(
      segmented(
        "notify-" + s.id,
        [
          ["on", t("push.on.short")],
          ["off", t("push.off.short")],
        ],
        s.on ? "on" : "off",
        async (v) => {
          let res = null;
          try {
            res = await api("/push/source", { source: s.id, on: v === "on" });
          } catch {
            /* the orchestrator is unreachable or refused: what is on screen stays as it is */
          }
          if (!res || !res.ok) {
            toast(t("common.error"), (res && res.error) || "");
            renderNotify(container);
          }
        },
      ),
    );
    src.card.append(r.row);
  }
  if (!(st.sources || []).some((s) => s.kind === "app")) src.card.append(el("div", "set-empty", t("push.src.noapp")));

  const all = setGroup(t("push.group.all"), (st.devices || []).length);
  body.append(all.wrap);
  if (!(st.devices || []).length) all.card.append(el("div", "set-empty", t("push.none")));
  for (const d of st.devices || []) all.card.append(setRow(d.label || "?", `${d.service} · ${String(d.added || "").slice(0, 10)}`).row);
  body.append(el("p", "set-sub", t("push.note")));
};
