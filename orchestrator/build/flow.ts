// The build flow. A request goes through the pipeline (handleRequest); after a publish the app is verified and repaired in bounded loops and the outcome is reported in chat (verifyAndReport); builds run in the background with a ledger that allows cancelling and amending them; and a review of an installed app is reported in chat.
// Moved out of server.mjs verbatim (AUDIT.md Phase 3).
import type { createActivity } from "../activity/log.ts";
import type { createNotifications } from "../notify/notifications.ts";
import type { createShellLayout } from "../shell/layout.ts";
import type { CoreDeps } from "../types/os.ts";
import { log } from "../lib/log.ts";
import { readFileSync } from "node:fs";
import { beginAttempt, isCancelled } from "./build-control.mjs";
import { shortTitle, slugify } from "./builder.mjs";
import { paths } from "../config/paths.ts";
import { settings } from "../config/settings.ts";
import { ALL_GRANTS } from "../storage/entities.mjs";
import { RESERVED_DATA_TYPES, connectorGrants } from "../runtime/capabilities.mjs";
import { declFromSchema, describeDecls, kindText } from "../data/contracts.ts";
import { osLang, langOf, regionOf } from "../i18n/i18n.mjs";
import { checkWidgetFit, fitInstruction, fitSummary, reviewApp } from "./improver.mjs";
import { exploreTranscript, heal, probeFlows, probeFunctional, process_ } from "./pipeline.mjs";
import { reviewMessage } from "../master/review-store.mjs";

import { fixOutcomeText, untriedLines } from "./decisions.ts";
import { connectorFailure, connectorLines } from "./probes.ts";
import { readImport } from "./import.ts";
import { STARTER_APPS, readStarter, type StarterApp } from "../apps/starter.ts";

// What this module is given. The core dependencies are typed (types/os.ts); the rest are still `any`.
type Deps = Pick<CoreDeps, "db" | "entities" | "broadcast" | "logActivity" | "sayDone" | "tx"> & {
  ctx: any;
  reviewStore: any;
  builder: any;
  useAgent: any;
  notifyOwner: ReturnType<typeof createNotifications>["notifyOwner"];
  statusText: ReturnType<typeof createActivity>["statusText"];
  inflight: any;
  builds: any;
  pinAppWidget: ReturnType<typeof createShellLayout>["pinAppWidget"];
  /** The flow check after an install; a test passes its own. */
  flowCheck?: typeof probeFlows;
  /** Picture an installed app and have its design reviewed (the server pictures it under the owner's look). */
  review?: (id: string) => Promise<any>;
};

export const createBuildFlow = ({
  db,
  entities,
  ctx,
  reviewStore,
  builder,
  useAgent,
  broadcast,
  notifyOwner,
  logActivity,
  sayDone,
  statusText,
  inflight,
  builds,
  pinAppWidget,
  tx,
  flowCheck = probeFlows,
  review = (id: string) => reviewApp(db, id),
}: Deps) => {
  // A catalog of EXISTING shared data types (+ a sample row) so the builder conforms to the real
  // field shapes when an app reads/writes them — instead of guessing. Excludes OS-internal types.
  // Every type an app can never be granted (the owner's memory `note` included: it was listed here with a row
  // of it as the sample, so a builder asked for "notes" took that type, had the grant dropped, and shipped an
  // app with nowhere to keep its notes — and every build was shown one of the owner's remembered facts).
  const CATALOG_SKIP = RESERVED_DATA_TYPES;
  // Every type an app has declared (docs/data-contracts.md), with its owner: the master's app list shows them
  // (the build gate reads them from the store itself — pipeline.mjs attachDataStore).
  const declaredTypes = () =>
    (entities.allTypes?.() || [])
      .map((t: any) => {
        const d = declFromSchema(t.json_schema, t.description);
        return d ? { name: t.name, ...d } : null;
      })
      .filter(Boolean);
  const dataTypesCatalog = () => {
    // Registered types, plus every type that HAS data: an app's own types are created by its first write and
    // are never registered, so the registry alone hid them — an app asked to read another app's data was told
    // only about "note" and declined to build (seen in the second playthrough).
    const registered = entities.allTypes?.() || [];
    const known = new Set(registered.map((t: any) => t.name));
    // Of those, the build agent gets the SHAPE only (field names and kinds), not a row: this is the owner's
    // data in some other app, and the agent needs to know how to read it, not what it says.
    const used = (entities.activeTypeCounts?.() || [])
      .filter((r: any) => !known.has(r.type))
      .map((r: any) => ({ name: r.type, shapeOnly: true }));
    const types = [...registered, ...used].filter((t: any) => !CATALOG_SKIP.has(t.name));
    if (!types.length) return "";
    return types
      .map((t: any) => {
        // A declared type is shown as declared: every field with its kind, and its example — also when it has
        // no records yet (an empty type used to be invisible here, and a widget over it refused to build).
        const decl = declFromSchema(t.json_schema, t.description);
        if (decl) return describeDecls([{ name: t.name, ...decl }]);
        const sample = entities.query({ filter: { type: t.name, limit: 1 }, grants: ALL_GRANTS }).items?.[0];
        const declared = Object.keys(t.json_schema?.properties || {});
        const fields = declared.length ? declared : Object.keys(sample?.data || {});
        if (t.shapeOnly) {
          const kind = (v: unknown) => (Array.isArray(v) ? "list" : v === null ? "null" : typeof v);
          const shape = Object.entries(sample?.data || {}).map(([k, v]) => `${k} (${kind(v)})`);
          return `- "${t.name}" — fields: ${shape.join(", ") || "(unknown)"}`;
        }
        const sampleStr = sample ? JSON.stringify(sample.data).slice(0, 300) : "(no rows yet)";
        return `- "${t.name}"${fields.length ? ` — fields: ${fields.join(", ")}` : ""}; sample: ${sampleStr}`;
      })
      .join("\n");
  };

  // ONE build per app at a time, whoever starts it. The checks after an install may start a repair build of
  // their own; the owner may ask for a change at the same moment. Both used to run side by side on the SAME
  // version number and the SAME working folder: one was reported as "changed nothing", or died on a folder the
  // other had just removed ("spawn bwrap ENOENT" — fifth playthrough). The later one now waits its turn and
  // builds on top of what the earlier one installed.
  const perApp = () => {
    const queues = new Map<string, Promise<unknown>>();
    return <T>(appId: string, fn: () => Promise<T>): Promise<T> => {
      const next = (queues.get(appId) || Promise.resolve()).then(fn, fn);
      const tail = next.catch(() => {});
      queues.set(appId, tail);
      tail.then(() => {
        if (queues.get(appId) === tail) queues.delete(appId);
      });
      return next;
    };
  };
  const oneAtATime = perApp();
  // …and ONE round of checks after an install per app at a time (a queue of its own: the checks start repair
  // builds, which wait in the queue above). The owner approved a new app and asked for a change while its
  // checks were still running: the checks of both installs ran side by side, each found the same failing flow,
  // and each started its own repair — two rebuilds for one finding (first VM install, 2026-12-15). The later
  // round now runs after the earlier one, on whatever that one left installed.
  const oneCheckAtATime = perApp();

  const handleRequest = async (body: any) => {
    // A request is an app to create or an app to change. Anything else used to fall through to the app
    // builder (or, for "customize", to a keyword mock that no tool could reach — removed, AUDIT.md B33).
    if (body.kind !== "create_app" && body.kind !== "modify_app")
      return {
        status: "failed",
        error: `unknown request kind ${JSON.stringify(String(body.kind ?? "")).slice(0, 40)}: expected "create_app" or "modify_app"`,
      };
    const id = db.enqueue(body.kind, body.text || "", body.app_id);
    db.setStatus(id, "building");
    broadcast({ type: "request", id, status: "building" });
    // A request the owner cancels mid-build leaves the queue as "cancelled", not stuck on "building".
    // …and one that dies (the agent could not run, a gate threw) leaves it as "failed": every request that
    // was announced as building is closed, in the queue and on the event stream.
    const cancelledOut = (e: any) => {
      const status = isCancelled(e) ? "cancelled" : "failed";
      try {
        db.setStatus(id, status, { status, ...(status === "failed" ? { error: String((e && e.message) || e).slice(0, 300) } : {}) });
      } catch (e) {
        log.warn("build/flow", "db.setStatus failed", e);
      }
      broadcast({ type: "request", id, status });
      throw e;
    };
    try {
      beginAttempt();
    } catch (e) {
      cancelledOut(e);
    }
    const lockKey = String(body.app_id || slugify(body.name || shortTitle(body.text || "")));
    const result: any = await oneAtATime(lockKey, () =>
      process_(
        ctx,
        {
          ...db.getRequest(id),
          // The language of the OS, which the app's own text must be in. It was dropped here: the request row
          // has no language, so EVERY build was told "Vietnamese", also on an English OS (third playthrough).
          // A repair the OS starts itself carries none either, hence the stored setting as the fallback.
          lang: body.lang || (ctx.lang ? ctx.lang() : undefined),
          // The owner's region (shell settings): the app uses it for money, dates and places instead of guessing.
          region: body.region || regionOf(entities),
          // A repair the OS starts itself: its text quotes probe output (URLs included), which is not the owner
          // naming a service — no documentation lookup for it.
          internal: body.internal === true,
          polish: body.polish,
          note: body.note || "",
          surface: body.surface,
          size: body.size,
          name: body.name,
          importInfo: body.importInfo,
          dataTypes: dataTypesCatalog(),
        },
        builder,
        {
          onProgress: (p: any) => {
            log.info(`progress ${id}`, JSON.stringify(p));
            broadcast({ type: "progress", id, ...p });
          },
        },
      ),
    ).catch(cancelledOut);
    db.setStatus(id, result.status, result);
    broadcast({ type: "request", id, status: result.status });
    if (result.status === "published") broadcast({ type: "version", app: result.spec.id, version: result.spec.version });
    return { request_id: id, ...result };
  };

  // Master AI (MA1): a natural-language utterance becomes a validated plan, then
  // each action runs through the SAME deterministic path as a direct request.
  // The master must know what the DEVICE actually has installed (host-web/apps),
  // not just the orchestrator DB — the two can drift. Union both, device wins.
  const WEB_REGISTRY = paths.webApps("registry.json");
  const appsForContext = () => {
    const byId = new Map();
    // The data each app keeps, with the declared fields (docs/data-contracts.md): the master names the right
    // types in an edit instead of guessing them (it once planned "client" alone for clients and their projects).
    const decls = new Map(declaredTypes().map((d: any) => [d.name, d]));
    const dataOf = (caps: any) =>
      (caps?.data?.write || []).map((name: string) => {
        const d: any = decls.get(name);
        return d ? { name, fields: Object.entries(d.fields).map(([k, f]: any) => `${k}: ${kindText(f)}`) } : { name };
      });
    for (const a of db.allApps()) {
      const caps = JSON.parse(a.caps);
      byId.set(a.app_id, { id: a.app_id, name: a.name || a.app_id, caps, data: dataOf(caps) });
    }
    try {
      for (const m of JSON.parse(readFileSync(WEB_REGISTRY, "utf8"))) {
        if (!byId.has(m.id)) byId.set(m.id, { id: m.id, name: m.name?.[osLang()] || m.name?.vi || m.name?.en || m.id });
      }
    } catch {
      /* no installed registry yet */
    }
    return [...byId.values()];
  };

  // Builds run in the BACKGROUND: enqueue, return immediately (so /say never
  // blocks on a multi-minute build), and push the result over SSE when done. The
  // master sees in-flight builds (handleSay) and won't re-start one.
  const buildingList = () => [...inflight];
  const MAX_FIT_FIX = 2;
  // After an install the OS USES the app (trial run, data probe, its own flows) and repairs what is broken, in
  // bounded rounds. Only what is broken: the app's look is reviewed inside the build, before the owner approves.
  const MAX_REVIEW_FIX = settings.num("PAI_REVIEW_FIX_ROUNDS");
  const isWidgetPinned = (id: any) => entities.workspaces().some((w: any) => (w.data.panels || []).some((p: any) => p.source?.app === id));

  // Close the interactive loop: after a widget app is published, VERIFY it fits the tile
  // (deterministic headless check) and auto-retry up to MAX_FIT_FIX on overflow; then
  // REPORT the outcome back to the chat in the master's voice (always — never silent),
  // adding a vision-review suggestion when it looks finished. Runs in the background.
  const verifyAndReport = (spec: any, id: any, name: any) => oneCheckAtATime(String(id), () => verifyNow(spec, id, name));
  const verifyNow = async (spec: any, id: any, name: any) => {
    let result: any = { status: "published", spec, app_id: id };
    // An imported app (build/import.ts) is checked like any other, and what the checks find is reported — but
    // the OS does not start rewriting, with a model, code the owner brought in as it is.
    const repair = !spec?.imported;
    // A graphics app has no view for the checks below to press or measure, and is never a tile. It was run in
    // a browser before it was published (build/graphics-build.ts).
    if (spec?.runtime === "graphics") return result;
    const widget = !!spec?.widget || isWidgetPinned(id);
    let fit: any = null;
    if (widget) {
      fit = await checkWidgetFit(id).catch(() => null);
      let round = 0;
      while (repair && fit && fit.ok && fit.renders && !fit.fits && round < MAX_FIT_FIX) {
        round++;
        broadcast({ type: "reply", text: tx("fit.fixing", { name, size: fit.size, w: fit.w, h: fit.h, round, max: MAX_FIT_FIX }) });
        logActivity("improve", tx("fit.log", { name, size: fit.size, summary: fitSummary(fit), round }));
        const r2: any = await handleRequest({ kind: "modify_app", app_id: id, internal: true, text: fitInstruction(fit) });
        if (r2.status !== "published") {
          sayDone(fixOutcomeText(tx, statusText, name, r2));
          return r2;
        }
        result = r2;
        fit = await checkWidgetFit(id).catch(() => null);
      }
    }
    // Final, honest report — ALWAYS speak after a build. Only claim "doesn't fit" when the
    // measurement actually SUCCEEDED and genuinely overflows; a FAILED measurement (ok:false,
    // e.g. the fit server couldn't start) must NOT be reported as a too-big widget (that was the
    // "undefined×undefinedpx" bug) — treat the build as done + just log that fit wasn't measured.
    if (widget && fit && fit.ok && fit.renders && !fit.fits) {
      broadcast({
        type: "reply",
        text: repair
          ? tx("fit.giveup", { name, max: MAX_FIT_FIX, size: fit.size, w: fit.w, h: fit.h })
          : tx("import.fit", { name, size: fit.size, w: fit.w, h: fit.h }),
      });
    } else {
      if (widget && (!fit || !fit.ok))
        logActivity("improve", tx("fit.unmeasured", { name, error: (fit && fit.error) || tx("fit.checkFailed") }));
      const appCaps = (() => {
        try {
          return JSON.parse(db.latestVersion(id)?.caps || "{}");
        } catch {
          return {};
        }
      })();
      const connectors = connectorGrants(appCaps).map((g: any) => g.name);
      const dataApp = !!(appCaps.net || appCaps.ai || connectors.length);
      // What the interactive probe saw, as text for the repair request (so the fix starts from observation).
      const usage = (ff: any) => {
        const t = ff && ff.verdict ? exploreTranscript(ff.verdict, 8) : "";
        return t ? `\nWhat happened when trying it out (each button pressed once):\n${t}` : "";
      };
      // Local-only app (no net/ai): nothing else ever RAN it after a create (a JS app gets no Node playtest),
      // so USE it once here — a press that throws / blanks the screen is repaired before we say "xong". The
      // data-app branch below does the same through the same probe. Canvas apps have their own polish loop.
      if (useAgent && !dataApp && !spec.canvas && !spec.isModify) {
        let ff: any = await probeFunctional(id, { net: false, ai: false });
        let round = 0;
        while (repair && ff.bad && round < MAX_REVIEW_FIX) {
          round++;
          broadcast({
            type: "reply",
            text: tx("try.fixing", { name, reason: String(ff.reason).slice(0, 80), round, max: MAX_REVIEW_FIX }),
          });
          logActivity("improve", tx("try.log", { name, reason: String(ff.reason).slice(0, 120) }));
          const r2: any = await handleRequest({
            kind: "modify_app",
            app_id: id,
            internal: true,
            text: `Trying the app out, it is BROKEN: ${ff.reason}. Fix the actual cause so that action works; KEEP every other feature UNCHANGED.${usage(ff)}`,
          });
          if (r2.status !== "published") {
            sayDone(fixOutcomeText(tx, statusText, name, r2));
            break;
          }
          result = r2;
          ff = await probeFunctional(id, { net: false, ai: false });
        }
        if (ff.bad) broadcast({ type: "reply", text: tx("try.stillBad", { name, reason: String(ff.reason).slice(0, 120) }) });
        else logActivity("improve", tx("try.ok", { name }));
      }
      if (useAgent && dataApp) {
        // Data app (net/ai): drive the repair with the DETERMINISTIC functional probe, not the
        // noisy vision gate (which is what thrashed the weather app into deleting its net). The
        // probe RUNS it and checks did-it-call-net / 2xx / error-state / blank against the
        // published caps; the triggered modify runs buildVerify's capture-fed probe loop (real
        // response body fed back + "don't delete net" guard + restore-on-fail). See docs/design/self-check.md.
        // An app with a connector is approved by now, so its calls that only read are sent for real in this run.
        const expect = { net: !!appCaps.net, ai: !!appCaps.ai, connector: connectors.length > 0 };
        let ff: any = await probeFunctional(id, expect);
        let round = 0;
        while (repair && ff.bad && round < MAX_REVIEW_FIX) {
          round++;
          broadcast({
            type: "reply",
            text: tx("probe.fixing", { name, reason: String(ff.reason).slice(0, 80), round, max: MAX_REVIEW_FIX }),
          });
          logActivity("improve", tx("probe.log", { name, reason: String(ff.reason).slice(0, 120) }));
          const r2: any = await handleRequest({
            kind: "modify_app",
            app_id: id,
            internal: true,
            text:
              ff.verdict && connectorFailure(ff.verdict)
                ? `The app's use of a connector is NOT right: ${ff.reason}. ABSOLUTELY DO NOT remove the connector or the feature, do not replace it with a "permission needed"/"not supported yet" message.\nHow its connector calls went:\n${connectorLines(ff.verdict).join("\n")}${usage(ff)}`
                : `The app's output is NOT right: ${ff.reason}. It must fetch + show REAL DATA. ABSOLUTELY DO NOT remove the net/ai capability, do not delete net::get, do not replace it with a "permission needed"/"not supported yet" message.${usage(ff)}`,
          });
          if (r2.status !== "published") {
            sayDone(fixOutcomeText(tx, statusText, name, r2));
            break;
          }
          result = r2;
          ff = await probeFunctional(id, expect);
        }
        if (ff.bad) sayDone(tx("probe.stillBad", { name, reason: String(ff.reason).slice(0, 100) }));
        // "Real data" is only said when some came: not of an app whose connector calls could not be tried.
        else if (!connectors.length || ff.verdict?.net2xx || ff.verdict?.connector?.some((c: any) => c.outcome === "read"))
          sayDone(tx("probe.good", { name }));
        else sayDone(tx(spec.isModify ? "done.modified" : "done.created", { name }));
        // What failed is in the line above when the app counts as broken for it.
        for (const line of untriedLines(tx, name, connectors, ff.verdict, { failedSaid: ff.bad })) sayDone(line);
      } else {
        // Nothing about the app's LOOK is judged or changed here. The design review runs inside the build, on
        // the preview, before the owner approves (pipeline.mjs designPass). It used to run at this point and
        // rebuild the app the owner had just accepted, in other colours.
        sayDone(tx(spec.isModify ? "done.modified" : "done.created", { name }));
      }
    }
    // Interaction regression GATE: replay the app's authored flows in a REAL browser (flow-run.mjs drives
    // real clicks + asserts). A failing flow means a user action is broken — or a modify regressed one — so
    // AUTO-FIX in a bounded loop instead of shipping it. Runs on BOTH create + modify. (This used to only WARN
    // post-publish; nothing got fixed until the owner noticed — the gap behind the "sửa càng tệ" regressions.)
    try {
      let flows = await flowCheck(id);
      let fround = 0;
      while (repair && flows.bad && useAgent && fround < MAX_REVIEW_FIX) {
        fround++;
        const msg = flows.failures
          .slice(0, 2)
          .map((f) => `“${f.name}”: ${f.reason}`)
          .join("; ");
        // Chat gets the name of the step that broke, in plain words. The runner's raw output (the failing
        // assertion, the page text, a stack) goes to the activity log only — it is a log, not a message.
        const which = flows.failures
          .slice(0, 2)
          .map((f) => `“${f.name}”`)
          .join(", ");
        broadcast({ type: "reply", text: tx("flow.fixing", { name, which, round: fround, max: MAX_REVIEW_FIX }) });
        logActivity("improve", tx("flow.log", { name, detail: msg }));
        const r2: any = await handleRequest({
          kind: "modify_app",
          app_id: id,
          internal: true,
          text: `An interactive ACTION is BROKEN — the flow test replayed in a real browser did NOT pass: ${msg}. Fix it so that action WORKS CORRECTLY again (buttons respond, a modal opens AND closes, the screen changes as it should). KEEP every other feature + flow UNCHANGED; ABSOLUTELY DO NOT remove a feature/flow or loosen an assertion to dodge the failure.`,
        });
        if (r2.status !== "published") {
          sayDone(fixOutcomeText(tx, statusText, name, r2));
          break;
        }
        result = r2;
        flows = await flowCheck(id);
      }
      // A repair is shown to work only by flows that pass: one after which a flow still failed once (flaky) or
      // could not run (the shell did not come up) is said as still failing, not left at "fixing…".
      const doubtful = [...(flows.flaky || []), ...(flows.unchecked || [])];
      if (!flows.bad && fround > 0 && doubtful.length) flows = { ...flows, bad: true, failures: doubtful };
      if (flows.bad) {
        const which = flows.failures
          .slice(0, 2)
          .map((f) => `“${f.name}”`)
          .join(", ");
        logActivity(
          "improve",
          tx("flow.stillBad.log", {
            name,
            rounds: fround,
            detail: flows.failures
              .slice(0, 2)
              .map((f) => `“${f.name}”: ${f.reason}`)
              .join("; "),
          }).slice(0, 400),
        );
        // An outcome, so it is stored (survives a reload) — not a passing progress line.
        sayDone(repair ? tx("flow.stillBad", { name, which, rounds: fround }) : tx("import.flow", { name, which }));
      } else if (!flows.unchecked?.length && !flows.flaky?.length && flows.ran)
        logActivity("improve", tx("flow.ok", { name, n: flows.ran }));
      // Failed once, then passed: no repair, but kept in sight (an app with a race shows so).
      if (flows.flaky?.length && !flows.bad)
        logActivity(
          "improve",
          tx("flow.flaky", {
            name,
            detail: flows.flaky
              .slice(0, 2)
              .map((f) => `“${f.name}”: ${f.reason}`)
              .join("; "),
          }).slice(0, 400),
        );
      // Flows that could not run (the shell never came up on a busy server): not a fault of the app, so no repair,
      // but not a pass either.
      if (flows.unchecked?.length && !flows.bad) {
        const error = flows.unchecked
          .slice(0, 2)
          .map((f) => `“${f.name}”: ${f.reason}`)
          .join("; ");
        logActivity("improve", tx("flow.unchecked", { name, error: error.slice(0, 200) }));
      }
    } catch (e) {
      // A cancellation is not a failure of the check: it must reach the build flow, which stops and says so
      // (this catch used to swallow it — AUDIT.md B11).
      if (isCancelled(e)) throw e;
      // Anything else means the interaction check did not run to the end. The app stays installed, but the
      // owner is told that this check is missing rather than left to assume it passed.
      log.warn("build/flow", "the flow check after the build did not complete", e);
      logActivity("improve", tx("flow.unchecked", { name, error: String((e && (e as Error).message) || e).slice(0, 120) }));
    }
    return result;
  };

  // Collapse whitespace + trim at a WORD boundary so a chat error line never ends mid-word ("…local cra").
  const clipMsg = (s: any, n = 260) => {
    const t = String(s || "")
      .replace(/\s+/g, " ")
      .trim();
    return t.length > n ? t.slice(0, n).replace(/\s+\S*$/, "") + "…" : t;
  };
  const runBuildFlow = async (body: any, id: any, name: any, build: any) => {
    try {
      const result: any = await handleRequest(body);
      const detail = result.status === "failed" && result.error ? ` — ${String(result.error).slice(0, 240)}` : "";
      logActivity("build", `${name}: ${statusText(result.status)}${detail}`);
      // How a build ended is in the orchestrator's log too, beside what its rounds said: the activity list is
      // for the owner, and a build that ended in an error used to leave no line here at all.
      log.info("build", `${id}: ended ${result.status}${detail}`);
      // The pictures the OS made for the app in this build, and the ones it could not make (build/pictures.ts).
      if (result.pictures?.made?.length)
        sayDone(
          tx("pictures.made", {
            name,
            count: result.pictures.made.length,
            list: result.pictures.made.join(", "),
          }),
        );
      if (result.pictures?.failed?.length)
        sayDone(
          tx("pictures.notMade", {
            name,
            list: result.pictures.failed.map((f: any) => `${f.name} (${clipMsg(f.error, 120)})`).join("; "),
          }),
        );
      // Made, but not as asked after a second try: said, so the owner does not find it by looking.
      if (result.pictures?.flawed?.length)
        sayDone(
          tx("pictures.flawed", {
            name,
            list: result.pictures.flawed.map((f: any) => `${f.name} (${clipMsg(f.flaw, 120)})`).join("; "),
          }),
        );
      if (result.status === "published") {
        pinAppWidget(result.spec); // auto-pin
        broadcast({ type: "job-result", result });
        await verifyAndReport(result.spec, id, name); // verify fit + loop + report (background)
      } else if (result.status === "no_change") {
        // The agent changed nothing. That is NOT the same as "already there" — it may have judged the request
        // impossible — so pass on its own reason, and when it left none, say only what is known.
        // For a new app there is nothing that "did not change": it was not built.
        const key = body.kind === "create_app" && !db.latestVersion(id) ? "build.notBuilt" : "build.noChange";
        sayDone(result.reason ? tx(key + ".reason", { name, reason: result.reason }) : tx(key, { name }));
        broadcast({ type: "job-result", result });
      } else {
        // awaiting_approval / exists / failed → the chat handles it (card / line).
        if (result.status === "failed") sayDone(tx("build.failed", { name, error: clipMsg(result.error) }));
        // The two outcomes that wait on the owner or went wrong also reach their devices (a no-op with none registered).
        if (result.status === "awaiting_approval")
          notifyOwner({
            source: "os:approval",
            os: true,
            tag: "approval-" + id,
            title: tx("push.approval.title"),
            body: tx("push.approval.body", { name }),
          });
        else if (result.status === "failed")
          notifyOwner({
            source: "os:failed",
            os: true,
            tag: "build-" + id,
            title: tx("push.failed.title", { name }),
            body: clipMsg(result.error, 160),
          });
        broadcast({ type: "job-result", result });
      }
    } catch (e: any) {
      if (isCancelled(e)) {
        // The owner stopped it (cancelBuild already told them). Nothing was installed past the last publish.
        logActivity("build", tx("build.cancelled", { name }));
        log.info("build", `${id}: ended cancelled`);
        broadcast({ type: "job-result", result: { tool: body.kind, status: "cancelled", app_id: id } });
      } else {
        log.warn("build", `${id}: ended in an error`, e);
        logActivity("build", tx("name.error", { name, error: clipMsg((e && e.message) || e) }));
        sayDone(tx("build.error", { name, error: clipMsg((e && e.message) || e) }));
        broadcast({ type: "job-result", result: { tool: body.kind, status: "failed", error: String(e), app_id: id } });
      }
    } finally {
      inflight.delete(id);
      if (build) builds.end(build);
      broadcast({ type: "job", app: id, status: "done" });
      runQueuedAmendments(build, id, name);
    }
  };
  // Amendments that arrived too late for the working agent (checks/install already under way) become ONE
  // follow-up modify, started the moment the build they were aimed at is out of the way.
  const runQueuedAmendments = (build: any, id: any, name: any) => {
    if (!build || build.cancelled || !build.queued.length) return;
    const text = build.queued.splice(0).join("\n");
    if (!db.latestVersion(id)) {
      sayDone(tx("amend.notInstalled", { name, text: clipMsg(text, 160) }));
      return;
    }
    sayDone(tx("amend.followUp", { name, text: clipMsg(text, 160) }));
    startBuild({ kind: "modify_app", app_id: id, text, lang: langOf(entities) });
  };

  const startBuild = (body: any) => {
    const id = body.app_id || slugify(body.name || shortTitle(body.text || ""));
    if (inflight.has(id)) return { tool: body.kind, status: "building", app_id: id, name: body.name || id };
    inflight.add(id);
    broadcast({ type: "job", app: id, status: "building" });
    logActivity("build", tx(body.kind === "create_app" ? "build.start" : "build.modify", { name: body.name || id }));
    const build = builds.begin({
      id,
      kind: "app",
      name: body.name || db.appName(id) || id,
      text: body.text || "",
      watched: !body.unattended, // asked for by the owner, who sees its card and can stop it
    });
    builds.run(build, () => runBuildFlow(body, id, body.name || id, build));
    return { tool: body.kind, status: "queued", app_id: id, name: body.name || id };
  };

  // Import an app from a folder on this machine (build/import.ts): looked at here, then queued as a build whose
  // code is the folder's. It ends where every new app ends: on the owner's approval card.
  const importApp = (body: any) => {
    const info = readImport(body?.dir);
    if (!info.ok) return { ok: false, error: info.error };
    if (db.latestVersion(info.id) || appsForContext().some((a: any) => a.id === info.id))
      return {
        ok: false,
        error: `an app with the id "${info.id}" is already installed; delete it first, or change the id in manifest.toml`,
      };
    if (inflight.has(info.id)) return { ok: false, error: `"${info.id}" is being built right now` };
    if ([...ctx.pending.values()].some((w: any) => w.spec?.id === info.id))
      return { ok: false, error: `"${info.id}" is already waiting for approval in the chat; approve or reject it there first` };
    const { ok: _ok, ...importInfo } = info;
    const name = info.names[langOf(entities)] || Object.values(info.names).find(Boolean) || info.id;
    const r = startBuild({
      kind: "create_app",
      app_id: info.id,
      name,
      text: `Imported from a folder, as it is (version ${info.version}).`,
      surface: body.widget === true ? "widget" : "view",
      lang: langOf(entities),
      importInfo,
    });
    return { ok: true, ...r, version: info.version };
  };

  // The apps that come with the code (apps/starter.ts), on a new install: each one is packaged and installed, one
  // after the other, with nobody asked and nothing said in the chat: the owner finds them there. An id that is
  // installed, being built or waiting for approval is left alone. What could not be installed is in the activity
  // list and the log; the caller writes down that the attempt was made, so it is made once.
  const installStarterApps = async (apps: StarterApp[] = STARTER_APPS, root?: string) => {
    const out: Array<{ id: string; status: string; error?: string }> = [];
    for (const app of apps) {
      const info = readStarter(app, root);
      let result: any;
      if (!info.ok) result = { status: "failed", error: info.error };
      else if (
        db.latestVersion(app.id) ||
        appsForContext().some((a: any) => a.id === app.id) ||
        inflight.has(app.id) ||
        [...ctx.pending.values()].some((w: any) => w.spec?.id === app.id)
      )
        result = { status: "exists" };
      else {
        const { ok: _ok, ...starter } = info;
        const lang = langOf(entities);
        inflight.add(app.id);
        try {
          result = await oneAtATime(app.id, () =>
            process_(
              ctx,
              {
                kind: "create_app",
                app_id: app.id,
                text: "",
                name: info.names[lang] || Object.values(info.names).find(Boolean) || app.id,
                lang,
                region: regionOf(entities),
                surface: app.surface,
                size: info.size || undefined,
                dataTypes: "",
              },
              builder,
              // Beside the request, never in it: a request can be made from a body somebody sent.
              { starter },
            ),
          );
        } catch (e: any) {
          result = { status: "failed", error: String(e?.message || e) };
        } finally {
          inflight.delete(app.id);
        }
      }
      const name = result.spec?.title || app.id;
      if (result.status === "published") {
        pinAppWidget(result.spec); // a widget goes on the home board
        broadcast({ type: "version", app: app.id, version: result.spec.version });
        logActivity("build", tx("starter.installed", { name }));
      } else if (result.status !== "exists") {
        log.warn("build", `starter app ${app.id} was not installed: ${String(result.error || result.status).slice(0, 300)}`);
        logActivity("build", tx("starter.failed", { name, error: clipMsg(result.error || result.status, 160) }));
      }
      out.push({ id: app.id, status: result.status, ...(result.error ? { error: String(result.error) } : {}) });
    }
    return out;
  };

  // A build started straight through POST /requests (synchronous, no chat) is in the ledger too, so it
  // can be cancelled / amended like one the master started.
  const trackedRequest = async (body: any) => {
    if (body.kind !== "create_app" && body.kind !== "modify_app") return handleRequest(body);
    const id = body.app_id || slugify(body.name || shortTitle(body.text || ""));
    const build = builds.begin({
      id,
      kind: "app",
      name: body.name || db.appName(id) || id,
      text: body.text || "",
      watched: !body.unattended,
    });
    try {
      return await builds.run(build, () => handleRequest(body));
    } catch (e) {
      if (isCancelled(e)) return { status: "cancelled", app_id: id };
      throw e;
    } finally {
      builds.end(build);
    }
  };

  // A self-repair after a runtime error report is a build like any other: one per app at a time (it used to
  // run beside a normal build of the same app and race it — AUDIT.md B7), and in the ledger, so the owner
  // can see and cancel it.
  const healApp = async (report: any) => {
    const id = String(report.app_id);
    // A self-repair rewrites an installed app with nobody watching. The stand-in builder (no AGENT=1) would
    // write the starter template over it and publish that: without a real agent there is no repair.
    if (!useAgent) {
      logActivity("heal", tx("heal.noAgent", { app: id }));
      return { status: "no_agent", app: id };
    }
    if (inflight.has(id)) return { status: "busy", app: id };
    inflight.add(id);
    const name = db.appName(id) || id;
    const build = builds.begin({ id, kind: "app", name, text: `self-repair: ${String(report.error || "").slice(0, 200)}` });
    try {
      return await builds.run(build, () => oneAtATime(id, () => heal(ctx, report, builder)));
    } catch (e) {
      if (isCancelled(e)) return { status: "cancelled", app: id };
      throw e;
    } finally {
      inflight.delete(id);
      builds.end(build);
      runQueuedAmendments(build, id, name);
    }
  };

  // Stop a running build (app or service). The previous version is never touched: an app build only
  // installs at its commit point, a service build only swaps in after it finished. If this build had
  // ALREADY installed a version (cancel landed during its post-install auto-fix), say so and offer a revert.
  const cancelBuild = (id: any) => {
    const r = builds.cancel(id);
    // (status "noop", not "failed": the shell treats "failed" as "the running build died" and drops its card.)
    if (!r.ok) {
      broadcast({ type: "reply", text: tx("cancel.none", { id }) });
      return { tool: "cancel_build", status: "noop", id };
    }
    logActivity(r.kind === "service" ? "service" : "build", tx("cancel.log", { name: r.name }));
    sayDone(r.published ? tx("cancel.published", { name: r.name, version: r.published }) : tx("cancel.done", { name: r.name }));
    return { tool: "cancel_build", status: "cancelled", id, kind: r.kind, published: r.published };
  };
  // Add to a running build: folded into the working agent's current pass when it is still writing,
  // otherwise queued as a follow-up build that starts right after this one.
  const amendBuild = (id: any, text: any) => {
    const r = builds.amend(id, text);
    if (!r.ok) {
      broadcast({ type: "reply", text: r.status === "cancelled" ? tx("amend.cancelled", { id }) : tx("amend.none", { id }) });
      return { tool: "amend_build", status: "noop", id };
    }
    logActivity(
      r.kind === "service" ? "service" : "build",
      tx(r.status === "injected" ? "amend.log.injected" : "amend.log.queued", { name: r.name, text: clipMsg(text, 120) }),
    );
    if (r.status === "queued" && r.kind === "service") {
      // A service has no automatic follow-up path here: it is rebuilt by a modify_service once this one lands.
      const b = builds.find(id, "service");
      if (b) b.queued.length = 0;
      broadcast({ type: "reply", text: tx("amend.serviceLate", { name: r.name }) });
      return { tool: "amend_build", status: "noop", id };
    }
    broadcast({
      type: "reply",
      text:
        r.status === "injected"
          ? tx("amend.injected", { name: r.name, text: clipMsg(text, 140) })
          : tx("amend.queued", { name: r.name, text: clipMsg(text, 140) }),
    });
    return { tool: "amend_build", status: r.status, id, kind: r.kind };
  };
  // What the master is told about each running build (so it can pick cancel_build / amend_build).
  /** Builds that are finished and only wait for the owner to sign the approval card — for the master. */
  const awaitingForMaster = () =>
    [...ctx.pending.entries()].map(
      ([id, p]) =>
        `${p.kind === "service" ? "service " : ""}${p.spec?.id || p.svc?.id || "?"} — built, waiting for the owner to approve (request ${id})`,
    );
  const buildsForMaster = () =>
    builds
      .list()
      .map(
        (b: any) =>
          `${b.kind === "service" ? "service " : ""}${b.id} — running ${b.seconds}s, ${b.cancelled ? "being cancelled" : b.amendable ? "agent is writing code (amend_build is applied live)" : b.phase === "installed" ? "new version installed, post-install checks running (amend_build queues a follow-up)" : "checks/build running (amend_build queues a follow-up)"}`,
      );

  // The verdict is REPORTED IN CHAT (a persisted OS utterance + a live reply), in full: chat is where the
  // owner works. The activity feed keeps only a short trace.
  const reportReview = (v: any) => {
    const rec = reviewStore.set(v, db.latestVersion(v.app_id)?.version);
    logActivity(
      "review",
      !rec.ok
        ? tx("review.unviewable", { name: rec.name, error: rec.error })
        : rec.good
          ? tx("review.good", { name: rec.name })
          : tx("review.count", { name: rec.name, n: rec.issues.length }),
    );
    const text = reviewMessage(rec, langOf(entities));
    try {
      entities.commit({
        actor: "master",
        grants: ALL_GRANTS,
        ops: [{ kind: "create", type: "utterance", data: { role: "os", text, app_id: v.app_id, actions: [] } }],
      });
    } catch (e) {
      log.warn("build/flow", "entities.commit failed", e);
    }
    broadcast({ type: "reply", text });
  };
  const startReview = (id: any) => {
    logActivity("review", tx("review.start", { name: db.appName(id) || id }));
    review(id)
      .then(reportReview)
      .catch((e) =>
        reportReview({ ok: false, app_id: id, name: db.appName(id) || id, error: String((e && e.message) || e).slice(0, 160) }),
      );
    return { tool: "review_app", status: "reviewing", app_id: id };
  };
  return {
    handleRequest,
    appsForContext,
    buildingList,
    verifyAndReport,
    startBuild,
    trackedRequest,
    importApp,
    installStarterApps,
    healApp,
    cancelBuild,
    amendBuild,
    awaitingForMaster,
    buildsForMaster,
    startReview,
  };
};
