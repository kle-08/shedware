// Probes: run a built app headless and judge what happened — did it render, did its network call succeed, does
// each control respond, do its recorded flows still pass, does a scripted playtest hold.
// Moved out of pipeline.mjs verbatim (AUDIT.md Phase 4).
import { jsonObjectIn } from "../lib/json-file.ts";
import { appSourceText } from "./bundle.ts";
import { probeToken } from "../security/sessions.ts";
import { mkdirSync, readFileSync, rmSync, existsSync } from "node:fs";
import { join } from "node:path";
import { t, REGISTRY, WEB_APPS, run } from "../build/env.ts";
import { REPO } from "../config/paths.ts";
import { runPlaytest, flowToScript, deriveSmokeScript } from "../runtime/playtest.mjs";

// UI strings that mean the CODE is broken in a way the probe can trust — specifically a lost/denied capability
// (a modify that stripped net/ai, or a lazy agent replacing a feature with a "cần quyền / chưa hỗ trợ" notice:
// the "dark theme wiped the inbox" class). Deliberately NARROW: the old regex also matched soft "không tải /
// thử lại / lỗi / không có dữ liệu", which a working data app shows whenever the PROBE's own headless/rate-limited
// net returns nothing (no data in that env) — that false-positive failed good builds and sent the build agent
// chasing a phantom error (it even built its own mock harness to reproduce it). Genuine net trouble is still
// caught structurally: a non-2xx response (functionalFailure below) or a blank screen — not by UI wording.
// The same notices in English (an app built while the OS language is English words them that way).
export const ERR_UI =
  /chưa cấp|cần quyền|không có quyền|chưa hỗ trợ|không hỗ trợ|not granted|needs? permission|permission (?:needed|required)|no permission|not (?:yet )?supported/i; // i18n-ok: matches what an app's UI shows, in either language

/**
 * Why the agent changed nothing, in its own words: the "NO CHANGE: …" line it appended to DEV_LOG.md during
 * this pass (builder.mjs DEVLOG_INSTRUCTION). "" when it left none. Pure + exported (tested).
 * @param {string} before DEV_LOG.md as seeded
 * @param {string} after DEV_LOG.md after the agent ran
 * @returns {string}
 */
export const noChangeReason = (before: any, after: any) => {
  const a = String(after || ""),
    b = String(before || "");
  const added = b && a.startsWith(b) ? a.slice(b.length) : a === b ? "" : a;
  const hits = [...added.matchAll(/NO (?:CODE )?CHANGE\s*[:—–-]\s*([^\n]+)/gi)];
  const last = hits.length ? hits[hits.length - 1][1].trim() : "";
  return last.length > 400 ? last.slice(0, 400).replace(/\s+\S*$/, "") + "…" : last;
};

/**
 * Judge an interactive-probe run (host-web/e2e/explore.mjs). HARD findings are things that are wrong whatever
 * the app is meant to do (a press that throws, blanks the screen, or fails its net call) — they fail the
 * functional gate. SOFT findings are only suspicious (a screen that collapses after a press, hard-cut text,
 * broken images, sideways overflow): they never fail a build, they earn ONE review round where the agent
 * reads the transcript and decides. Pure + exported (tested).
 * @param {{steps?:Array, dom?:Object}} ex
 * @returns {{hard:string[], soft:string[]}}
 */
/**
 * Was a call refused for a quota, not for a fault of the app's? The OS's own daily limit says so by its code
 * (over_quota, runtime/cap-handlers.ts), never by its words. A remote service's rate limit is an outside error: its
 * 429 first, and only then its words, as nothing structured comes from it (issue #140).
 */
export const isQuotaRefusal = (code: unknown, status: unknown, text: string) =>
  code === "over_quota" ||
  Number(status) === 429 ||
  // error-text-ok: a remote service's words ("Daily Limit Exceeded" with a 403, a 429 in the body)
  /rate.?limit|too many requests|quota exceeded|daily (?:cap|limit)|over the limit|cap exceeded|\b429\b/i.test(text);

export const exploreFindings = (ex: any) => {
  const hard = [],
    soft = [];
  const quota = (n: any) => isQuotaRefusal(n.code, n.status, `${n.error || ""} ${n.body || ""}`);
  for (const st of (ex && ex.steps) || []) {
    if (st.skipped) continue;
    const name = t("explore.press", { control: st.click });
    if ((st.errors || []).length) hard.push(t("explore.runtimeError", { name, error: String(st.errors[0]).slice(0, 120) }));
    else if (st.beforeLen >= 3 && st.afterLen < 3) hard.push(t("explore.blank", { name }));
    const badNet = (st.net || []).find((n: any) => !(n.ok && n.status >= 200 && n.status < 300) && !quota(n));
    if (badNet)
      hard.push(
        t("explore.netFailed", {
          name,
          status: badNet.status || badNet.error || t("net.not2xx"),
          url: String(badNet.url || "").slice(0, 100),
        }),
      );
    if (st.changed && st.afterLen < 200 && st.afterLen < st.beforeLen * 0.35)
      soft.push(t("explore.nearEmpty", { name, before: st.beforeLen, after: st.afterLen, text: String(st.text).slice(0, 80) }));
    if ((st.clipped || []).length) soft.push(t("explore.clipped", { name, text: st.clipped[0] }));
    if (st.brokenImgs) soft.push(t("explore.brokenImgs", { name, count: st.brokenImgs }));
    for (const label of st.deadCopy || []) soft.push(t("explore.deadCopy", { label }));
  }
  const d = (ex && ex.dom) || {};
  if ((d.clipped || []).length) soft.push(t("explore.firstClipped", { text: d.clipped[0] }));
  if (d.brokenImgs) soft.push(t("explore.firstBrokenImgs", { count: d.brokenImgs }));
  for (const label of d.deadCopy || []) soft.push(t("explore.deadCopy", { label }));
  if (d.overflowX) soft.push(t("explore.firstOverflow"));
  return { hard: [...new Set(hard)], soft: [...new Set(soft)] };
};

/** The probe's step-by-step record as text — what a user would see pressing each control. Fed to the agent. */
export const exploreTranscript = (v: any, max = 12) => {
  const lines = ((v && v.steps) || []).slice(0, max).map((st: any) => {
    if (st.skipped) return `- press "${st.click}": (not reachable — ${st.skipped})`;
    const net = (st.net || [])
      .map(
        (n: any) =>
          `${n.status || n.error || "?"} ${String(n.url || "").slice(0, 90)}${n.ok && n.body ? ` → ${String(n.body).slice(0, 90)}` : ""}`,
      )
      .join(" ; ");
    return `- press "${st.click}": ${st.changed ? "screen changed" : "NOTHING changed on screen"}${net ? `; net: ${net}` : ""}${(st.errors || []).length ? `; ERROR: ${st.errors[0]}` : ""}\n    screen now: "${String(st.text).slice(0, 180)}"`;
  });
  return lines.join("\n");
};

/** A screen that says its data did not come. Only believed when the OS knows that the data did (connectorUnread). */
const LOAD_FAILED =
  /không (?:thể )?(?:tải|kết nối|lấy) (?:được|dữ liệu)|không thể tải|tải thất bại|lỗi kết nối|(?:could ?n[o'’]t|can(?:no|['’])t|failed to|unable to) (?:load|connect|fetch|get)|connection (?:error|failed)|something went wrong/i; // i18n-ok: matches what an app's UI shows, in either language

/**
 * Take the owner's data out of what a run recorded, once a connector was read for real in it: from then on any text
 * on the app's screen, a control's name included, may be a mail or a contact, and this record goes to the build agent.
 * What stays: which control was pressed (by its number), sizes, how each call went, the shape of each answer.
 * Pure + exported (tested).
 */
export const withoutOwnerData = (ex: any): any => {
  // The engine's own messages name code, and stay. An app can put anything in the text of an error it throws.
  const errorOf = (s: any) =>
    String(s || "").match(
      /(?:\w*Error: )?(?:cannot read propert(?:y|ies) (?:'[\w$]{1,40}' )?of (?:undefined|null)|(?:'?[\w$.]{1,60}'? is )?not a function|'?[\w$]{1,40}'? is not defined|unexpected (?:token|end of (?:input|JSON input|string))|stack overflow|out of memory|unreachable)/i,
    )?.[0] || "an error (its text is not shown: it may hold the owner's data)";
  const hidden = "(not shown: it may hold the owner's data)";
  const many = (list: any) => (list || []).map(() => hidden);
  const origin = (url: any) => {
    try {
      return new URL(String(url)).origin;
    } catch {
      return "";
    }
  };
  const net = (n: any) => ({ ...n, url: origin(n.url), body: n.body ? hidden : "", error: n.error ? hidden : n.error });
  return {
    ...ex,
    homeText: hidden,
    dom: ex.dom ? { ...ex.dom, clipped: many(ex.dom.clipped), deadCopy: many(ex.dom.deadCopy) } : ex.dom,
    cap: (ex.cap || []).map((c: any) =>
      c.kind === "net" ? net(c) : c.kind === "error" ? { ...c, message: errorOf(c.message) } : { kind: c.kind, ok: c.ok },
    ),
    steps: (ex.steps || []).map((st: any, i: number) => ({
      ...st,
      click: `control ${i + 1}`,
      act: undefined,
      text: st.skipped ? undefined : hidden,
      net: (st.net || []).map(net),
      errors: (st.errors || []).map(errorOf),
      clipped: many(st.clipped),
      deadCopy: many(st.deadCopy),
    })),
  };
};

/** Run the installed app headless AND USE IT (explore.mjs: press each control once, record screen/net/errors
 *  after each press; orchestrator writes are faked, net/ai replayed from REGISTRY/<id>/.netfix.json so repeat
 *  probes burn no quota). Falls back to the passive shot.mjs capture shape if the explore run produced nothing. */
export const probeRuntime = async (id: any) => {
  const out = join(REGISTRY, id, ".probe.png");
  mkdirSync(join(REGISTRY, id), { recursive: true });
  await run("node", [join(REPO, "host-web", "e2e", "explore.mjs"), id, out, "--fixtures", join(REGISTRY, id, ".netfix.json")], REPO, {
    PAI_PROBE_TOKEN: probeToken(),
  });
  let ex = null;
  try {
    ex = JSON.parse(readFileSync(out + ".explore.json", "utf8"));
  } catch {
    /* not there or not valid JSON: keep the default */
  }
  rmSync(out + ".explore.json", { force: true });
  rmSync(out, { force: true }); // the picture shows what the app read for the owner, and nothing uses it
  if (!ex || !ex.ok) throw new Error("explore probe failed: " + ((ex && ex.error) || "no output")); // infra hiccup → callers treat as "not broken"
  return verdictOf(ex);
};

/** What a run recorded, as the build judges it. Pure + exported (tested). */
export const verdictOf = (raw: any) => {
  // Each screen, with the connector calls that led to it.
  const screens = [{ text: raw.homeText, connector: raw.connector, showsAnswer: raw.showsAnswer }, ...(raw.steps || [])];
  const connector = screens.flatMap((s: any) => s.connector || []);
  // Only here is a "could not load" screen a fault of the app for certain: everything it asked for came, and none of
  // it is on the screen. (With some of it there, the words may be a mail's.)
  const connectorUnread = screens.some((s: any) => {
    const calls = (s.connector || []).filter((c: any) => c.outcome !== "none");
    return calls.length > 0 && calls.every((c: any) => c.outcome === "read") && !s.showsAnswer && LOAD_FAILED.test(String(s.text || ""));
  });
  const seen = judged(raw);
  // Judged on what was on the screen, handed on without it.
  const out =
    raw.heard || connector.some((c: any) => c.heard)
      ? {
          ...judged(withoutOwnerData(raw)),
          errorState: seen.errorState && !raw.showsAnswer,
          blank: seen.blank,
          parseBroken: parseLooksBroken(seen),
          overQuota: capExceeded(seen),
        }
      : seen;
  // A call that was not sent, or a service that is not signed in, is told to the app as an error: a screen that then
  // speaks of a permission says what is so.
  const excused = (raw.connector || []).some((c: any) => c.outcome === "unsent" || c.outcome === "unavailable");
  return { ...out, errorState: out.errorState && !excused, connector, connectorUnread };
};

const judged = (ex: any): any => {
  const cap = ex.cap || [];
  const nets = cap.filter((c: any) => c.kind === "net");
  const ok2xx = nets.find((n: any) => n.ok && n.status >= 200 && n.status < 300);
  const views = cap.filter((c: any) => c.kind === "view");
  const viewText = String(ex.homeText || (views.length ? views[0].text : "") || "");
  const errs = cap.filter((c: any) => c.kind === "error");
  const findings = exploreFindings(ex);
  return {
    steps: ex.steps || [],
    hard: findings.hard,
    soft: findings.soft,
    calledNet: nets.length > 0,
    net2xx: !!ok2xx,
    netBody: ok2xx ? String(ok2xx.body || "") : String(nets[0]?.body || ""),
    netError: nets.find((n: any) => !n.ok)?.error || "",
    netCode: nets.find((n: any) => !n.ok)?.code || "",
    netStatus: (nets.find((n: any) => !n.ok) || nets[0])?.status,
    viewText,
    errorState: ERR_UI.test(viewText),
    blank: viewText.replace(/\s/g, "").length < 3,
    appError: errs.length ? String(errs[0].message || "") : "",
  };
};

/**
 * Parse-mismatch: the app fetched REAL data (2xx body with non-zero numbers) but the UI shows
 * only zeros — the classic "indexed the *_units string instead of the value" bug (e.g. open-meteo
 * current_units.temperature_2m = "°C" parses to 0, before the real current.temperature_2m = 20.3).
 * A plain error/blank check can't see this ("0.0°C" looks like valid content); comparing the
 * rendered numbers against the response body can. Low false-positive: a data app that got real
 * numbers back virtually never legitimately renders all-zeros.
 */
export const parseLooksBroken = (v: any) => {
  if (!v.net2xx || !v.netBody || !v.viewText) return false;
  const bodyNums = (v.netBody.match(/-?\d+(?:\.\d+)?/g) || []).map(parseFloat);
  if (!bodyNums.some((n: any) => Math.abs(n) > 0.001)) return false; // body carried no real data to render
  // Fetched real data (2xx + real numbers) but the SCREEN still shows a placeholder instead of it.
  // Two shapes, both NOT "có dữ liệu thật":
  //  - placeholder dashes where a value belongs ("🌡️ --°", "Cập nhật --:--") → data never rendered.
  //  - numbers present but ALL zero → parsed the *_units string instead of the value (open-meteo trap).
  // We do NOT flag "no numbers" alone — a text app (news/quotes) legitimately renders no numbers.
  if (/--|·{2,}|\bN\/?A\b/i.test(v.viewText)) return true;
  const uiNums = (v.viewText.match(/\d+(?:[.,]\d+)?/g) || []).map((s: any) => parseFloat(s.replace(",", ".")));
  return uiNums.length > 0 && uiNums.every((n: any) => n === 0);
};

/**
 * Given what the app SHOULD do (prev caps) and what it did, is it broken for the user?
 * NOTE: we do NOT flag "declared net but didn't call it" — the probe opens the app PASSIVELY
 * (no clicks), so an app that fetches on a button, or a manual/journal app that uses net only
 * optionally, legitimately makes no call on open. Passive probing can't tell that apart from a
 * deleted-net bug, and treating it as broken forces the agent into an impossible repair (make
 * net fire on passive open) → thrash. The real "net got deleted / net failed" cases still show
 * up as a net ERROR, an error-state UI ("cần quyền mạng…"), or a blank screen — all caught below.
 */
// A capability QUOTA hit (net/ai/file daily cap) is a TRANSIENT quota, not a code bug. The server
// rejects the call with "quá trần N lần/ngày" and hands back an empty body, so the heal loop chases a
// phantom parse bug on nothing and never converges (that was the stuck "Sửa thoi-tiet" loop). A quota
// can't be fixed by editing code — skip self-heal entirely and let the cap reset / be raised instead.
export const capExceeded = (v: any) => isQuotaRefusal(v.netCode, v.netStatus, `${v.netError} ${v.netBody}`);

/**
 * What is wrong with an app's use of its connectors, or null. A call the OS itself refuses is always wrong. One the
 * service answered with an error may be for something that is not there, when another was answered. After a call that
 * was not sent, or a service that was down, the app has nothing to go on with, so what fails then may only follow.
 */
export const connectorFailure = (v: any): string | null => {
  const calls = v.connector || [];
  const stop = calls.findIndex((c: any) => c.outcome === "unsent" || c.outcome === "unavailable");
  const failed = (stop < 0 ? calls : calls.slice(0, stop)).filter((c: any) => c.outcome === "failed");
  const wrong = failed.find((c: any) => c.refused) || (calls.some((c: any) => c.outcome === "read") ? null : failed[0]);
  if (wrong) return t("func.connectorFailed", { name: wrong.connector, what: wrong.what, reason: wrong.reason });
  return v.connectorUnread ? t("func.connectorUnread") : null;
};

/** How each connector call of a run went, for the build agent: never what was in an answer. */
export const connectorLines = (v: any): string[] => [
  ...new Set<string>(
    (v.connector || []).map((c: any) => {
      const how: Record<string, string> = {
        read: `answered. The event's "result" has this SHAPE (its text is the owner's data and is not shown): ${c.shape}`,
        unsent: "a call the app may make; it was not sent in this test, and the app was told so with an error",
        failed: `FAILED: ${c.reason}`,
        unavailable: "the service could not be used just now; not the app's fault",
        none: "answered; the app is not given the list",
      };
      return `- Connector "${c.connector}", ${c.what}: ${how[c.outcome]}`;
    }),
  ),
];

export const functionalFailure = (v: any, expect: any) => {
  if (v.overQuota || capExceeded(v)) return { bad: false, reason: t("func.quota") };
  if (expect.net && v.calledNet && !v.net2xx) return { bad: true, reason: t("func.netFailed", { error: v.netError || t("net.not2xx") }) };
  if (v.appError) return { bad: true, reason: t("func.runtimeError", { error: v.appError.slice(0, 120) }) };
  const connector = connectorFailure(v);
  if (connector) return { bad: true, reason: connector };
  if (v.errorState) return { bad: true, reason: t("func.errorState", { text: v.viewText.slice(0, 120) }) };
  if (v.blank) return { bad: true, reason: t("func.blank") };
  if ((v.hard || []).length) return { bad: true, reason: t("func.tried", { findings: v.hard.slice(0, 2).join("; ") }) };
  if (v.parseBroken || parseLooksBroken(v)) return { bad: true, reason: t("func.parse") };
  return { bad: false };
};

/**
 * Post-publish functional check for an ALREADY-INSTALLED app (used by the create path):
 * run it and judge against what it should do. `expect` is {net, ai} from the published caps.
 * Returns {bad, reason, verdict}. Never throws — a probe hiccup reads as "not broken".
 */
export const probeFunctional = async (id: any, expect: any) => {
  try {
    const v = await probeRuntime(id);
    return { ...functionalFailure(v, expect), verdict: v };
  } catch {
    return { bad: false };
  }
};

/**
 * The longest one run of flow-run.mjs may take before it is killed from here: its own limit (4 min plus what the
 * flow waits, flow-run.mjs RUN_MS) and a minute more. A frame stuck in a loop must not hold the build for good.
 */
const flowRunMaxMs = (f: any) =>
  5 * 60 * 1000 +
  (Array.isArray(f?.steps) ? f.steps : []).reduce(
    (t: number, s: any) =>
      t +
      (s && "wait" in s ? Number(s.wait) || 200 : 0) +
      (s && "ticks" in s ? Math.max(1, Math.min(30, Math.round(Number(s.ticks) || 1))) * 1000 + 300 : 0),
    0,
  );

/** Why one run of flow-run.mjs failed: its failing step and detail, else the runner's error. */
const flowReason = (out: Record<string, any>) => {
  const fail = (out.steps || []).find((s: any) => !s.ok);
  return fail ? t("flow.stepFailed", { step: fail.step, detail: fail.detail || t("flow.failedWord") }) : out.error || t("flow.error");
};

/**
 * The verdict on a flow from its runs (flow-run.mjs output, in order). A failure must be seen twice: two runs that
 * failed for the app (a step, or the app not starting), whatever came between. Runs whose web server, browser or
 * shell never came up (`unready`) count for nothing; with fewer than two app failures and no pass, the flow is
 * unchecked. A failure followed by a pass is flaky, which starts no repair.
 */
export const judgeFlowRuns = (
  ...runs: (Record<string, any> | null | undefined)[]
): { kind: "pass" | "flaky" | "unchecked" | "failure"; reason: string; startup?: boolean } => {
  const all = runs.filter(Boolean) as Record<string, any>[];
  if (!all.length) return { kind: "unchecked", reason: t("flow.error") };
  if (all[0].ok) return { kind: "pass", reason: "" };
  const failed = all.filter((r) => !r.ok && !r.unready);
  // A pass after runs that only could not start is a pass; after a failure of the app's, it is flaky.
  if (all.some((r) => r.ok)) return failed.length ? { kind: "flaky", reason: flowReason(failed[0]) } : { kind: "pass", reason: "" };
  if (failed.length < 2) return { kind: "unchecked", reason: String(all.at(-1)?.error || t("flow.error")).slice(0, 200) };
  // The run with a failed step says the most to a repair.
  const stepped = (r: Record<string, any>) => (r.steps || []).some((s: any) => !s.ok);
  const told = failed.slice().reverse().find(stepped) || failed.at(-1)!;
  // The app itself did not start, showed nothing or did not open (flow-run.mjs says so: `startup`): every flow
  // would say the same.
  const startup = failed.every((r) => r.startup);
  return { kind: "failure", reason: flowReason(told), ...(startup ? { startup } : {}) };
};

/** Whether a run should be made again before a verdict: no pass and fewer than two failures of the app's. */
const anotherRun = (runs: Record<string, any>[]) => !runs.some((r) => r.ok) && runs.filter((r) => !r.unready).length < 2;

/**
 * Replay the app's authored interaction flows (host-web/apps/<id>/flows.json) by DRIVING the real app
 * headless (flow-run.mjs → Playwright: fill/click/expect inside the app iframe). A flow that passed on
 * create but FAILS after a modify = an interaction regression. Returns {ran, bad, failures, unchecked}, each a list of
 * {name, reason}: `failures` failed twice in a row; `unchecked` could not run either time (the shell never came up);
 * `flaky` failed once, then passed.
 */
export const probeFlows = async (id: any) => {
  const fp = join(WEB_APPS, id, "flows.json");
  if (!existsSync(fp)) return { ran: 0, bad: false, failures: [], unchecked: [], flaky: [] };
  let flows = [];
  try {
    const j = JSON.parse(readFileSync(fp, "utf8"));
    flows = Array.isArray(j) ? j : j.flows || [];
  } catch {
    return { ran: 0, bad: false, failures: [], unchecked: [], flaky: [] };
  }
  const failures = [];
  const unchecked = [];
  const flaky = [];
  for (const f of flows.slice(0, 5)) {
    const once = async () => {
      try {
        const r = await run(
          "node",
          [
            join(REPO, "host-web", "e2e", "flow-run.mjs"),
            id,
            "--flow",
            JSON.stringify(f),
            "--fixtures",
            join(REGISTRY, id, ".netfix.json"),
          ],
          REPO,
          {
            PAI_PROBE_TOKEN: probeToken(),
          },
          flowRunMaxMs(f),
        );
        // Killed from here: the runner's own limit did not end it, which says nothing about the app.
        if (r.timedOut)
          return { ok: false, unready: true, error: `the flow runner did not end in ${Math.round(flowRunMaxMs(f) / 1000)} s` };
        // No result at all: the runner itself died (out of memory, killed); that says nothing about the app.
        return (jsonObjectIn(r.stdout) || { ok: false, unready: true, error: "the flow runner printed no result" }) as Record<string, any>;
      } catch (e) {
        return { ok: false, unready: true, error: String(e).slice(0, 120) } as Record<string, any>;
      }
    };
    // A failure is believed only when a second run fails too: a flow that fails a repair follows it, and the
    // repair is a model call that changes the app. Run right after a build, on a busy server, once was not enough
    // (anh-hung-dai-viet, 2026-12-28: a press on a tab that was there timed out, and a repair renamed the tab).
    // At most three runs: a pass ends it, as do two failures of the app's; a run that could not start (unready)
    // earns one more.
    const runs = [await once()];
    while (runs.length < 3 && anotherRun(runs)) runs.push(await once());
    const v = judgeFlowRuns(...runs);
    const entry = { name: f.name || "flow", reason: v.reason };
    if (v.kind === "flaky") flaky.push(entry);
    else if (v.kind === "unchecked") unchecked.push(entry);
    else if (v.kind === "failure") {
      failures.push(entry);
      // The app itself did not come up: the other flows would wait the same ceilings to say the same.
      if (v.startup) break;
    }
  }
  return { ran: flows.length, bad: failures.length > 0, failures, unchecked, flaky };
};

/** True if the app opts into the 1s timer tick (manifest tick=true, or its code consumes source=timer/event=tick). */
export const tickEnabledOf = (worktree: any) => {
  try {
    if (/^\s*tick\s*=\s*true/m.test(readFileSync(join(worktree, "manifest.toml"), "utf8"))) return true;
  } catch {
    /* missing or unreadable: keep the default */
  }
  const s = appSourceText(worktree); // Rust or JS
  return /["']timer["']/.test(s) && /["']tick["']/.test(s);
};

/**
 * DETERMINISTIC headless functional check (build-loop leg 3): run the app's authored flows through the
 * real WASM headless (runPlaytest — virtual clock, captured view/scene, data commits), so time/interaction/
 * canvas bugs a screenshot can't see (a frozen countdown, an action that doesn't update, a sprite that
 * never moves) are caught and fed back as ground truth. Used for NON net/ai apps (headless has no live net;
 * net/ai apps keep the live probeRuntime path). Only flows that actually ASSERT something are run.
 * @returns {Promise<{ran:number, bad:boolean, failures:Array<{name,reason,trace}>}>}
 */
export const probePlaytest = async (bundleDir: any, caps: any, { tickEnabled = false } = {}) => {
  const webDir = join(bundleDir, "web");
  if (!existsSync(join(webDir, "app.js"))) return { ran: 0, bad: false, failures: [] };
  const fp = join(webDir, "flows.json");
  if (!existsSync(fp)) {
    // No authored flows → derive a DETERMINISTIC smoke flow (agent-independent): render, exercise each
    // control once, tick, assert no panic/throw/freeze. Makes playtest actually bite on EVERY non-net/ai
    // build (apps currently ship no flows.json), not just correctness-less skips. Mechanical floor only —
    // "did the right thing" needs authored flows / regression tests, not a smoke.
    let sm;
    try {
      sm = await deriveSmokeScript({ webDir, caps, tickEnabled });
    } catch {
      return { ran: 0, bad: false, failures: [] };
    }
    if (sm.crashed)
      return {
        ran: 1,
        bad: true,
        failures: [{ name: "smoke", reason: t("play.initPanic", { error: String(sm.crashed).slice(0, 120) }), trace: [] }],
      };
    let r;
    try {
      r = await runPlaytest({ webDir, caps, script: sm.script, timeoutMs: 10000 } as any);
    } catch (e) {
      return { ran: 1, bad: true, failures: [{ name: "smoke", reason: String(e).slice(0, 120), trace: [] }] };
    }
    if (r.panic)
      return { ran: 1, bad: true, failures: [{ name: "smoke", reason: "panic: " + String(r.panic).slice(0, 120), trace: r.trace }] };
    if (r.timedOut) return { ran: 1, bad: true, failures: [{ name: "smoke", reason: t("play.hungControl"), trace: r.trace }] };
    if (!r.ok) return { ran: 1, bad: true, failures: [{ name: "smoke", reason: t("play.onEventThrew"), trace: r.trace }] };
    return { ran: 1, bad: false, failures: [] };
  }
  let flows = [];
  try {
    const j = JSON.parse(readFileSync(fp, "utf8"));
    flows = Array.isArray(j) ? j : j.flows || [];
  } catch {
    return { ran: 0, bad: false, failures: [] };
  }
  const failures = [];
  let ran = 0;
  for (const f of flows.slice(0, 5)) {
    const script = flowToScript(f, { tickEnabled });
    // Skip a flow with no assertion — there'd be nothing to verify (and nothing to fail on).
    if (!script.some((s) => "expectText" in s || "expectGone" in s || "expectData" in s || "expectNode" in s || "expectMoved" in s))
      continue;
    ran++;
    let r;
    try {
      r = await runPlaytest({ webDir, caps, script, timeoutMs: 10000 });
    } catch (e) {
      failures.push({ name: f.name || "flow", reason: String(e).slice(0, 120), trace: [] });
      continue;
    }
    if (r.panic) failures.push({ name: f.name || "flow", reason: "panic: " + String(r.panic).slice(0, 120), trace: r.trace });
    else if (r.timedOut) failures.push({ name: f.name || "flow", reason: t("play.hung"), trace: r.trace });
    else if (!r.ok) {
      const bad = r.steps.find((s) => !s.pass);
      failures.push({
        name: f.name || "flow",
        reason: bad
          ? t("play.stepFailed", { step: JSON.stringify(bad.step), detail: bad.detail || t("play.notPassed") })
          : t("play.flowFailed"),
        trace: r.trace,
      });
    }
  }
  return { ran, bad: failures.length > 0, failures };
};
