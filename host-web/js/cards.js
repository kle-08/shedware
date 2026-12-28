// Cards in the chat that ask the owner for something: an approval (signed by this device), a service, a connector, the secrets a service waits for, a file to look at.
// Part of the shell presentation; split out of app.js verbatim (AUDIT.md Phase 6).
import { t } from "./i18n.js";
import { OS } from "./kernel.js";
import { S } from "./state.js";
import { ORCH_URL, api, rePairDevice } from "./api.js";
import { sha256Hex } from "./app-host.js";
import { onSay, sysLine } from "./chat.js";
import { openDesignPreview } from "./design-pane.js";
import { $, el, toast } from "./dom.js";
import { blobUrl } from "./files-ui.js";
import { openAppById, taskCard } from "./tasks-ui.js";
import { openBrowser } from "./browser-pane.js";

export const actionCard = (title, bodyText) => {
  const wrap = el("div", "turn os");
  const card = el("div", "b card-action");
  card.append(el("div", "a-title", title));
  if (bodyText) card.append(el("div", "a-body", bodyText));
  wrap.append(card);
  $("#may-thread").append(wrap);
  $("#may-thread").scrollTop = $("#may-thread").scrollHeight;
  return card;
};

// Spell out WHAT each newly-gained sensitive capability actually grants — most importantly the
// exact net hosts — so the owner gives real consent, not a blind "allow network".
const grantDetail = (caps, added) => {
  const out = [];
  for (const name of added || []) {
    const c = caps?.[name];
    if (name === "net") {
      if (c?.open) out.push(t("grant.net.open") + (c?.daily_cap ? t("grant.percap", { n: c.daily_cap }) : ""));
      else
        out.push(
          t("grant.net", { hosts: (c?.hosts || []).join(", ") || t("grant.net.nohost") }) +
            (c?.daily_cap ? t("grant.percap", { n: c.daily_cap }) : ""),
        );
      if (c?.write) out.push(t("grant.net.write"));
      if (c?.background_write) out.push(t("grant.net.background"));
      if (c?.images === "any") out.push(t("grant.img.any"));
    } else if (name === "ai")
      out.push(t("grant.ai", { tier: c?.tier || "fast", cap: c?.daily_cap ? t("grant.ai.cap", { n: c.daily_cap }) : "" }));
    else if (name === "files")
      out.push(
        t("grant.files") +
          (c?.shared?.read?.length || c?.shared?.write?.length
            ? t("grant.files.shared", { list: [...(c.shared.read || []), ...(c.shared.write || [])].join(", ") })
            : ""),
      );
    else if (name === "data")
      out.push(t("grant.data", { read: (c?.read || []).join(", ") || "—", write: (c?.write || []).join(", ") || "—" }));
    else if (name === "storage") out.push(t("grant.storage"));
    else if (name === "notify") out.push(t("grant.notify"));
    else if (name === "canvas") out.push("🎞️ canvas");
    else if (name === "bucket")
      out.push(
        t("grant.bucket", { name: c?.name || "?" }) +
          (c?.read?.length || c?.write?.length
            ? t("grant.bucket.read", { list: (c.read || []).join(", ") || t("grant.bucket.all") }) +
              (c?.write?.length ? t("grant.bucket.write", { list: c.write.join(", ") }) : "")
            : t("grant.bucket.whole")),
      );
    else if (name === "location") out.push(t(c?.precise ? "grant.location.precise" : "grant.location"));
    else if (name === "schedule") out.push(t("grant.sched") + (c?.every ? t("grant.sched.every", { every: c.every }) : ""));
    else if (name === "connector")
      for (const g of [c, ...(Array.isArray(c?.also) ? c.also : [])])
        out.push(
          t("grant.conn", {
            name: g?.name || "?",
            tools: g?.allow?.tools?.length ? t("grant.conn.tools", { list: g.allow.tools.join(", ") }) : t("grant.conn.any"),
          }),
        );
    else out.push(name);
  }
  return out;
};

export const approvalCard = (res) => {
  // Dedup: a reconnect re-surfaces /pending, so skip if this request already has a card on screen.
  if (res.request_id != null && document.querySelector(`[data-req="${res.request_id}"]`)) return;
  const grants = grantDetail(res.caps, res.capsAdded);
  const card = actionCard(
    t("appr.title"),
    t("appr.body", { name: res.spec?.name?.[S.shell.lang] || res.spec?.name?.vi || res.spec?.id || "" }),
  );
  if (res.request_id != null) card.dataset.req = String(res.request_id);
  if (grants.length) {
    const ul = el("ul", "a-grants");
    for (const g of grants) ul.append(el("li", null, g));
    card.append(ul);
  } else card.append(el("div", "a-body", t("appr.none")));
  // A graphics app is not held by the same wall as other apps: the owner is told what it is before signing.
  if (res.spec?.tier === "graphics") card.append(el("div", "a-body", t("appr.graphics")));
  const row = el("div", "a-btns");
  const ok = el("button", "btn primary", t("common.approve"));
  const no = el("button", "btn destructive", t("common.reject"));
  ok.onclick = () => {
    card.remove();
    approve(res, "approve");
  };
  no.onclick = () => {
    card.remove();
    approve(res, "reject");
  };
  row.append(ok, no);
  card.append(row);
};

// Re-surface pending owner-approvals on boot: an app/service built while the owner was away (or before a
// reload) is still awaiting their device-signature. Without this the approval card (a one-shot live
// broadcast) was gone and the build was un-signable. Fetch + re-show the cards so the owner can approve.
export const surfacePending = async () => {
  try {
    const r = await api("/pending");
    for (const p of (r && r.pending) || []) (p.kind === "service" ? serviceApprovalCard : approvalCard)(p);
  } catch {
    /* the orchestrator is unreachable or refused: what is on screen stays as it is */
  }
  try {
    const r = await api("/tasks");
    for (const k of (r && r.tasks) || []) if (k.status === "proposed") taskCard(k, r.runCost);
  } catch {
    /* the orchestrator is unreachable or refused: what is on screen stays as it is */
  }
  try {
    const r = await api("/browser/agent", { op: "state" });
    // Every run: one that ended while the events were cut brings its card, if one is on screen, to its end.
    for (const run of (r && r.runs) || []) browseCard(run);
  } catch {
    /* the orchestrator is unreachable or refused: what is on screen stays as it is */
  }
};
// Reopen a specific draft by id — used by the persistent design card in chat (survives reload).
/** @type {any} */ (window).__openDesignById = async (id) => {
  try {
    const d = await api("/design/get", { id });
    if (d && d.ok) openDesignPreview(d);
  } catch {
    /* the orchestrator is unreachable or refused: what is on screen stays as it is */
  }
};

// Service approval: the owner approves the capability ENVELOPE (what the AI-built service can REACH
// — data types, secrets, outbound hosts), NOT its code. Each line is deterministically enforced by
// the orchestrator (data socket / vault injection / mediated net socket), so this one trust decision
// is enough — no code review. Signs the same request_id:bundleHash:decision as any approval.
export const serviceApprovalCard = (res) => {
  const e = res.envelope || {};
  const lines = [];
  const d = e.data || {};
  if (d.read?.length) lines.push(t("svc.read", { list: d.read.join(", ") }));
  if (d.write?.length) lines.push(t("svc.write", { list: d.write.join(", ") }));
  if (d.subscribe?.length) lines.push(t("svc.sub", { list: d.subscribe.join(", ") }));
  if (e.secrets?.length) lines.push(t("svc.secrets", { list: e.secrets.join(", ") }));
  if (e.net?.length) lines.push(t("svc.net", { list: e.net.join(", ") }));
  if (e.ws?.length) lines.push(t("svc.ws", { list: e.ws.join(", ") }));
  if (e.bucket) {
    if (e.bucket.read?.length) lines.push(t("svc.bucket.read", { name: e.bucket.name, list: e.bucket.read.join(", ") }));
    if (e.bucket.write?.length) lines.push(t("svc.bucket.write", { name: e.bucket.name, list: e.bucket.write.join(", ") }));
  }
  if (e.connector) lines.push(t("svc.conn", { name: e.connector }));
  if (e.config && Object.keys(e.config).length) lines.push(t("svc.config", { list: Object.keys(e.config).join(", ") }));
  const p = e.packages || {};
  if (p.direct?.length) lines.push(t("svc.npm", { list: p.direct.join(", ") }));
  if (p.indirect?.length) lines.push(t("svc.npm.more", { n: p.indirect.length, list: p.indirect.join(", ") }));
  if (p.system?.length) lines.push(t("svc.system", { list: p.system.join(", ") }));
  if (res.newPackages?.length) lines.push(t("svc.npm.new", { list: res.newPackages.join(", ") }));
  if (p.noScript?.length) lines.push(t("svc.npm.noscript", { list: p.noScript.join(", ") }));
  if (res.imageReplaced) lines.push(t("svc.image.replaced"));
  const intro = e.catalog
    ? t("svc.intro.catalog", { name: res.name || e.catalog, image: e.catalog })
    : t("svc.intro", { name: res.name || "" });
  const card = actionCard(t("svc.title"), intro);
  if (res.request_id != null) card.dataset.req = String(res.request_id); // taken back when a later build replaces it
  const ul = el("ul", "a-grants");
  if (lines.length) for (const l of lines) ul.append(el("li", null, l));
  else ul.append(el("li", null, t("svc.none")));
  card.append(ul);
  card.append(el("div", "a-body", t("svc.note")));
  const row = el("div", "a-btns");
  const ok = el("button", "btn primary", t("svc.ok"));
  const no = el("button", "btn destructive", t("common.reject"));
  ok.onclick = () => {
    card.remove();
    approve(res, "approve");
  };
  no.onclick = () => {
    card.remove();
    approve(res, "reject");
  };
  row.append(ok, no);
  card.append(row);
};

// The master proposes connecting an external service through its hosted MCP server. The card shows exactly
// what the owner is authorising — the host the OS will call, which tools apps may use, and the NAME of the
// secret it needs — and the device signs that record. Nothing runs on this machine; the token is typed later
// in the secrets form, never in chat.
export const connectorCard = (r) => {
  const rec = r.record || {};
  const card = actionCard(t(r.replaces ? "conn.title.update" : "conn.title.add"), t("conn.body", { id: rec.id }));
  const line = (k, v) => {
    const d = el("div", "a-body");
    d.append(el("b", "", k + ": "), document.createTextNode(v));
    card.append(d);
  };
  line(t("conn.host"), r.host || "?");
  line(t("conn.url"), rec.url || "?");
  line(t("conn.tools"), (rec.allow?.tools || []).length ? rec.allow.tools.join(", ") : t("conn.tools.any"));
  line(t("conn.keys"), (r.secrets || []).length ? t("conn.keys.later", { list: r.secrets.join(", ") }) : t("conn.keys.none"));
  card.append(el("div", "a-body muted", t("conn.note")));
  const row = el("div", "a-btns");
  const ok = el("button", "btn primary", t("conn.ok"));
  const no = el("button", "btn secondary", t("common.dismiss"));
  no.onclick = () => card.remove();
  ok.onclick = async () => {
    ok.disabled = true;
    try {
      const send = async () => api("/connector/register", { record: rec, signature: await OS.sign(`register-mcp:${r.hash}`) });
      let res = await send();
      if (!res.ok && /device signature/i.test(res.error || "")) {
        await rePairDevice(ORCH_URL);
        res = await send();
      }
      card.remove();
      if (res && res.ok)
        sysLine(t("conn.done", { id: res.id }) + t((res.missing || []).length ? "conn.done.missing" : "conn.trying"), "good");
      else sysLine(t("conn.fail", { err: (res && res.error) || "?" }), "error");
    } catch (e) {
      ok.disabled = false;
      sysLine(t("conn.fail", { err: String((e && e.message) || e) }), "error");
    }
  };
  row.append(ok, no);
  card.append(row);
};

// The master proposes a new list of tools apps may call on a connector that is already registered. The card
// shows the list as it is and as it will be; the device signs the record with the new list. Nothing else
// about the connector changes. Once it is stored, the shell says so to the assistant as the owner's next
// message, and the assistant goes on with what it was doing.
export const connectorToolsCard = (r) => {
  const card = actionCard(t("conn.tools.title"), t("conn.tools.body", { id: r.id }));
  const line = (k, v, cls) => {
    const d = el("div", "a-body" + (cls ? " " + cls : ""));
    d.append(el("b", "", k + ": "), document.createTextNode(v));
    card.append(d);
  };
  const names = (list) => (list.length ? list.join(", ") : t("conn.tools.any"));
  line(t("conn.tools.now"), names(r.before || []));
  line(t("conn.tools.after"), names(r.tools || []));
  if ((r.added || []).length) line(t("conn.tools.added"), r.added.join(", "));
  if ((r.removed || []).length) line(t("conn.tools.removed"), r.removed.join(", "));
  if ((r.unknown || []).length) line(t("conn.tools.unknown"), r.unknown.join(", "));
  card.append(el("div", "a-body muted", t((r.tools || []).length ? "conn.tools.note" : "conn.tools.note.any")));
  const row = el("div", "a-btns");
  const ok = el("button", "btn primary", t("conn.ok"));
  const no = el("button", "btn secondary", t("common.dismiss"));
  no.onclick = () => card.remove();
  ok.onclick = async () => {
    ok.disabled = true;
    try {
      const send = async () => api("/connector/tools", { id: r.id, tools: r.tools, signature: await OS.sign(`connector-tools:${r.hash}`) });
      let res = await send();
      if (!res.ok && /device signature/i.test(res.error || "")) {
        await rePairDevice(ORCH_URL);
        res = await send();
      }
      card.remove();
      // The assistant proposed this and is waiting for it: it is told at once, so the owner does not have to.
      if (res && res.ok) onSay(t("conn.tools.done", { id: res.id, list: (res.tools || []).join(", ") || t("conn.tools.any") }));
      else sysLine(t("conn.tools.fail", { err: (res && res.error) || "?" }), "error");
    } catch (e) {
      ok.disabled = false;
      sysLine(t("conn.tools.fail", { err: String((e && e.message) || e) }), "error");
    }
  };
  row.append(ok, no);
  card.append(row);
};

// A service is missing secrets / API keys. The owner types them HERE (never in chat): each value is
// device-signed and sent straight to the VM vault; the chat, the master and the service code never see
// it. The server only accepts names that service was approved to use, then restarts the service.
export const secretsCard = (r) => {
  const names = (r.names || []).filter(Boolean);
  if (!names.length) return;
  const card = actionCard(t(r.connector ? "sec.title.conn" : "sec.title.svc"), t("sec.body", { name: r.connector || r.service }));
  const inputs = names.map((name) => {
    const row = el("label", "secret-row");
    const inp = el("input", "secret-input");
    inp.type = "password";
    inp.autocomplete = "off";
    inp.spellcheck = false;
    inp.placeholder = t("sec.ph");
    row.append(el("span", "secret-name", name), inp);
    card.append(row);
    return { name, inp };
  });
  const row = el("div", "a-btns");
  const ok = el("button", "btn primary", t("keys.save"));
  const no = el("button", "btn secondary", t("common.later"));
  no.onclick = () => card.remove();
  ok.onclick = async () => {
    const filled = inputs.filter((x) => x.inp.value);
    if (!filled.length) return;
    ok.disabled = true;
    const saved = [],
      failed = [];
    for (const { name, inp } of filled) {
      try {
        const value = inp.value;
        const send = async () =>
          api("/secret/set", {
            name,
            value,
            signature: await OS.sign(`secret-set:${name}:${await sha256Hex(new TextEncoder().encode(value))}`),
          });
        let res = await send();
        if (!res.ok && /device signature/i.test(res.error || "")) {
          await rePairDevice(ORCH_URL);
          res = await send();
        }
        inp.value = "";
        (res && res.ok ? saved : failed).push(res && res.ok ? name : `${name} (${(res && res.error) || t("common.error.lc")})`);
      } catch (e) {
        failed.push(`${name} (${e})`);
      }
    }
    card.remove();
    if (saved.length) sysLine(t("sec.saved", { list: saved.join(", ") }) + t(r.connector ? "conn.trying" : "sec.restarting"), "good");
    if (failed.length) sysLine(t("sec.fail", { list: failed.join("; ") }), "error");
  };
  row.append(ok, no);
  card.append(row);
};

// The master "sends" a specific file by dropping a clickable card into the chat.
export const showFileCard = (f) => {
  if (!f || !f.id) return;
  const wrap = el("div", "turn os");
  const card = el("button", "b file-card");
  if (String(f.mime || "").startsWith("image/")) {
    const img = el("img", "file-card-thumb");
    img.src = blobUrl(f.id);
    img.alt = f.name || "";
    img.loading = "lazy";
    card.append(img);
  } else {
    card.append(el("div", "file-ic", "📄"));
  }
  card.append(el("div", "file-name", f.name || t("common.file")));
  card.onclick = () => window.open(blobUrl(f.id), "_blank");
  wrap.append(card);
  $("#may-thread").append(wrap);
  $("#may-thread").scrollTop = $("#may-thread").scrollHeight;
};

const postApproval = async (res, decision) => {
  const signature = await OS.sign(`${res.request_id}:${res.bundleHash}:${decision}`);
  return api("/approvals", { request_id: res.request_id, decision, signature, bundle_hash: res.bundleHash });
};

export const approve = async (res, decision) => {
  try {
    let r = await postApproval(res, decision);
    if (!r.ok && /device signature/i.test(r.error || "")) {
      await rePairDevice(ORCH_URL);
      r = await postApproval(res, decision);
    }
    sysLine(
      r.ok ? t(decision === "approve" ? "appr.done" : "appr.rejected") : t("appr.fail", { err: r.error || "" }),
      r.ok ? "good" : "error",
    );
  } catch (e) {
    sysLine(t("appr.fail", { err: e }), "error");
  }
};

// The assistant asks to use the web in its own browser (orchestrator browser/agent.ts). The card shows the task;
// Start is signed by this device, and nothing runs before it. While the task runs, the card follows it (the last
// step, a hand-over to the owner) from the "browse" events, and offers Watch and Stop.
const browseCards = new Map();
const LIVE = ["proposed", "running", "waiting_owner"];

/**
 * One step, as the card says it: what the assistant does (the tool) and on what. The orchestrator sends what it
 * acted on as data (an element's own name, a count, an address); the words around it are the shell's, in the
 * owner's language. A name, an address, keys or a command are shown as they are.
 */
const stepLine = (last) => {
  if (!last) return "";
  const key = `browse.step.${last.tool}`;
  const verb = t(key) === key ? last.tool : t(key);
  const d = last.detail || {};
  const what =
    d.name !== undefined
      ? `"${d.name}"`
      : d.x !== undefined
        ? t("browse.d.point", { x: d.x, y: d.y })
        : d.chars !== undefined
          ? t("browse.d.chars", { n: d.chars })
          : d.dir
            ? t(`browse.d.scroll.${d.dir}`, { n: d.n })
            : d.secs !== undefined
              ? t("browse.d.secs", { n: d.secs })
              : d.action
                ? t(`browse.d.${d.action}`)
                : d.filter
                  ? t(`browse.d.filter.${d.filter}`)
                  : String(d.url || d.keys || d.tab || d.command || d.file || "");
  return what ? `${verb}: ${what}` : verb;
};

/** A card's button: its press is sent to the orchestrator; a refusal is said in the chat. */
const browseOp = async (body, sign) => {
  try {
    const send = async () => api("/browser/agent", { ...body, ...(sign ? { signature: await OS.sign(sign) } : {}) });
    let r = await send();
    if (sign && !r.ok && /device signature/i.test(r.error || "")) {
      await rePairDevice(ORCH_URL);
      r = await send();
    }
    if (!r.ok) sysLine(t("browse.fail", { err: r.error || "?" }), "error");
    return r;
  } catch (e) {
    sysLine(t("browse.fail", { err: String((e && e.message) || e) }), "error");
    return null;
  }
};

/** Draw the card of a run, or bring the one on screen up to date. */
export const browseCard = (run) => {
  if (!run || !run.id) return;
  let rec = browseCards.get(run.id);
  if (!rec || !rec.card.isConnected) {
    if (!LIVE.includes(run.status)) return; // a run that ended while no card was on screen: the chat has its report
    const card = actionCard(t("browse.title"), run.task);
    card.classList.add("browse-card");
    card.dataset.browse = run.id;
    const note = el("div", "a-body muted", t("browse.note"));
    // Going on with an earlier task, in its folder.
    if (run.from) card.append(el("div", "a-body browse-from", t("browse.continues", { task: run.from })));
    const status = el("div", "a-body browse-status");
    const row = el("div", "a-btns");
    card.append(note, status, row);
    rec = { card, note, status, row, state: "" };
    browseCards.set(run.id, rec);
  }
  updateBrowseCard(rec, run);
};

const updateBrowseCard = (rec, run) => {
  const { note, status, row } = rec;
  // The buttons change only when the state does: a new step must not take a half-typed note away.
  const state = run.status;
  status.replaceChildren();
  if (state !== "proposed") {
    status.append(el("b", "", t(`browse.s.${state}`)));
    if (run.steps) status.append(document.createTextNode(` · ${t("browse.steps", { n: run.steps })}`));
    if (state === "waiting_owner" && run.reason) status.append(el("div", "browse-reason", run.reason));
    if (run.saved?.length) status.append(el("div", "browse-step", t("browse.saved", { list: run.saved.join(", ") })));
    else if (state === "running" && run.last) status.append(el("div", "browse-step", stepLine(run.last)));
  }
  if (rec.state === state) return;
  rec.state = state;
  note.hidden = state !== "proposed";
  row.replaceChildren();
  const btn = (label, cls, fn) => {
    const b = el("button", `btn ${cls}`, label);
    b.onclick = async () => {
      b.disabled = true;
      await fn();
      b.disabled = false;
    };
    row.append(b);
    return b;
  };
  if (state === "proposed") {
    btn(t("browse.start"), "primary", () => browseOp({ op: "decide", id: run.id, decision: "approve" }, `browse:${run.id}:approve`));
    btn(t("browse.dismiss"), "secondary", () => browseOp({ op: "decide", id: run.id, decision: "dismiss" }, `browse:${run.id}:dismiss`));
  } else if (state === "running") {
    btn(t("browse.watch"), "secondary", async () => openBrowser("master"));
    btn(t("browse.stop"), "destructive", () => browseOp({ op: "stop", id: run.id }));
  } else if (state === "waiting_owner") {
    const input = el("input", "browse-note-in");
    input.placeholder = t("browse.notePh");
    input.maxLength = 500;
    row.append(input);
    btn(t("browse.open"), "secondary", async () => openBrowser("master"));
    btn(t("browse.giveBack"), "primary", () => browseOp({ op: "give-back", id: run.id, note: input.value }));
    btn(t("browse.stop"), "destructive", () => browseOp({ op: "stop", id: run.id }));
  }
};
