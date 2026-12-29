// Settings (owned by the core; a skin can only theme it): memory, configuration, data browser, keys.
// Part of the shell presentation; split out of app.js verbatim (AUDIT.md Phase 6).
import { t, setLang } from "./i18n.js";
import { OS } from "./kernel.js";
import { S } from "./state.js";
import { api, isBadSignature, ORCH_URL, rePairDevice } from "./api.js";
import { sha256Hex } from "./app-host.js";
import { renderSkinList, shellId } from "./app.js";
import { $, el, toast } from "./dom.js";
import { renderNotify } from "./push-ui.js";
import { shellCommit } from "./shell-state.js";
import { renderTasks } from "./tasks-ui.js";
import { renderDevices } from "./devices-ui.js";
import { getLang } from "./lang.js";
import { dockOf } from "./chat-place.js";
import { lineIcon, IC } from "./icons.js";
import { trashRequest } from "./app-sheet.js";

// ---------- Settings (CORE-owned; a skin can only theme it) ----------
// One dialog, a section list on the left and the section on the right: MEMORY (what the OS learned about the
// owner), CONFIGURATION (language, theme, chat position, skins), DATA (every entity type, clean/restore) and
// KEYS (the vault, write-only). Rows are two-line — a title and what it means — never a clipped one-liner, and
// every destructive step asks in the OS's own confirm dialog, not the browser's.
export { lineIcon, IC };

/**
 * The OS's own confirm dialog (replaces window.confirm): resolves true on the action, false on cancel / Esc.
 * @param {{title:string, body?:string, ok?:string, danger?:boolean}} a
 * @returns {Promise<boolean>}
 */
export const askConfirm = ({ title, body, ok, danger = false }) =>
  new Promise((resolve) => {
    const ov = el("div", "modal-ov confirm-ov");
    const box = el("div", "modal-box confirm-box");
    box.setAttribute("role", "alertdialog");
    box.setAttribute("aria-modal", "true");
    box.append(el("div", "modal-h", title));
    if (body) box.append(el("div", "confirm-body", body));
    const row = el("div", "modal-row");
    const no = el("button", "modal-btn ghost", t("common.cancel"));
    no.type = "button";
    const yes = el("button", "modal-btn" + (danger ? " danger" : ""), ok || t("common.confirm"));
    yes.type = "button";
    yes.dataset.act = "confirm";
    const onKey = (e) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        done(false);
      }
    };
    const done = (v) => {
      document.removeEventListener("keydown", onKey, true);
      ov.remove();
      resolve(v);
    };
    no.onclick = () => done(false);
    yes.onclick = () => done(true);
    ov.addEventListener("click", (e) => {
      if (e.target === ov) done(false);
    });
    document.addEventListener("keydown", onKey, true);
    row.append(no, yes);
    box.append(row);
    ov.append(box);
    document.body.append(ov);
    yes.focus();
  });

/** A section's heading inside the dialog. */
export const setHead = (title, sub) => {
  const h = el("div", "set-head");
  h.append(el("h2", "set-title", title));
  if (sub) h.append(el("p", "set-sub", sub));
  return h;
};

/** A labelled group of rows: `{wrap, card}` — append rows to `card`. */
export const setGroup = (label, count) => {
  const wrap = el("section", "set-group");
  if (label) {
    const l = el("div", "set-label", label);
    if (count != null) l.append(el("span", "set-count", String(count)));
    wrap.append(l);
  }
  const card = el("div", "set-card");
  wrap.append(card);
  return { wrap, card };
};

/** One row: title + optional description on the left, a control / actions on the right. */
export const setRow = (title, desc, cls = "") => {
  const row = el("div", "set-row " + cls);
  const main = el("div", "set-row-main");
  const tt = el("div", "set-row-title", title);
  main.append(tt);
  if (desc) main.append(el("div", "set-row-desc", desc));
  const side = el("div", "set-row-side");
  row.append(main, side);
  return { row, main, side, title: tt };
};

/** A status pill with a dot: tone = ok | warn | idle. */
export const pill = (text, tone = "idle") => {
  const p = el("span", "pill " + tone);
  p.append(el("i", "pill-dot"), document.createTextNode(text));
  return p;
};

/** Small quiet chips (who uses it, who reads it) that wrap instead of clipping. */
const chips = (labels) => {
  const w = el("div", "chips");
  for (const l of labels) w.append(el("span", "chip", l));
  return w;
};

/** A segmented choice. `onChange(value)` fires on a new pick; `.dataset.value` holds the current one. */
export const segmented = (name, opts, value, onChange) => {
  const seg = el("div", "seg");
  seg.dataset.setting = name;
  seg.dataset.value = value;
  seg.setAttribute("role", "radiogroup");
  for (const [v, label] of opts) {
    const b = el("button", "seg-opt" + (v === value ? " on" : ""), label);
    b.type = "button";
    b.dataset.value = v;
    b.setAttribute("role", "radio");
    b.setAttribute("aria-checked", String(v === value));
    b.onclick = () => {
      if (seg.dataset.value === v) return;
      seg.dataset.value = v;
      for (const o of seg.children) {
        o.classList.toggle("on", o === b);
        o.setAttribute("aria-checked", String(o === b));
      }
      onChange?.(v);
    };
    seg.append(b);
  }
  return seg;
};

export const smallBtn = (label, cls = "") => {
  const b = el("button", "set-btn " + cls, label);
  b.type = "button";
  return b;
};

export const iconBtn = (d, title, cls = "") => {
  const b = el("button", "set-icon-btn " + cls);
  b.type = "button";
  b.title = title;
  b.setAttribute("aria-label", title);
  b.append(lineIcon(d));
  return b;
};

// Data (M3): the owner's cross-type view of all OS data. Apps are per-type lenses; this is the one surface that
// sees everything, flags ORPHANED data (a type no installed app reads — leftovers from a deleted app), and lets
// the owner clean (archive, reversible) or restore. Hard delete stays device-signed elsewhere.
const fmtData = (d) => {
  // A human summary of an entity's data: prefer title/name/text-ish fields, else compact JSON.
  for (const k of ["title", "name", "label", "text", "body", "summary", "desc"]) {
    const v = d && d[k];
    if (typeof v === "string" && v.trim()) return v.trim().slice(0, 220);
  }
  try {
    const s = JSON.stringify(d);
    return s.length > 220 ? s.slice(0, 217) + "…" : s;
  } catch {
    return "{…}";
  }
};

const renderDataBrowser = (container) => {
  const body = el("div", "set-body");
  const renderCatalog = async () => {
    container.replaceChildren(setHead(t("set.tab.data"), t("data.sub")), body);
    body.replaceChildren(el("div", "set-empty", "…"));
    let types = [];
    try {
      const r = await api("/data/catalog");
      if (r && r.ok) types = r.types || [];
    } catch {
      /* the orchestrator is unreachable or refused: what is on screen stays as it is */
    }
    body.replaceChildren();
    if (!types.length) {
      body.append(el("div", "set-empty", t("data.empty")));
      return;
    }
    const mine = types.filter((ty) => !ty.reserved),
      system = types.filter((ty) => ty.reserved);
    for (const [label, list] of [
      [t("data.group.apps"), mine],
      [t("data.group.system"), system],
    ]) {
      if (!list.length) continue;
      const g = setGroup(label, list.length);
      for (const ty of list) {
        const counts = `${ty.active} ${t("data.active")}` + (ty.archived ? ` · ${ty.archived} ${t("data.archived")}` : "");
        const r = setRow(ty.type, counts, "data-type-row");
        r.title.classList.add("mono");
        if (ty.orphan) r.title.append(pill(t("data.orphan"), "warn"));
        if (ty.readers.length) r.main.append(chips(ty.readers.map((a) => a.name)));
        else if (!ty.reserved) r.main.append(el("div", "set-row-desc faint", t("data.noreader"))); // the OS's own types are read by the OS
        // Clean / restore — only for non-system types (reserved = note/file/utterance/… are the OS's own).
        if (!ty.reserved) {
          if (ty.active) {
            const clean = smallBtn(t("data.clean"), "danger data-act");
            clean.onclick = async () => {
              if (
                !(await askConfirm({
                  title: `${t("data.clean")} “${ty.type}”?`,
                  body: t("data.confirm.clean"),
                  ok: t("data.clean"),
                  danger: true,
                }))
              )
                return;
              const res = await api("/data/manage", { action: "archive-type", type: ty.type });
              if (res && res.ok) {
                toast(t("data.clean"), `${ty.type}: ${res.count}`);
                renderCatalog();
              } else toast(t("common.error"), (res && res.error) || "?");
            };
            r.side.append(clean);
          }
          if (ty.archived) {
            const restore = smallBtn(t("data.restore"), "data-act");
            restore.onclick = async () => {
              const res = await api("/data/manage", { action: "restore-type", type: ty.type });
              if (res && res.ok) {
                toast(t("data.restore"), `${ty.type}: ${res.count}`);
                renderCatalog();
              } else toast(t("common.error"), (res && res.error) || "?");
            };
            r.side.append(restore);
          }
        }
        const open = iconBtn(IC.chevron, ty.type, "data-type-main");
        open.onclick = () => renderType(ty);
        r.side.append(open);
        r.main.classList.add("clickable");
        r.main.onclick = () => renderType(ty);
        g.card.append(r.row);
      }
      body.append(g.wrap);
    }
  };

  const renderType = async (ty) => {
    const back = el("button", "set-back data-back");
    back.type = "button";
    back.append(lineIcon(IC.back), document.createTextNode(t("data.back")));
    back.onclick = renderCatalog;
    const head = setHead(ty.type, "");
    head.querySelector(".set-title").classList.add("mono");
    container.replaceChildren(back, head, body);
    body.replaceChildren(el("div", "set-empty", "…"));
    let items = [];
    try {
      const r = await api("/data/list", { type: ty.type, status: "all" });
      if (r && r.ok) items = r.items || [];
    } catch {
      /* the orchestrator is unreachable or refused: what is on screen stays as it is */
    }
    body.replaceChildren();
    if (!items.length) {
      body.append(el("div", "set-empty", t("data.empty")));
      return;
    }
    const g = setGroup(null);
    for (const it of items) {
      const archived = it.status === "archived";
      const by = it.provenance && it.provenance.created_by;
      const r = setRow(fmtData(it.data), `${it.id}${by ? " · " + by : ""}`, "data-item" + (archived ? " archived" : ""));
      r.title.classList.add("clamp");
      r.main.querySelector(".set-row-desc").classList.add("mono");
      if (archived) r.side.append(pill(t("data.archived"), "idle"));
      if (!ty.reserved) {
        const act = archived ? smallBtn(t("data.restore"), "data-act") : iconBtn(IC.trash, t("data.clean"), "danger data-act");
        act.onclick = async () => {
          const res = await api("/data/manage", { action: archived ? "restore-item" : "archive-item", id: it.id });
          if (res && res.ok) renderType(ty);
          else toast(t("common.error"), (res && res.error) || "?");
        };
        r.side.append(act);
      }
      g.card.append(r.row);
    }
    body.append(g.wrap);
  };

  renderCatalog();
};

// Keys (the vault): every key NAME something declared, its status and who uses it. Write-only — the owner
// enters a new value or deletes one, each change device-signed; a value is never fetched or shown. Names the
// OS manages itself (generated passwords) are listed but locked; a leftover nothing reads can only be deleted.
const signedSecret = async (path, payload, message) => {
  const send = async () => api(path, { ...payload, signature: await OS.sign(message) });
  let res = await send();
  if (isBadSignature(res)) {
    await rePairDevice(ORCH_URL);
    res = await send();
  }
  return res;
};

const renderVault = async (container) => {
  const body = el("div", "set-body");
  container.replaceChildren(setHead(t("set.tab.keys"), t("keys.sub")), body);
  body.append(el("div", "set-empty", "…"));
  let items = [];
  try {
    const r = await api("/vault");
    if (r && r.ok) items = r.items || [];
  } catch {
    /* the orchestrator is unreachable or refused: what is on screen stays as it is */
  }
  body.replaceChildren();
  const fail = (e) =>
    toast(
      t("keys.err"),
      // This browser cannot sign: no WebCrypto here, or no Ed25519 in it. Told by what the browser has and the kind
      // of its error, not by the error's words (issue #140).
      !globalThis.crypto?.subtle || (e && e.name === "NotSupportedError")
        ? t("keys.nosign")
        : String((e && e.error) || (e && e.message) || e || "?"),
    );
  // A key the owner already holds, before anything asks for its name. The kernel's own dialog names it and signs.
  const newKey = () => {
    const wrap = el("div", "vault-new");
    const open = smallBtn(t("keys.new"));
    // (Not a <form>: a text and a password field in one look like a sign-in, and a browser offers to keep the key.)
    const form = el("div", "vault-form vault-new-form");
    form.hidden = true;
    const field = (ph, type) => {
      const inp = el("input", "secret-input");
      inp.type = type;
      inp.autocomplete = "off";
      inp.spellcheck = false;
      inp.placeholder = ph;
      inp.setAttribute("aria-label", ph);
      return inp;
    };
    const name = field(t("keys.new.name"), "text");
    name.autocapitalize = "off";
    const value = field(t("keys.ph"), "password");
    const save = smallBtn(t("keys.save"), "primary");
    const cancel = smallBtn(t("keys.cancel"));
    form.append(name, value, save, cancel);
    open.onclick = () => {
      form.hidden = !form.hidden;
      if (!form.hidden) name.focus();
    };
    cancel.onclick = () => {
      name.value = value.value = "";
      form.hidden = true;
    };
    save.onclick = async () => {
      const asked = { name: name.value.trim(), value: value.value, new: true };
      if (!asked.name || !asked.value) return;
      save.disabled = true;
      try {
        const message = `secret-new:${asked.name}:${await sha256Hex(new TextEncoder().encode(asked.value))}`;
        const signature = await OS.confirm(t("keys.new.confirm", { name: asked.name }), t("keys.new.body"), message);
        if (!signature) return;
        let res = await api("/secret/set", { ...asked, signature });
        if (isBadSignature(res)) {
          await rePairDevice(ORCH_URL);
          res = await api("/secret/set", { ...asked, signature: await OS.sign(message) }); // (confirmed just now)
        }
        if (res && res.ok) {
          toast(t("keys.saved"), asked.name);
          renderVault(container);
        } else fail(res);
      } catch (err) {
        fail(err);
      } finally {
        save.disabled = false;
      }
    };
    for (const inp of [name, value])
      inp.addEventListener("keydown", (e) => {
        if (e.key !== "Enter") return;
        e.preventDefault(); // or the same press goes on to the dialog's own button, and confirms it unread
        if (!e.repeat) save.click();
      });
    wrap.append(open, form);
    return wrap;
  };
  body.append(newKey());
  if (!items.length) {
    body.append(el("div", "set-empty", t("keys.empty")));
    return;
  }
  const keyRow = (it) => {
    const users = (it.users || []).map((u) => `${t("keys.kind." + u.kind)} ${u.name || u.id}`);
    const r = setRow(it.name, "", "vault-row");
    r.row.dataset.key = it.name;
    r.title.classList.add("mono");
    if (it.locked !== "unused")
      r.title.append(
        it.set ? pill(t("keys.set"), "ok data-badge") : it.required ? pill(t("keys.missing"), "warn") : pill(t("keys.optional"), "idle"),
      );
    if (it.locked && it.locked !== "unused")
      r.title.append(pill(t("keys.lock." + it.locked), "idle")); // "unused" is its group
    else if (it.refreshed) r.title.append(pill(t("keys.lock.oauth"), "idle"));
    r.main.append(users.length ? chips(users) : el("div", "set-row-desc faint", t("keys.nouser")));
    r.side.classList.add("data-type-acts");
    const delBtn = () => {
      const del = iconBtn(IC.trash, t("keys.delete"), "danger data-act");
      del.onclick = async () => {
        if (
          !(await askConfirm({
            title: `${t("keys.delete")} “${it.name}”?`,
            body: t("keys.confirm.delete"),
            ok: t("keys.delete"),
            danger: true,
          }))
        )
          return;
        try {
          const res = await signedSecret("/secret/delete", { name: it.name }, `secret-delete:${it.name}`);
          if (res && res.ok) {
            toast(t("keys.deleted"), it.name);
            renderVault(container);
          } else fail(res);
        } catch (e) {
          fail(e);
        }
      };
      return del;
    };
    if (it.locked === "unused") r.side.append(delBtn());
    if (!it.locked) {
      const edit = smallBtn(t(it.set ? "keys.replace" : "keys.enter"), "data-act");
      r.side.append(edit);
      const form = el("div", "vault-form");
      form.hidden = true;
      const inp = el("input", "secret-input");
      inp.type = "password";
      inp.autocomplete = "off";
      inp.spellcheck = false;
      inp.placeholder = t("keys.ph");
      const save = smallBtn(t("keys.save"), "primary");
      const cancel = smallBtn(t("keys.cancel"));
      form.append(inp, save, cancel);
      edit.onclick = () => {
        form.hidden = !form.hidden;
        if (!form.hidden) inp.focus();
      };
      cancel.onclick = () => {
        inp.value = "";
        form.hidden = true;
      };
      save.onclick = async () => {
        const value = inp.value;
        if (!value) return;
        save.disabled = true;
        try {
          const res = await signedSecret(
            "/secret/set",
            { name: it.name, value },
            `secret-set:${it.name}:${await sha256Hex(new TextEncoder().encode(value))}`,
          );
          inp.value = "";
          if (res && res.ok) {
            toast(t("keys.saved"), it.name);
            renderVault(container);
          } else {
            save.disabled = false;
            fail(res);
          }
        } catch (e) {
          inp.value = "";
          save.disabled = false;
          fail(e);
        }
      };
      inp.addEventListener("keydown", (e) => {
        if (e.key === "Enter") save.click();
      });
      if (it.set && !it.name.startsWith("r2.")) r.side.append(delBtn());
      r.row.append(form);
    }
    return r.row;
  };
  const missing = items.filter((it) => it.required && !it.set);
  const unused = items.filter((it) => it.locked === "unused");
  // Every network host of every app COULD take a key, and most never will: those optional, unset names sit
  // in a folded section so the list stays the keys that exist or are needed.
  const optional = items.filter((it) => !it.set && !it.required && !it.locked);
  const inUse = items.filter((it) => it.set && it.locked !== "unused");
  for (const [label, list] of [
    [t("keys.group.missing"), missing],
    [t("keys.group.set"), inUse],
    [t("keys.group.unused"), unused],
  ]) {
    if (!list.length) continue;
    const g = setGroup(label, list.length);
    for (const it of list) g.card.append(keyRow(it));
    body.append(g.wrap);
  }
  if (optional.length) {
    const more = document.createElement("details");
    more.className = "vault-more";
    const sum = el("summary", "vault-more-h set-label", t("keys.more"));
    sum.append(el("span", "set-count", String(optional.length)));
    const card = el("div", "set-card");
    for (const it of optional) card.append(keyRow(it));
    more.append(sum, card);
    if (optional.length === items.length) more.open = true;
    body.append(more);
  }
};

// Trash: the apps deleted in the last 30 days, which still hold what they kept (private files, storage, context).
// Each can be brought back, or deleted for good now; both are signed by this device on the owner's confirmation
// (the kernel's dialog), over a message of their own (restore:<entry>, delete-for-good:<entry>). Issue #160.
const renderTrash = async (container) => {
  const body = el("div", "set-body");
  container.replaceChildren(setHead(t("set.tab.trash"), t("trash.sub")), body);
  let apps = [];
  try {
    const r = await api("/trash", {});
    apps = (r && r.apps) || [];
  } catch (e) {
    body.append(el("div", "set-empty", t("trash.fail", { err: e })));
    return;
  }
  if (!apps.length) {
    body.append(el("div", "set-empty", t("trash.none")));
    return;
  }
  const g = setGroup(t("trash.group"), apps.length);
  const act = async (path, app, message, title, text, danger, done) => {
    const sig = await OS.confirm(title, text, message, danger);
    if (!sig) return; // cancelled
    try {
      const r = await trashRequest(path, app.entry, message, sig);
      if (r && r.ok) toast(done, app.name || app.id);
      else toast(t("trash.fail", { err: (r && r.error) || "" }));
    } catch (e) {
      toast(t("trash.fail", { err: e }));
    }
    renderTrash(container);
  };
  for (const app of apps) {
    const name = app.name || app.id;
    const kept = new Date(Date.parse(app.deletedAt) + 30 * 86400000).toLocaleDateString(getLang());
    const r = setRow(name, t("trash.row", { id: app.id, until: kept }), "trash-row");
    r.row.dataset.app = app.id;
    r.row.dataset.entry = app.entry;
    r.side.classList.add("data-type-acts");
    const back = smallBtn(t("trash.restore"), "data-act");
    back.onclick = () =>
      act(
        "/trash/restore",
        app,
        `restore:${app.entry}`,
        t("trash.restore.title", { name }),
        t("trash.restore.body"),
        false,
        t("trash.restored.toast"),
      );
    const gone = iconBtn(IC.trash, t("trash.purge"), "danger data-act");
    gone.onclick = () =>
      act(
        "/trash/purge",
        app,
        `delete-for-good:${app.entry}`,
        t("trash.purge.title", { name }),
        t("trash.purge.body"),
        true,
        t("trash.purged.toast"),
      );
    r.side.append(back, gone);
    g.card.append(r.row);
  }
  body.append(g.wrap);
};

const renderMemory = async (container) => {
  const body = el("div", "set-body");
  container.replaceChildren(setHead(t("set.tab.mem"), t("set.mem.sub")), body);
  let facts = [];
  try {
    const r = await api("/memory");
    if (r && r.ok) facts = r.facts || [];
  } catch {
    /* the orchestrator is unreachable or refused: what is on screen stays as it is */
  }
  const add = el("form", "mem-add");
  const addInp = el("input", "set-input");
  addInp.placeholder = t("set.mem.add");
  addInp.spellcheck = false;
  const addBtn = smallBtn(t("set.mem.addbtn"), "primary");
  addBtn.type = "submit";
  add.append(addInp, addBtn);
  const listWrap = el("div");
  const grow = (ta) => {
    ta.style.height = "auto";
    ta.style.height = ta.scrollHeight + "px";
  };
  const draw = () => {
    listWrap.replaceChildren();
    if (!facts.length) {
      listWrap.append(el("div", "set-empty", t("set.mem.empty")));
      return;
    }
    const g = setGroup(t("set.mem.group"), facts.length);
    for (const f of facts) {
      const row = el("div", "set-row mem-row");
      const main = el("div", "set-row-main");
      const ta = el("textarea", "mem-text");
      ta.value = f.text;
      ta.rows = 1;
      ta.spellcheck = false;
      const save = async () => {
        const v = ta.value.trim();
        if (!v || v === f.text) {
          ta.value = f.text;
          grow(ta);
          return;
        }
        const res = await api("/memory", { ops: [{ op: "update", id: f.id, text: v, topic: f.topic }] });
        if (res && res.ok) {
          facts = res.facts;
          draw();
          toast(t("set.mem.updated"));
        }
      };
      ta.addEventListener("input", () => grow(ta));
      ta.addEventListener("blur", save);
      ta.addEventListener("keydown", (e) => {
        if (e.key === "Enter" && !e.shiftKey) {
          e.preventDefault();
          ta.blur();
        }
      });
      main.append(
        el("span", "chip mem-topic", f.topic && f.topic !== "chung" && f.topic !== "general" ? f.topic : t("mem.topic.general")),
        ta,
      ); // "chung" is the stored id of the default topic (data); it is shown through mem.topic.general
      const side = el("div", "set-row-side");
      const del = iconBtn(IC.trash, t("set.mem.del"), "danger mem-del");
      del.onclick = async () => {
        const res = await api("/memory", { ops: [{ op: "remove", id: f.id }] });
        if (res && res.ok) {
          facts = res.facts;
          draw();
          toast(t("set.mem.removed"));
        }
      };
      side.append(del);
      row.append(main, side);
      g.card.append(row);
      requestAnimationFrame(() => grow(ta));
    }
    listWrap.append(g.wrap);
  };
  add.addEventListener("submit", async (e) => {
    e.preventDefault();
    const v = addInp.value.trim();
    if (!v) return;
    const res = await api("/memory", { ops: [{ op: "add", text: v, topic: "chung" }] }); // stored id of the default topic (data sent to the server), never shown as-is
    if (res && res.ok) {
      facts = res.facts;
      addInp.value = "";
      draw();
      toast(t("set.mem.saved"));
    }
  });
  body.append(add, listWrap);
  draw();
};

// Configuration is STAGED: picks change nothing until Apply (which reloads the shell), so a bar appears at the
// bottom only while something differs from what is saved.
const renderConfig = (container, close) => {
  const body = el("div", "set-body");
  const now = {
    lang: S.shell.lang || getLang(),
    theme: S.shell.theme || "dark",
    // The place the chat is shown in; while it is hidden, the one it returns to.
    dock: dockOf(S.shell.dock === "hidden" ? S.shell.dockShown : S.shell.dock),
    motion: S.shell.motion === "on" || S.shell.motion === "reduced" ? S.shell.motion : "system",
    region: S.shell.region && typeof S.shell.region === "object" ? S.shell.region : {},
  };
  const want = { ...now, region: { ...now.region } };
  const foot = el("div", "set-foot");
  foot.hidden = true;
  const dirty = () => Object.keys(now).filter((k) => JSON.stringify(want[k]) !== JSON.stringify(now[k]));
  const sync = () => {
    foot.hidden = !dirty().length;
  };
  const g = setGroup(t("set.group.general"));
  const choice = (key, title, desc, opts) => {
    const r = setRow(title, desc);
    r.side.append(
      segmented(key, opts, now[key], (v) => {
        want[key] = v;
        sync();
      }),
    );
    g.card.append(r.row);
  };
  choice("lang", t("set.lang"), t("set.lang.desc"), [
    // i18n-ok-begin: each language is listed under its own name, whatever the UI language
    ["vi", "Tiếng Việt"], // lang-ok: the list of languages the owner picks from
    // i18n-ok-end
    ["en", "English"],
  ]);
  choice("theme", t("set.theme"), t("set.theme.desc"), [
    ["dark", t("set.theme.dark")],
    ["light", t("set.theme.light")],
  ]);
  // Where the chat panel sits. Hiding it is the panel's own button, so "hidden" keeps the side it returns to.
  choice("dock", t("set.dock"), t("set.dock.desc"), [
    ["right", t("set.dock.right")],
    ["left", t("set.dock.left")],
    ["bottom", t("set.dock.bottom")],
    ["float", t("set.dock.float")],
  ]);
  // Movement in the OS and its apps: follow the system, or decide here (js/motion.js).
  choice("motion", t("set.motion"), t("set.motion.desc"), [
    ["system", t("set.motion.system")],
    ["on", t("set.motion.on")],
    ["reduced", t("set.motion.reduced")],
  ]);
  // Region: where the owner is, as the browser said the first time (js/region.js); apps use it for money,
  // dates and time. A field left empty is left to each app.
  const rg = setGroup(t("set.region"));
  const regionField = (key, title, desc, placeholder, fix) => {
    const r = setRow(title, desc);
    const inp = el("input", "set-input");
    inp.value = now.region[key] || "";
    inp.placeholder = placeholder;
    inp.dataset.region = key;
    inp.oninput = () => {
      want.region = { ...want.region, [key]: fix(inp.value), from: "owner" };
      sync();
    };
    r.side.append(inp);
    rg.card.append(r.row);
  };
  regionField("country", t("set.region.country"), t("set.region.country.desc"), "US", (v) => v.trim().toUpperCase().slice(0, 2));
  regionField("currency", t("set.region.currency"), t("set.region.currency.desc"), "USD", (v) => v.trim().toUpperCase().slice(0, 3));
  regionField("timeZone", t("set.region.tz"), t("set.region.tz.desc"), "America/New_York", (v) => v.trim().slice(0, 64));
  // Pictures: which image model makes them (docs/graphics.md). Saved at once, on its own: it is the
  // orchestrator's setting, not part of the shell's look that "Apply" commits.
  const pg = setGroup(t("set.pictures"));
  // Which image model makes the pictures: the provider, its model (the account's own list is offered), and for
  // OpenAI the quality. Each change is saved at once.
  const pm = setRow(t("set.pictures.model"), t("set.pictures.loading"));
  pm.row.dataset.row = "picture-model";
  const pick = (name, values) => {
    const sel = el("select", "set-input");
    sel.dataset.pick = name;
    for (const [value, label] of values) {
      const o = el("option", "", label);
      o.value = value;
      sel.append(o);
    }
    sel.disabled = true;
    return sel;
  };
  const pProvider = pick("provider", [
    ["gemini", "Gemini"],
    ["openai", "OpenAI"],
  ]);
  const pModel = pick("model", []);
  const pQuality = pick("quality", [
    ["low", t("set.pictures.q.low")],
    ["medium", t("set.pictures.q.medium")],
    ["high", t("set.pictures.q.high")],
  ]);
  pm.side.append(pProvider, pModel, pQuality);
  pg.card.append(pm.row);
  const savePictures = async (change) => {
    try {
      const r = await api("/settings/pictures", change);
      if (r && r.ok) {
        toast(t("set.applied"));
        showPictures(r);
      } else toast(t("common.savefail"), (r && r.error) || "?");
    } catch (e) {
      toast(t("common.savefail"), String((e && e.message) || e));
    }
  };
  /** The model list: the chosen one at once, then the provider's own list when it answers. */
  const showModels = (p) => {
    const fill = (models) => {
      pModel.replaceChildren();
      for (const id of [...new Set([p.model, ...models])]) {
        const o = el("option", "", id);
        o.value = id;
        pModel.append(o);
      }
      pModel.value = p.model;
    };
    fill([]);
    api("/settings/picture-models")
      .then((r) => r && r.ok && r.provider === p.provider && fill(r.models || []))
      .catch(() => {});
  };
  const showPictures = (p) => {
    const desc = pm.main.querySelector(".set-row-desc");
    if (!p || !p.ok) {
      if (desc) desc.textContent = t("set.pictures.unavailable");
      return;
    }
    if (desc) desc.textContent = t(p.provider === "openai" ? "set.pictures.model.openai" : "set.pictures.model.gemini");
    pm.side.querySelector(".pill")?.remove();
    pm.side.prepend(p.keySet ? pill(t("keys.set"), "ok") : pill(t("set.pictures.nokey"), "warn"));
    pProvider.value = p.provider;
    pQuality.value = p.quality;
    pQuality.hidden = p.provider !== "openai";
    for (const sel of [pProvider, pModel, pQuality]) sel.disabled = false;
    pProvider.onchange = () => savePictures({ provider: pProvider.value });
    pModel.onchange = () => savePictures({ model: pModel.value });
    pQuality.onchange = () => savePictures({ quality: pQuality.value });
    showModels(p);
  };
  api("/settings/pictures")
    .then(showPictures)
    .catch(() => showPictures(null));
  // Skins: the way to the picker, the one place to switch skin or go back to the original.
  const sg = setGroup(t("set.skins"));
  const sr = setRow(t("skins.choose.title"), t("skins.choose.desc"));
  sr.row.dataset.row = "skins";
  const openPicker = smallBtn(t("skins.choose"));
  // Over Settings, which stays open under it: changes chosen here and not applied yet are not lost by a look at the
  // skins. Picking one closes both (the review opens).
  openPicker.onclick = () => openSkinPicker(close);
  sr.side.append(openPicker);
  sg.card.append(sr.row);
  const apply = el("button", "modal-btn", t("common.apply"));
  apply.type = "button";
  apply.dataset.act = "apply";
  const undo = el("button", "modal-btn ghost", t("common.undo"));
  undo.type = "button";
  undo.onclick = () => renderConfig(container, close);
  apply.onclick = async () => {
    const patch = Object.fromEntries(dirty().map((k) => [k, want[k]]));
    if (!Object.keys(patch).length) return;
    // A custom palette holds in both modes, so the switch would seem to do nothing under one. It is cleared with
    // the mode, as the assistant's own switch clears it (set_theme without colours, issue #209).
    if ("theme" in patch) patch.palette = null;
    apply.disabled = true;
    apply.textContent = "…";
    try {
      await shellCommit([{ kind: "patch", id: shellId(), patch }]);
      Object.assign(S.shell, patch);
      setLang(S.shell.lang);
      toast(t("set.applied"));
      location.reload();
    } catch (e) {
      apply.disabled = false;
      apply.textContent = t("common.apply");
      toast(t("common.error"), String((e && e.message) || e));
    }
  };
  foot.append(el("span", "set-foot-msg", t("set.pending")), undo, apply);
  body.append(g.wrap, rg.wrap, pg.wrap, sg.wrap);
  container.replaceChildren(setHead(t("set.tab.cfg"), t("set.cfg.sub")), body, foot);
};

/**
 * The skins there are, to pick one from: a row of small pictures that slides sideways. Owned by the core, like
 * Settings: a skin can only theme it. Picking one closes it and opens the review (app.js renderSkinList).
 * @param {() => void} [onPick] also called when a skin is picked (Settings closes itself with it)
 */
export const openSkinPicker = (onPick) => {
  const ov = el("div", "modal-ov");
  const box = el("div", "modal-box skin-picker");
  box.setAttribute("role", "dialog");
  box.setAttribute("aria-modal", "true");
  box.setAttribute("aria-label", t("skins.picker.title"));
  const onKey = (e) => {
    if (e.key === "Escape" && !document.querySelector(".confirm-ov")) close();
  };
  const close = () => {
    document.removeEventListener("keydown", onKey);
    ov.remove();
  };
  const head = el("div", "skin-picker-head");
  const x = iconBtn(IC.close, t("common.close"));
  x.onclick = close;
  head.append(el("div", "skin-picker-h", t("skins.picker.title")), x);
  const strip = el("div", "skins-grid skin-strip");
  renderSkinList(strip, () => {
    close();
    onPick?.();
  });
  box.append(head, strip, el("div", "skin-picker-hint", t("skins.picker.hint")));
  ov.append(box);
  ov.addEventListener("click", (e) => {
    if (e.target === ov) close();
  });
  document.addEventListener("keydown", onKey);
  document.body.append(ov);
};

/** @param {string} [section] the section to open on */
export const openSettings = (section = "mem") => {
  const ov = el("div", "modal-ov");
  const box = el("div", "modal-box settings-box");
  box.setAttribute("role", "dialog");
  box.setAttribute("aria-modal", "true");
  box.setAttribute("aria-label", t("set.title"));
  const onKey = (e) => {
    if (e.key === "Escape" && !document.querySelector(".confirm-ov, .skin-picker")) close();
  };
  const close = () => {
    document.removeEventListener("keydown", onKey);
    ov.remove();
  };
  const nav = el("nav", "settings-nav settings-tabs");
  nav.append(el("div", "settings-nav-h", t("set.title")));
  const main = el("div", "settings-main");
  const x = iconBtn(IC.close, t("common.close"), "settings-close");
  x.onclick = close;
  const SECTIONS = [
    ["mem", t("set.tab.mem"), IC.memory, (pane) => renderMemory(pane)],
    ["cfg", t("set.tab.cfg"), IC.config, (pane) => renderConfig(pane, close)],
    ["data", t("set.tab.data"), IC.data, (pane) => renderDataBrowser(pane)],
    ["keys", t("set.tab.keys"), IC.keys, (pane) => renderVault(pane)],
    ["notify", t("set.tab.notify"), IC.bell, (pane) => renderNotify(pane)],
    ["tasks", t("set.tab.tasks"), IC.redo, (pane) => renderTasks(pane)],
    ["devices", t("set.tab.devices"), IC.keys, (pane) => renderDevices(pane)],
    ["trash", t("set.tab.trash"), IC.trash, (pane) => renderTrash(pane)],
  ];
  const tabs = new Map();
  const show = (id) => {
    for (const [k, { tab, pane, render }] of tabs) {
      const on = k === id;
      pane.hidden = !on;
      tab.classList.toggle("active", on);
      tab.setAttribute("aria-selected", String(on));
      if (on) render(pane); // always fresh: status changes as things get installed / edited elsewhere
    }
  };
  for (const [id, label, icon, render] of SECTIONS) {
    const tab = el("button", "settings-tab");
    tab.type = "button";
    tab.dataset.tab = id;
    tab.setAttribute("role", "tab");
    tab.append(lineIcon(/** @type {string} */ (icon)), el("span", null, label));
    const pane = el("div", "settings-pane");
    pane.hidden = true;
    pane.dataset.pane = id;
    tab.onclick = () => show(id);
    tabs.set(id, { tab, pane, render });
    nav.append(tab);
    main.append(pane);
  }
  main.append(x);
  box.append(nav, main);
  ov.append(box);
  ov.addEventListener("click", (e) => {
    if (e.target === ov) close();
  });
  document.addEventListener("keydown", onKey);
  document.body.append(ov);
  show(section);
};

/**
 * Ask for one line of text in the OS's own dialog. Resolves the trimmed text, or null on cancel / Esc / empty.
 * @param {{title:string, value?:string, placeholder?:string, ok?:string}} a
 * @returns {Promise<string|null>}
 */
export const askText = ({ title, value = "", placeholder = "", ok }) =>
  new Promise((resolve) => {
    const ov = el("div", "modal-ov confirm-ov");
    const box = el("form", "modal-box confirm-box");
    box.setAttribute("role", "dialog");
    box.setAttribute("aria-modal", "true");
    const inp = el("input", "set-input ask-input");
    inp.value = value;
    inp.placeholder = placeholder;
    inp.spellcheck = false;
    inp.maxLength = 40;
    const row = el("div", "modal-row");
    const no = el("button", "modal-btn ghost", t("common.cancel"));
    no.type = "button";
    const yes = el("button", "modal-btn", ok || t("common.confirm"));
    yes.type = "submit";
    yes.dataset.act = "confirm";
    const onKey = (e) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        done(null);
      }
    };
    const done = (v) => {
      document.removeEventListener("keydown", onKey, true);
      ov.remove();
      resolve(v);
    };
    no.onclick = () => done(null);
    box.addEventListener("submit", (e) => {
      e.preventDefault();
      done(inp.value.trim() || null);
    });
    ov.addEventListener("click", (e) => {
      if (e.target === ov) done(null);
    });
    document.addEventListener("keydown", onKey, true);
    row.append(no, yes);
    box.append(el("div", "modal-h", title), inp, row);
    ov.append(box);
    document.body.append(ov);
    inp.focus();
    inp.select();
  });
