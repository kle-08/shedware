// Small DOM helpers, the toast, and the safe markdown renderer for chat bubbles (builds nodes, never innerHTML).
// Part of the shell presentation; split out of app.js verbatim (AUDIT.md Phase 6).
import { t, getLang } from "./i18n.js";
import { S } from "./state.js";

export const $ = (s) => document.querySelector(s);

S.shell = { active: "Trang chủ", dock: "right", theme: "dark", background: "aurora", lang: getLang() }; // i18n-ok: the seeded home workspace's NAME (server data, used as a key), not a label

// ---------- small DOM helpers ----------
export const el = (tag, cls, text) => {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text != null) n.textContent = text;
  return n;
};

/**
 * A place that has nothing to show yet, or cannot show it: what is happening, in the middle of the place, with
 * what the owner can do about it. Three kinds: "loading" (a turning ring), "error", "empty".
 * @param {{kind?: "loading"|"error"|"empty", title: string, body?: string, detail?: string,
 *          actions?: Array<{label: string, primary?: boolean, onClick: () => void}>}} o
 * @returns {HTMLElement}
 */
export const stateView = ({ kind = "empty", title, body = "", detail = "", actions = [] }) => {
  const box = el("div", "state state-" + kind);
  box.setAttribute("role", kind === "error" ? "alert" : "status");
  box.append(el("div", "state-ic"));
  box.append(el("div", "state-title", title));
  if (body) box.append(el("div", "state-body", body));
  // The reason as the machine gave it: small, selectable, for a report. Never the only thing said.
  if (detail) box.append(el("div", "state-detail", String(detail).slice(0, 600)));
  if (actions.length) {
    const row = el("div", "state-acts");
    for (const a of actions) {
      const b = el("button", "modal-btn" + (a.primary ? "" : " ghost"), a.label);
      b.type = "button";
      b.onclick = a.onClick;
      row.append(b);
    }
    box.append(row);
  }
  return box;
};

export const toast = (title, body) => {
  const t = el("div", "toast", body ? `${title} — ${body}` : title);
  $("#toasts").append(t);
  setTimeout(() => t.remove(), 4000);
};

/**
 * Put text on the clipboard. The async clipboard API only exists on a secure page (https / localhost); a
 * phone on http://<LAN address> has none, so fall back to selecting a hidden field and the old copy command.
 * @param {string} text
 * @returns {Promise<boolean>} whether it was copied
 */
export const copyText = async (text) => {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    /* best effort: the browser may refuse this, and nothing depends on it */
  }
  const back = /** @type {HTMLElement} */ (document.activeElement);
  const ta = el("textarea");
  ta.value = text;
  ta.setAttribute("readonly", "");
  ta.style.cssText = "position:fixed;top:0;left:0;width:1px;height:1px;opacity:0";
  document.body.append(ta);
  ta.select();
  let ok = false;
  try {
    ok = document.execCommand("copy");
  } catch {
    /* best effort: the browser may refuse this, and nothing depends on it */
  }
  ta.remove();
  try {
    back && back.focus && back.focus();
  } catch {
    /* best effort: the browser may refuse this, and nothing depends on it */
  }
  return ok;
};

// --- Minimal, SAFE markdown for chat bubbles. Builds DOM nodes (never innerHTML), so even though
// content is from the trusted master + the owner, there is no HTML-injection path. Supports: fenced
// code (with a copy button), inline `code`, **bold**, *italic*, "- " lists, and "> " blockquotes. ---
const inlineMd = (s) => {
  const out = [];
  const re = /`([^`]+)`|\*\*([^*]+)\*\*|\*([^*\s][^*]*?)\*/g;
  let last = 0,
    m;
  while ((m = re.exec(s))) {
    if (m.index > last) out.push(document.createTextNode(s.slice(last, m.index)));
    if (m[1] != null) {
      const c = el("code", "md-ic");
      c.textContent = m[1];
      out.push(c);
    } else if (m[2] != null) {
      const b = document.createElement("strong");
      b.textContent = m[2];
      out.push(b);
    } else {
      const i = document.createElement("em");
      i.textContent = m[3];
      out.push(i);
    }
    last = re.lastIndex;
  }
  if (last < s.length) out.push(document.createTextNode(s.slice(last)));
  return out;
};

const codeBlock = (code) => {
  const wrap = el("div", "md-codewrap");
  const btn = el("button", "md-copy", "Copy");
  btn.type = "button";
  btn.addEventListener("click", async () => {
    btn.textContent = (await copyText(code)) ? t("md.copied") : t("common.error");
    setTimeout(() => {
      btn.textContent = "Copy";
    }, 1500);
  });
  const pre = el("pre", "md-pre");
  const c = el("code");
  c.textContent = code;
  pre.append(c);
  wrap.append(btn, pre);
  return wrap;
};

export const renderMarkdown = (text) => {
  const frag = document.createDocumentFragment();
  const lines = String(text).replace(/\r\n/g, "\n").split("\n");
  let i = 0,
    para = [];
  const flush = () => {
    if (!para.length) return;
    const p = el("p", "md-p");
    para.forEach((ln, idx) => {
      inlineMd(ln).forEach((n) => p.append(n));
      if (idx < para.length - 1) p.append(document.createElement("br"));
    });
    frag.append(p);
    para = [];
  };
  while (i < lines.length) {
    const line = lines[i];
    if (/^```/.test(line)) {
      flush();
      const code = [];
      i++;
      while (i < lines.length && !/^```\s*$/.test(lines[i])) {
        code.push(lines[i]);
        i++;
      }
      i++;
      frag.append(codeBlock(code.join("\n")));
      continue;
    }
    if (/^>\s?/.test(line)) {
      flush();
      const q = [];
      while (i < lines.length && /^>\s?/.test(lines[i])) {
        q.push(lines[i].replace(/^>\s?/, ""));
        i++;
      }
      const bq = el("blockquote", "md-quote");
      inlineMd(q.join(" ")).forEach((n) => bq.append(n));
      frag.append(bq);
      continue;
    }
    if (/^\s*[-*]\s+/.test(line)) {
      flush();
      const ul = el("ul", "md-list");
      while (i < lines.length && /^\s*[-*]\s+/.test(lines[i])) {
        const li = document.createElement("li");
        inlineMd(lines[i].replace(/^\s*[-*]\s+/, "")).forEach((n) => li.append(n));
        ul.append(li);
        i++;
      }
      frag.append(ul);
      continue;
    }
    if (line.trim() === "") {
      flush();
      i++;
      continue;
    }
    para.push(line);
    i++;
  }
  flush();
  return frag;
};
