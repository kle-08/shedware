// The tools the browser agent drives the assistant's browser with (browser/agent.ts, docs/browser.md). Their
// names, inputs and the way a page is read follow Anthropic's browser use toolset (browser_toolset_20260801):
// the page is read as text, one element per line with a reference such as [ref_3], and an element is clicked or
// filled by its reference, or by a point of a screenshot where the text cannot reach (a canvas, a frame of
// another site). A model that knows that toolset finds the same tools here; any model that calls tools can use
// them, and one that cannot see pictures does without the screenshot.
//
// The fields that hold a secret — a password, a card's number, date or code, a one-time code — are found by the
// attributes pages give them for the browser's own autofill (type=password, autocomplete=cc-number, …), plus
// the frames of the common payment providers. The agent never gets their content: read_page says what they are
// and not what they hold, a screenshot has them covered, and typing into one is refused: the owner types it, in
// a hand-over (ask_owner). The assistant's profile keeps no card or password either (browser.ts MASTER_PREFS),
// so a page cannot fill one in for it.
//
// The page runs this file's PAGE_SCRIPT in a world of its own (Page.createIsolatedWorld): the page's scripts
// cannot see it or change what it reports, and it sees the page's elements as they are.
import { randomBytes } from "node:crypto";
import { toAddress } from "./browser.ts";

/** The browser commands page-tools needs: the driver the assistant's browser gives (browser.ts createBrowser). */
export type Driver = {
  start: () => Promise<void>;
  send: (method: string, params?: Record<string, any>, session?: string) => Promise<any>;
  session: () => Promise<string | undefined>;
  activeId: () => string | null;
  tabs: () => { id: string; url: string; title: string; active: boolean; private?: boolean }[];
  activate: (id: string) => Promise<void>;
  openTab: (url: string) => Promise<string>;
  closeTab: (id: string) => Promise<void>;
  dialog: () => { type: string; message: string; value: string } | null;
  view: () => { width: number; height: number };
  touch: () => void;
};

/** What a step acts on, as the owner's card shows it in their language: data, no sentence. */
export type StepDetail = Record<string, string | number>;

export type Content = { type: "text"; text: string } | { type: "image"; data: string; mimeType: string };
export type ToolResult = { content: Content[]; isError?: boolean };

/** The most of a page read_page and get_page_text give at once (the toolset's own limit). */
export const READ_MAX = 50000;

/** The frames of these hosts take card details: nothing typed into them, and they are covered in a screenshot. */
export const PAYMENT_HOSTS = [
  "stripe.com",
  "stripe.network",
  "paypal.com",
  "paypalobjects.com",
  "braintreegateway.com",
  "braintree-api.com",
  "adyen.com",
  "adyenpayments.com",
  "checkout.com",
  "squareup.com",
  "squarecdn.com",
  "klarna.com",
  "recurly.com",
  "chargebee.com",
  "paddle.com",
  "razorpay.com",
  "mollie.com",
  "authorize.net",
  "worldpay.com",
  "cybersource.com",
  "pay.google.com",
  "apple.com",
];

// The script the page's own world never sees. It keeps the references it hands out (an element keeps its
// reference while it stays in the page; a new document starts over) and answers read, point, focus, set and mask.
export const PAGE_SCRIPT = String.raw`(() => {
  if (window.__paiAgent) return "ready";
  const PAYMENT = ${JSON.stringify(PAYMENT_HOSTS)};
  const SECRET_AC = /\b(cc-number|cc-csc|cc-exp|cc-exp-month|cc-exp-year|cc-name|cc-type|one-time-code|current-password|new-password)\b/i;
  const SECRET_NAME = /(card.?num|cardnumber|ccnum|cc-?num|cvv|cvc|csc|security.?code|one.?time.?(code|pass)|otp|passw|passcode|passphrase|pwd)/i;
  // Kinds of input that hold no typed text ("show password" is a checkbox, whatever its name says).
  const NO_TEXT = new Set(["checkbox", "radio", "button", "submit", "reset", "image", "file", "range", "color", "hidden"]);
  let next = 1;
  const refOf = new WeakMap();
  const byRef = new Map();
  const refFor = (el) => {
    let r = refOf.get(el);
    if (!r) {
      r = "ref_" + next++;
      refOf.set(el, r);
      byRef.set(r, new WeakRef(el));
    }
    return r;
  };
  const get = (r) => {
    const el = byRef.get(String(r))?.deref();
    return el && el.isConnected ? el : null;
  };
  const clean = (s, max = 100) => {
    const t = String(s || "").replace(/\s+/g, " ").trim();
    return t.length > max ? t.slice(0, max - 1) + "…" : t;
  };
  const q = (s) => '"' + String(s).replace(/\\/g, "\\\\").replace(/"/g, '\\"') + '"';
  const hostOf = (src) => {
    try {
      return new URL(src, location.href).hostname.toLowerCase();
    } catch {
      return "";
    }
  };
  const paymentHost = (h) => !!h && PAYMENT.some((p) => h === p || h.endsWith("." + p));
  const tag = (el) => el.tagName.toLowerCase();
  // Once a secret, always one: a "show password" button turns the field into a plain one, or puts another in its
  // place. The fields seen as secret are remembered, and so is what they held (in this world only: neither the page
  // nor the OS is given it), so that the same words in any other field are a secret too.
  const wasSecret = new WeakSet();
  const secretWords = new Set();
  const isSecret = (el) => {
    const t = tag(el);
    if (t !== "input" && t !== "textarea" && t !== "select") return false;
    if (t === "input" && NO_TEXT.has(String(el.type).toLowerCase())) return false;
    if (wasSecret.has(el) || (el.value && secretWords.has(el.value))) return true;
    if (t === "input" && String(el.type).toLowerCase() === "password") return true;
    return SECRET_AC.test(el.getAttribute("autocomplete") || "") || SECRET_NAME.test((el.name || "") + " " + (el.id || ""));
  };
  // A frame of another site cannot be looked into: its host says whether it takes card details.
  const crossFrame = (el) => {
    if (tag(el) !== "iframe" && tag(el) !== "frame") return null;
    try {
      if (el.contentDocument && el.contentDocument.body) return null;
    } catch {
      /* another site's frame: its document cannot be read */
    }
    const host = hostOf(el.src || "");
    return { host, payment: paymentHost(host) || /\bpayment\b/.test(el.getAttribute("allow") || "") };
  };
  const roleOf = (el) => {
    const r = (el.getAttribute("role") || "").trim().split(/\s+/)[0];
    if (r && r !== "presentation" && r !== "none") return r;
    const t = tag(el);
    if (t === "a") return el.hasAttribute("href") ? "link" : null;
    if (t === "button" || t === "summary") return "button";
    if (t === "select") return el.multiple || el.size > 1 ? "listbox" : "combobox";
    if (t === "textarea") return "textbox";
    if (t === "option") return "option";
    if (t === "img") return el.getAttribute("alt") ? "img" : null;
    if (/^h[1-6]$/.test(t)) return "heading";
    if (t === "iframe" || t === "frame") return "iframe";
    if (t === "input") {
      const ty = String(el.type || "text").toLowerCase();
      if (ty === "hidden") return null;
      if (["button", "submit", "reset", "image", "file"].includes(ty)) return "button";
      if (ty === "checkbox") return "checkbox";
      if (ty === "radio") return "radio";
      if (ty === "range") return "slider";
      if (ty === "search") return "searchbox";
      if (ty === "number") return "spinbutton";
      return "textbox";
    }
    if (el.isContentEditable && !(el.parentElement && el.parentElement.isContentEditable)) return "textbox";
    return null;
  };
  const INTERACTIVE = new Set(["link", "button", "textbox", "searchbox", "combobox", "listbox", "checkbox", "radio", "slider",
    "switch", "tab", "menuitem", "menuitemcheckbox", "menuitemradio", "option", "spinbutton", "treeitem", "clickable"]);
  const textOf = (el) => clean(el.innerText || el.textContent || "");
  const nameOf = (el, role) => {
    const by = el.getAttribute("aria-labelledby");
    if (by) {
      const t = by.split(/\s+/).map((id) => el.ownerDocument.getElementById(id)).filter(Boolean).map(textOf).join(" ");
      if (clean(t)) return clean(t);
    }
    const aria = el.getAttribute("aria-label");
    if (clean(aria)) return clean(aria);
    const t = tag(el);
    if (t === "input" || t === "textarea" || t === "select") {
      const labels = el.labels ? [...el.labels].map(textOf).join(" ") : "";
      if (clean(labels)) return clean(labels);
      const ty = String(el.type || "").toLowerCase();
      if (["button", "submit", "reset"].includes(ty) && el.value) return clean(el.value);
      if (ty === "image" && el.alt) return clean(el.alt);
      if (el.placeholder) return clean(el.placeholder);
    }
    if (t === "img") return clean(el.getAttribute("alt"));
    if (t === "iframe" || t === "frame") return clean(el.title || el.name || hostOf(el.src || ""));
    if (["link", "button", "heading", "option", "tab", "menuitem", "clickable", "treeitem", "switch", "checkbox", "radio"].includes(role)) {
      const own = textOf(el);
      if (own) return own;
    }
    return clean(el.getAttribute("title") || "");
  };
  const shown = (el, rect) => {
    if (rect.width < 1 || rect.height < 1) return false;
    const st = el.ownerDocument.defaultView.getComputedStyle(el);
    return st.visibility !== "hidden" && st.display !== "none" && Number(st.opacity) !== 0;
  };
  const inView = (r, off) =>
    r.bottom + off.y > 0 && r.right + off.x > 0 && r.top + off.y < innerHeight && r.left + off.x < innerWidth;
  // An element the page made clickable with a script (a div with a click handler) shows a pointer cursor; the
  // first such element counts, not each of its children.
  const clickable = (el) => {
    const st = el.ownerDocument.defaultView.getComputedStyle(el);
    if (st.cursor !== "pointer") return false;
    const p = el.parentElement;
    return !p || p.ownerDocument.defaultView.getComputedStyle(p).cursor !== "pointer";
  };
  const SKIP = new Set(["script", "style", "noscript", "template", "head", "meta", "link", "path", "defs", "symbol", "use", "br"]);
  const read = (filter, depth, root) => {
    const lines = [];
    let size = 0;
    let cut = false;
    const out = (s) => {
      if (cut) return;
      if (size + s.length + 1 > ${READ_MAX} - 200) {
        cut = true;
        return;
      }
      lines.push(s);
      size += s.length + 1;
    };
    const all = filter === "all";
    const onlyActive = filter === "interactive";
    const walk = (el, d, off, inActive) => {
      if (cut || d > depth) return;
      const t = tag(el);
      if (SKIP.has(t)) return;
      const rect = el.getBoundingClientRect();
      const visible = shown(el, rect) && (all || inView(rect, off));
      let role = roleOf(el);
      if (!role && !inActive && visible && clickable(el)) role = "clickable";
      let active = inActive;
      if (role && visible) {
        const interactive = INTERACTIVE.has(role);
        const keep = interactive || (!onlyActive && ["heading", "img", "iframe", "dialog", "alert", "alertdialog"].includes(role));
        if (keep) {
          let line = role + " " + q(nameOf(el, role));
          if (role === "heading") line += " level=" + (Number(t.slice(1)) || Number(el.getAttribute("aria-level")) || 2);
          if (role === "link") {
            const href = el.getAttribute("href") || "";
            if (href && !href.startsWith("javascript:")) line += " href=" + q(clean(href, 120));
          }
          if (isSecret(el)) line += " (secret field: the owner types this; its content is hidden)";
          else if (t === "select") {
            const o = el.selectedOptions && el.selectedOptions[0];
            line += " value=" + q(o ? clean(o.text, 80) : "");
            const opts = [...el.options].slice(0, 30).map((o) => clean(o.text, 40));
            if (opts.length) line += " options=[" + opts.map(q).join(", ") + (el.options.length > 30 ? ", …" : "") + "]";
          } else if (role === "textbox" || role === "searchbox" || role === "spinbutton" || role === "combobox") {
            const v = t === "input" || t === "textarea" ? el.value : el.isContentEditable ? el.innerText : "";
            if (v) line += " value=" + q(clean(v, 200));
          }
          if (el.checked === true || el.getAttribute("aria-checked") === "true") line += " (checked)";
          if (el.getAttribute("aria-expanded") === "true") line += " (expanded)";
          if (el.getAttribute("aria-selected") === "true") line += " (selected)";
          if (el.disabled === true || el.getAttribute("aria-disabled") === "true") line += " (disabled)";
          const cf = crossFrame(el);
          if (cf)
            line += cf.payment
              ? " (a payment form of " + (cf.host || "another site") + ": the owner fills it in)"
              : " (another site, " + (cf.host || "unknown") + ": not listed here; use a screenshot and coordinates)";
          out(line + " [" + refFor(el) + "]");
          if (interactive) active = true;
        }
      }
      // Text the page shows by itself (not inside a control, which is named above).
      if (!onlyActive && !active && visible) {
        let own = "";
        for (const n of el.childNodes) if (n.nodeType === 3) own += n.textContent;
        own = clean(own, 300);
        // A label's words are the name of its control, listed there.
        const labels = t === "label" && (el.control || el.querySelector("input,select,textarea"));
        if (own.length > 1 && role !== "heading" && !labels) out("text " + q(own) + " [" + refFor(el) + "]");
      }
      if (t === "iframe" || t === "frame") {
        let doc = null;
        try {
          doc = el.contentDocument;
        } catch {
          /* another site's frame: not entered */
        }
        if (doc && doc.body) {
          const fr = el.getBoundingClientRect();
          walk(doc.body, d + 1, { x: off.x + fr.left + el.clientLeft, y: off.y + fr.top + el.clientTop }, active);
        }
        return;
      }
      if (t === "svg") return;
      for (const c of el.children) walk(c, d + 1, off, active);
      if (el.shadowRoot) for (const c of el.shadowRoot.children) walk(c, d + 1, off, active);
    };
    const start = root || document.body || document.documentElement;
    walk(start, 0, frameOffset(start), false);
    return { lines, cut };
  };
  // Where an element's frame is in the top page (same-site frames only: another site's frame is not entered).
  const frameOffset = (el) => {
    const off = { x: 0, y: 0 };
    let w = el.ownerDocument.defaultView;
    while (w && w !== window && w.frameElement) {
      const f = w.frameElement;
      const r = f.getBoundingClientRect();
      off.x += r.left + f.clientLeft;
      off.y += r.top + f.clientTop;
      w = f.ownerDocument.defaultView;
    }
    return off;
  };
  // A closed shadow root is hidden from scripts, this one included (el.shadowRoot is null). The OS finds it through
  // the browser and hands it over (learn), and it then counts like an open one.
  const closedRoots = new WeakMap();
  const coverWhole = new WeakSet();
  const rootOf = (el) => el.shadowRoot || closedRoots.get(el) || null;
  // The element with the keys: down through shadow roots (a field inside a web component) and frames of this site.
  const focused = () => {
    let a = document.activeElement;
    for (let i = 0; i < 30 && a; i++) {
      const inner = rootOf(a) && rootOf(a).activeElement;
      if (inner) {
        a = inner;
        continue;
      }
      if ((tag(a) === "iframe" || tag(a) === "frame") && !crossFrame(a)) {
        a = a.contentDocument.activeElement;
        continue;
      }
      break;
    }
    return a;
  };
  /** Each element under a root, inside shadow roots and the frames of this site too. */
  const everyElement = (root, fn) => {
    for (const el of root.querySelectorAll("*")) {
      fn(el);
      const t = tag(el);
      if ((t === "iframe" || t === "frame") && !crossFrame(el)) {
        try {
          everyElement(el.contentDocument, fn);
        } catch {
          /* a frame that went away meanwhile */
        }
      }
      if (rootOf(el)) everyElement(rootOf(el), fn);
    }
  };
  const remember = () =>
    everyElement(document, (el) => {
      if (!isSecret(el)) return;
      wasSecret.add(el);
      if (tag(el) !== "select" && el.value && el.value.length >= 3) secretWords.add(el.value);
    });
  // A field made plain between two calls (the owner pressed the eye during a hand-over).
  new MutationObserver((list) => {
    for (const m of list) if (String(m.oldValue).toLowerCase() === "password") wasSecret.add(m.target);
  }).observe(document, { subtree: true, attributes: true, attributeFilter: ["type"], attributeOldValue: true });
  const describe = (el) => {
    const role = roleOf(el) || (clickable(el) ? "clickable" : tag(el));
    return role + " " + q(nameOf(el, role));
  };
  window.__paiAgent = {
    read: (filter, depth, ref) => {
      let root = null;
      if (ref) {
        root = get(ref);
        if (!root) return { stale: true };
      }
      const r = read(filter, depth, root);
      const head = [
        "Page: " + q(clean(document.title, 200)) + " " + location.href,
        "Viewport " + innerWidth + "x" + innerHeight + ", scrolled to y=" + Math.round(scrollY) + " of " +
          Math.round(document.documentElement.scrollHeight) + (filter === "all" ? "" : " (only what is on screen is listed)"),
      ];
      return { text: [...head, ...r.lines].join("\n"), cut: r.cut, count: r.lines.length };
    },
    text: () => {
      const main = document.querySelector("main, article, [role=main]");
      const t = ((main && main.innerText.trim().length > 200 ? main : document.body) || document.documentElement).innerText || "";
      return "Page: " + q(clean(document.title, 200)) + " " + location.href + "\n\n" + t.replace(/\n{3,}/g, "\n\n").trim();
    },
    // Where to click an element: it is scrolled into view first. Says what is on top of it, if anything is.
    point: (ref, scroll) => {
      const el = get(ref);
      if (!el) return { stale: true };
      if (scroll !== false) el.scrollIntoView({ block: "center", inline: "center", behavior: "instant" });
      const r = el.getBoundingClientRect();
      if (r.width < 1 || r.height < 1) return { hidden: true, what: describe(el) };
      const off = frameOffset(el);
      const x = Math.round(off.x + r.left + Math.min(r.width / 2, r.width - 1));
      const y = Math.round(off.y + r.top + Math.min(r.height / 2, r.height - 1));
      let covered = null;
      if (el.ownerDocument === document) {
        const hit = document.elementFromPoint(x, y);
        // An ancestor across shadow roots (a hit on a web component's host is the element's own).
        let up = el;
        while (up && up !== hit) up = up.parentNode || up.host;
        if (hit && !up && !el.contains(hit)) covered = describe(hit);
      }
      return { x, y, what: describe(el), name: nameOf(el, roleOf(el) || tag(el)), secret: isSecret(el), covered };
    },
    // What has the keys now: a secret field, a payment frame, a frame of another site.
    focus: () => {
      const a = focused();
      if (!a) return { none: true };
      const cf = crossFrame(a);
      if (cf) return { secret: false, frame: cf, what: describe(a) };
      // Anything but a plain field may be the host of a closed shadow root with the real field in it: the OS asks.
      const maybeHost = !["input", "textarea", "select"].includes(tag(a)) && !rootOf(a);
      if (a === document.body) return { none: true, maybeHost };
      return { secret: isSecret(a), maybeHost, what: describe(a), editable: a.isContentEditable || ["input", "textarea", "select"].includes(tag(a)) };
    },
    focused,
    remember,
    learn: (root) => {
      closedRoots.set(root.host, root);
    },
    // A frame that holds a closed root this world cannot be handed: covered whole.
    coverFrame: (el) => {
      coverWhole.add(el);
    },
    // form_input: a choice is set here; a text field is focused and selected, and the OS then types the value.
    set: (ref, value) => {
      const el = get(ref);
      if (!el) return { stale: true };
      if (isSecret(el)) return { secret: true, what: describe(el) };
      const t = tag(el);
      const fire = () => {
        el.dispatchEvent(new Event("input", { bubbles: true }));
        el.dispatchEvent(new Event("change", { bubbles: true }));
      };
      if (t === "select") {
        const want = String(value).toLowerCase();
        const o = [...el.options].find((o) => o.value.toLowerCase() === want) || [...el.options].find((o) => clean(o.text).toLowerCase() === want);
        if (!o) return { error: "no option " + q(String(value)) + " in " + describe(el) };
        el.value = o.value;
        fire();
        return { done: describe(el) + " set to " + q(clean(o.text)), name: nameOf(el, roleOf(el) || tag(el)) };
      }
      const ty = String(el.type || "").toLowerCase();
      if (t === "input" && (ty === "checkbox" || ty === "radio")) {
        const on = value === true || /^(true|on|yes|1|checked)$/i.test(String(value));
        if (el.checked !== on) el.click();
        return { done: describe(el) + (el.checked ? " checked" : " unchecked"), name: nameOf(el, roleOf(el) || tag(el)) };
      }
      if (t === "input" || t === "textarea" || el.isContentEditable) {
        el.scrollIntoView({ block: "center", behavior: "instant" });
        el.focus();
        if (el.select) el.select();
        else {
          const range = el.ownerDocument.createRange();
          range.selectNodeContents(el);
          const sel = el.ownerDocument.defaultView.getSelection();
          sel.removeAllRanges();
          sel.addRange(range);
        }
        return { type: true, what: describe(el), name: nameOf(el, roleOf(el) || tag(el)) };
      }
      return { error: describe(el) + " cannot be filled in: click it, or use type" };
    },
    // Secret fields and payment frames covered for a screenshot, then uncovered.
    mask: (on) => {
      const old = document.getElementById("__pai_agent_mask");
      if (old) old.remove();
      if (!on) return 0;
      const layer = document.createElement("div");
      layer.id = "__pai_agent_mask";
      // In the top layer, shown last: above a modal dialog or a popover the page put there.
      layer.setAttribute("popover", "manual");
      // Every property set here and important, so that no rule of the page's ("div:empty { display: none }") has a say.
      const dress = (el, css) => {
        el.style.setProperty("all", "initial", "important");
        const all = { display: "block", visibility: "visible", opacity: "1", position: "fixed", "pointer-events": "none", ...css };
        for (const k in all) el.style.setProperty(k, all[k], "important");
      };
      dress(layer, { inset: "0", width: "100vw", height: "100vh", overflow: "visible", "z-index": "2147483647" });
      let n = 0;
      const laid = [];
      const cover = (el) => {
        const r = el.getBoundingClientRect();
        if (r.width < 1 || r.height < 1) return;
        const off = frameOffset(el);
        const b = document.createElement("div");
        const box = { left: off.x + r.left, top: off.y + r.top, width: r.width, height: r.height };
        dress(b, { background: "#444", left: box.left + "px", top: box.top + "px", width: box.width + "px", height: box.height + "px" });
        layer.appendChild(b);
        laid.push([b, box]);
        n++;
      };
      everyElement(document, (el) => {
        if (isSecret(el) || coverWhole.has(el)) return cover(el);
        const cf = crossFrame(el);
        if (cf && cf.payment) cover(el);
      });
      document.documentElement.appendChild(layer);
      try {
        layer.showPopover();
      } catch {
        /* no popover in this browser: the layer stays above everything but the top layer */
      }
      // Laid is not enough: each must be where its field is, or there is no screenshot.
      for (const [b, box] of laid) {
        const r = b.getBoundingClientRect();
        if (["left", "top", "width", "height"].some((k) => Math.abs(r[k] - box[k]) > 1)) throw new Error("a cover is not over its field");
      }
      return n;
    },
  };
  return "installed";
})()`;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const text = (t: string): ToolResult => ({ content: [{ type: "text", text: t }] });
const fail = (t: string): ToolResult => ({ content: [{ type: "text", text: t }], isError: true });
const quoted = (s: string) => JSON.stringify(String(s ?? ""));

/** Key names as the toolset writes them, as the browser's key events want them: [key, code, keyCode, text]. */
const NAMED: Record<string, [string, string, number, string?]> = {
  enter: ["Enter", "Enter", 13, "\r"],
  return: ["Enter", "Enter", 13, "\r"],
  tab: ["Tab", "Tab", 9],
  escape: ["Escape", "Escape", 27],
  esc: ["Escape", "Escape", 27],
  backspace: ["Backspace", "Backspace", 8],
  delete: ["Delete", "Delete", 46],
  space: [" ", "Space", 32, " "],
  arrowup: ["ArrowUp", "ArrowUp", 38],
  up: ["ArrowUp", "ArrowUp", 38],
  arrowdown: ["ArrowDown", "ArrowDown", 40],
  down: ["ArrowDown", "ArrowDown", 40],
  arrowleft: ["ArrowLeft", "ArrowLeft", 37],
  left: ["ArrowLeft", "ArrowLeft", 37],
  arrowright: ["ArrowRight", "ArrowRight", 39],
  right: ["ArrowRight", "ArrowRight", 39],
  home: ["Home", "Home", 36],
  end: ["End", "End", 35],
  pageup: ["PageUp", "PageUp", 33],
  pagedown: ["PageDown", "PageDown", 34],
  insert: ["Insert", "Insert", 45],
};
for (let i = 1; i <= 12; i++) NAMED[`f${i}`] = [`F${i}`, `F${i}`, 111 + i];
const MODS: Record<string, number> = { alt: 1, option: 1, ctrl: 2, control: 2, meta: 4, cmd: 4, command: 4, super: 4, win: 4, shift: 8 };

/** One key of the toolset's `key` text ("Enter", "ctrl+a", "a"), as a key event; null when it names no key. */
export const keyEvent = (spec: string): { key: string; code: string; keyCode: number; text: string; modifiers: number } | null => {
  const parts = String(spec || "")
    .split("+")
    .map((p) => p.trim())
    .filter(Boolean);
  if (!parts.length) return null;
  let modifiers = 0;
  for (const p of parts.slice(0, -1)) {
    const m = MODS[p.toLowerCase()];
    if (!m) return null;
    modifiers |= m;
  }
  const last = parts.at(-1) as string;
  const named = NAMED[last.toLowerCase()];
  let key: string, code: string, keyCode: number, txt: string;
  if (named) [key, code, keyCode, txt = ""] = named;
  else if (MODS[last.toLowerCase()]) return null;
  else if ([...last].length === 1) {
    key = last;
    const up = last.toUpperCase();
    if (/[A-Z]/.test(up)) [code, keyCode] = [`Key${up}`, up.charCodeAt(0)];
    else if (/[0-9]/.test(last)) [code, keyCode] = [`Digit${last}`, 48 + Number(last)];
    else [code, keyCode] = ["", 0];
    txt = modifiers & 8 && /[a-z]/.test(last) ? up : last;
    if (modifiers & 8 && /[a-z]/.test(last)) key = up;
  } else return null;
  // A shortcut types nothing (ctrl+a selects, it does not type "a").
  if (modifiers & 7) txt = "";
  return { key, code, keyCode, text: txt, modifiers };
};

/** The modifiers the click tools take ("ctrl", "shift+alt"), as the browser counts them. */
const modifierBits = (m: unknown) =>
  String(m || "")
    .split(/[+\s,]+/)
    .reduce((n, p) => n | (MODS[p.toLowerCase()] || 0), 0);

type Target = { type: "ref"; ref: string } | { type: "coordinate"; x: number; y: number };

/** The tools, as MCP lists them: the toolset's names and inputs (the parts this OS has), plus ask_owner. */
const TARGET = {
  type: "object",
  description:
    'An element by the reference read_page gave it ({"type":"ref","ref":"ref_3"}), or a point of the last screenshot in its pixels ({"type":"coordinate","x":100,"y":200}). Prefer a reference.',
  properties: {
    type: { type: "string", enum: ["ref", "coordinate"] },
    ref: { type: "string" },
    x: { type: "integer" },
    y: { type: "integer" },
  },
  required: ["type"],
};
const POINT = { ...TARGET, description: 'A point of the last screenshot in its pixels: {"type":"coordinate","x":100,"y":200}.' };
const REF = { ...TARGET, description: 'An element by the reference read_page gave it: {"type":"ref","ref":"ref_3"}.' };
const obj = (properties: Record<string, any> = {}, required: string[] = []) => ({
  type: "object",
  properties,
  required,
  additionalProperties: false,
});
const clickTool = (name: string, what: string) => ({
  name,
  description: `${what} an element (by reference) or a point of the screenshot.`,
  inputSchema: obj({ target: TARGET, modifiers: { type: "string", description: 'Keys held during the click, e.g. "ctrl" or "shift".' } }, [
    "target",
  ]),
});

export const TOOLS = [
  {
    name: "navigate",
    description: 'Open a web address (http or https) in the tab on screen, or "back", "forward", "reload". Waits for the page to load.',
    inputSchema: obj({ url: { type: "string" } }, ["url"]),
  },
  {
    name: "read_page",
    description:
      'The page as text: one element per line with a reference such as [ref_3] to click or fill it. By default what is on screen (controls, headings, text); filter "interactive" lists only controls, "all" also what is scrolled away. ref reads one element and what is inside it; depth limits how deep. A reference stays good until the page changes; read again then.',
    inputSchema: obj({
      filter: { type: "string", enum: ["interactive", "all"] },
      depth: { type: "integer", minimum: 1, maximum: 40 },
      ref: { type: "string" },
    }),
  },
  {
    name: "get_page_text",
    description: "The visible text of the page, the main article first. No references: for reading, not for clicking.",
    inputSchema: obj(),
  },
  {
    name: "screenshot",
    description:
      "A picture of the tab on screen. Its pixels are the ones coordinates use. Secret fields and payment forms show as grey boxes.",
    inputSchema: obj(),
  },
  clickTool("left_click", "Click"),
  clickTool("double_click", "Double-click"),
  clickTool("triple_click", "Triple-click (selects a line of text)"),
  clickTool("right_click", "Right-click"),
  {
    name: "hover",
    description: "Move the mouse over an element (by reference) or a point, e.g. to open a menu.",
    inputSchema: obj({ target: TARGET }, ["target"]),
  },
  {
    name: "scroll",
    description: "Scroll at a point of the screenshot (the middle of the page if none) in a direction, by 1 to 10 notches (default 3).",
    inputSchema: obj(
      {
        target: POINT,
        scroll_direction: { type: "string", enum: ["up", "down", "left", "right"] },
        scroll_amount: { type: "integer", minimum: 1, maximum: 10 },
      },
      ["scroll_direction"],
    ),
  },
  {
    name: "scroll_to",
    description: "Scroll until an element (by reference) is in the middle of the screen.",
    inputSchema: obj({ target: REF }, ["target"]),
  },
  {
    name: "type",
    description:
      "Type text into the element that has the keys (click it first). A line break presses Enter. Refused in a secret field (password, card, one-time code): ask the owner with ask_owner.",
    inputSchema: obj({ text: { type: "string" } }, ["text"]),
  },
  {
    name: "key",
    description:
      'Press a key or a shortcut: "Enter", "Tab", "Escape", "ArrowDown", "ctrl+a", or several separated by spaces ("Tab Tab Enter"). repeat presses it again (1 to 100).',
    inputSchema: obj({ text: { type: "string" }, repeat: { type: "integer", minimum: 1, maximum: 100 } }, ["text"]),
  },
  {
    name: "form_input",
    description:
      "Set a form field by reference: the text of a text field (it replaces what is there), an option of a list (its text or value), true or false for a checkbox. Refused for a secret field.",
    inputSchema: obj({ target: REF, value: { type: ["string", "number", "boolean"] } }, ["target", "value"]),
  },
  {
    name: "wait",
    description: "Wait a number of seconds (0 to 30), for a page that is still loading or moving.",
    inputSchema: obj({ duration: { type: "number", minimum: 0, maximum: 30 } }, ["duration"]),
  },
  {
    name: "new_tab",
    description: "Open a new tab, at an address if given; it comes on screen.",
    inputSchema: obj({ url: { type: "string" } }),
  },
  { name: "list_tabs", description: "The open tabs, with their tab_id.", inputSchema: obj() },
  {
    name: "switch_tab",
    description: "Bring a tab on screen by its tab_id.",
    inputSchema: obj({ tab_id: { type: "string" } }, ["tab_id"]),
  },
  {
    name: "close_tab",
    description: "Close a tab by its tab_id.",
    inputSchema: obj({ tab_id: { type: "string" } }, ["tab_id"]),
  },
  {
    name: "ask_owner",
    description:
      "Hand the browser to the owner and wait until they give it back: for what only they may do (sign in, type a password, a card or a one-time code, solve a captcha) or decide (the final step that buys, sends, posts or deletes). Say exactly what you need them to do. Returns what they said when they gave it back.",
    inputSchema: obj({ reason: { type: "string" } }, ["reason"]),
  },
];

/**
 * The tools on one driver. `askOwner` is the hand-over (browser/agent.ts); `step` is told each call as it starts,
 * for the run's log and the owner's card. Calls run one at a time, in the order they came.
 */
export const createPageTools = ({
  driver,
  askOwner,
  step = () => {},
  settleMs = 500,
  notes: extraNotes = () => [],
  stopped = () => false,
  downloading = () => false,
}: {
  driver: Driver;
  askOwner: (reason: string) => Promise<string>;
  /** Told each call as it starts: the tool and what it acts on, as data (a name, a count, an address), never words. */
  step?: (tool: string, detail: StepDetail) => void;
  settleMs?: number;
  /** What happened meanwhile that the model should know (a download finished), added to the next result. */
  notes?: () => string[];
  /** The owner pressed Stop: from then on nothing here acts on the page, also in the middle of a call. */
  stopped?: () => boolean;
  /** Did the browser start a download since then? */
  downloading?: (since: number) => boolean;
}) => {
  const live = () => {
    if (stopped()) throw new Error("the owner stopped the task");
  };
  /**
   * A command that acts on the browser: refused once stopped, whatever call it is part of. Only a button or a key
   * already down is still let go, or the owner would get the browser with it held.
   */
  const send: Driver["send"] = async (method, params, session) => {
    if (params?.type !== "mouseReleased" && params?.type !== "keyUp") live();
    return driver.send(method, params, session);
  };
  // The isolated world of each tab's session, made again when its document changes (a new page).
  // An execution context's id is unique within one renderer process only: after a move to another site, the
  // id kept here may name the new page's own world, where the page could have put a __paiAgent of its own that
  // says no field is secret. Each world is given a random key that only it holds; a call checks the key first,
  // and a world without it is made again.
  const worlds = new Map<string, { id: number; key: string }>();
  const world = async (s: string, fresh = false): Promise<{ id: number; key: string }> => {
    const have = worlds.get(s);
    if (have && !fresh) return have;
    const { frameTree } = await driver.send("Page.getFrameTree", {}, s);
    const { executionContextId } = await driver.send(
      "Page.createIsolatedWorld",
      { frameId: frameTree.frame.id, worldName: "pai-agent" },
      s,
    );
    const key = randomBytes(16).toString("hex");
    await driver.send(
      "Runtime.evaluate",
      {
        // Assigned, not defined: a world brought back from the back-forward cache already has one, and is given the new one.
        expression: `${PAGE_SCRIPT}; window.__paiAgentKey = ${JSON.stringify(key)}; true`,
        contextId: executionContextId,
        returnByValue: true,
      },
      s,
    );
    const w = { id: executionContextId, key };
    worlds.set(s, w);
    return w;
  };
  /**
   * Is this the error of a world that is gone (a new page, a context destroyed), to be made again? The browser's
   * error codes are generic, so its words are read, here only (issue #140); "not the agent's world" is ours.
   */
  const worldGone = (e: any) => /context|__paiAgent|undefined|agent's world/i.test(String(e?.message || e)); // error-text-ok: the browser's words
  /** Call the page script: `call` is an expression on `__paiAgent`. A world that is gone (a new page) is made again once. */
  const inPage = async (call: string): Promise<any> => {
    if (call !== "mask(false)") live(); // the covers of a screenshot are taken off all the same
    const s = await driver.session();
    if (!s) throw new Error("the browser has no tab");
    for (let attempt = 0; ; attempt++) {
      try {
        const w = await world(s, attempt > 0);
        const expression = `(window.__paiAgentKey === ${JSON.stringify(w.key)} ? (window.__paiAgent.remember(), window.__paiAgent.${call}) : (() => { throw new Error("not the agent's world") })())`;
        const r = await driver.send("Runtime.evaluate", { expression, contextId: w.id, returnByValue: true }, s);
        if (r.exceptionDetails)
          throw new Error(String(r.exceptionDetails.exception?.description || r.exceptionDetails.text || "page error"));
        return r.result?.value;
      } catch (e: any) {
        if (attempt >= 1 || !worldGone(e)) throw e;
      }
    }
  };

  /** Hand closed shadow roots (by the browser's node ids) to the page script, in the tools' own world. */
  const learn = async (nodes: number[], as = "learn") => {
    const s = (await driver.session()) as string;
    const w = await world(s);
    for (const backendNodeId of nodes) {
      const { object } = await send("DOM.resolveNode", { backendNodeId, executionContextId: w.id }, s);
      const r = await send(
        "Runtime.callFunctionOn",
        {
          objectId: object.objectId,
          functionDeclaration: `function () { if (window.__paiAgentKey !== ${JSON.stringify(w.key)}) throw new Error("not the agent's world"); window.__paiAgent.${as}(this); }`,
        },
        s,
      );
      if (r?.exceptionDetails) throw new Error("a closed shadow root could not be looked into");
    }
  };
  const closedOf = (node: any): number[] =>
    (node?.shadowRoots || []).filter((r: any) => r.shadowRootType === "closed").map((r: any) => r.backendNodeId);
  /** What has the keys, a field inside closed shadow roots included. Throws when it cannot be told. */
  const focusNow = async (): Promise<any> => {
    for (let depth = 0; depth < 20; depth++) {
      const f = await inPage("focus()");
      if (!f?.maybeHost) return f;
      const s = (await driver.session()) as string;
      const w = await world(s);
      const el = await send("Runtime.evaluate", { expression: "window.__paiAgent.focused()", contextId: w.id }, s);
      const { node } = await send("DOM.describeNode", { objectId: el.result.objectId, depth: 0 }, s);
      const closed = closedOf(node);
      if (!closed.length) return f;
      await learn(closed);
    }
    throw new Error("the field with the keys is too deep to tell");
  };
  /** Find every closed shadow root of the page (frames of this site too), for the covers of a screenshot. */
  const learnAll = async () => {
    await inPage("focus()"); // the tools' world is there, for this page
    const s = (await driver.session()) as string;
    const { root } = await send("DOM.getDocument", { depth: -1, pierce: true }, s);
    // Each node with the frames it is in, the innermost first.
    const todo: { n: any; frames: number[] }[] = [{ n: root, frames: [] }];
    while (todo.length) {
      const { n, frames } = todo.pop()!;
      for (const r of closedOf(n)) {
        // A root in a frame of another origin (a sibling host of the same site) cannot be handed to this world:
        // the frame is covered whole, or the one around it.
        let done = await learn([r]).then(
          () => true,
          () => false,
        );
        for (const f of frames) {
          if (done) break;
          done = await learn([f], "coverFrame").then(
            () => true,
            () => false,
          );
        }
        if (!done) throw new Error("a closed shadow root could not be looked into");
      }
      for (const c of [...(n.children || []), ...(n.shadowRoots || [])]) todo.push({ n: c, frames });
      if (n.contentDocument) todo.push({ n: n.contentDocument, frames: [n.backendNodeId, ...frames] });
    }
  };

  // Tab ids the model reads: tab-1, tab-2, … for the browser's long target ids.
  const tabIds = new Map<string, string>();
  let tabSeq = 0;
  const tabIdOf = (targetId: string) => {
    let id = tabIds.get(targetId);
    if (!id) tabIds.set(targetId, (id = `tab-${++tabSeq}`));
    return id;
  };
  const targetOf = (tabId: string) => [...tabIds].find(([, v]) => v === tabId)?.[0];
  /** The tab on screen, as a line after each result: what changed is seen without asking. Page titles are the page's words. */
  const where = () => {
    const t = driver.tabs().find((x) => x.active);
    return t ? `Tab ${tabIdOf(t.id)}: ${quoted(t.title.slice(0, 200))} ${t.url.slice(0, 500)}` : "No tab.";
  };
  const withWhere = (r: ToolResult): ToolResult => ({ ...r, content: [...r.content, { type: "text", text: where() }] });

  // A page's own dialog (alert, confirm, prompt) holds the tab: it is answered "cancel" (an alert "OK") and the
  // model is told what it said. Nothing is accepted on the owner's behalf.
  const clearDialog = async (): Promise<string> => {
    const d = driver.dialog();
    if (!d) return "";
    const s = await driver.session();
    await send("Page.handleJavaScriptDialog", { accept: d.type === "alert" }, s).catch(() => {});
    return `The page showed a ${d.type} dialog, ${d.type === "alert" ? "closed" : "cancelled"}: ${quoted(d.message.slice(0, 500))}\n`;
  };

  const LEFT = " The page before it asked whether to leave, as it had unsaved input: it was left, and that input is gone.";
  let left = "";
  /** Wait for the page to settle after an action: a moment, then until the document has loaded (at most `ms`). */
  const settle = async (ms = 8000, leaving = false) => {
    await sleep(settleMs);
    const end = Date.now() + ms;
    while (Date.now() < end && !stopped()) {
      const s = await driver.session();
      if (leaving && driver.dialog()?.type === "beforeunload") {
        await send("Page.handleJavaScriptDialog", { accept: true }, s).catch(() => {});
        left = LEFT;
      }
      const r = s ? await send("Runtime.evaluate", { expression: "document.readyState", returnByValue: true }, s).catch(() => null) : null;
      if (r?.result?.value === "complete") return;
      await sleep(200);
    }
  };

  /**
   * A move to another page the tool was asked for. A page that asks "Leave site?" holds it until that is answered:
   * the answer is yes, and the model is told what was left behind.
   */
  const leave = async (method: string, params: Record<string, any>, s?: string) => {
    let over = false;
    const going = send(method, params, s).finally(() => (over = true));
    going.catch(() => {});
    while (!over && !stopped()) {
      if (driver.dialog()?.type === "beforeunload") {
        await send("Page.handleJavaScriptDialog", { accept: true }, s).catch(() => {});
        left = LEFT;
      }
      await Promise.race([going.catch(() => {}), sleep(100)]);
    }
    return going;
  };

  const mouse = async (type: string, x: number, y: number, extra: Record<string, any> = {}) => {
    const s = await driver.session();
    await send("Input.dispatchMouseEvent", { type, x, y, ...extra }, s);
  };
  const inside = (x: number, y: number) => {
    const v = driver.view();
    return Number.isFinite(x) && Number.isFinite(y) && x >= 0 && y >= 0 && x <= v.width && y <= v.height;
  };

  /** The point a target names: a reference is found, scrolled to and told apart from what covers it. */
  const pointOf = async (
    target: Target,
  ): Promise<{ x: number; y: number; what: string; detail: StepDetail; note: string } | ToolResult> => {
    if (target?.type === "ref") {
      const p = await inPage(`point(${JSON.stringify(String(target.ref || ""))})`);
      if (!p || p.stale)
        return fail(`Error: ${target.ref} is stale or not found on the current page. Re-read the page to get fresh references.`);
      if (p.hidden) return fail(`Error: ${target.ref} (${p.what}) is not shown on the page now.`);
      return {
        x: p.x,
        y: p.y,
        what: `${p.what} [${target.ref}]`,
        detail: { name: String(p.name || "").slice(0, 120) },
        note: p.covered ? `Note: ${p.covered} is on top of it, and may have taken the click.\n` : "",
      };
    }
    if (target?.type === "coordinate") {
      const x = Math.round(Number(target.x)),
        y = Math.round(Number(target.y));
      if (!inside(x, y)) {
        const v = driver.view();
        return fail(`Error: (${target.x}, ${target.y}) is outside the page, which is ${v.width}x${v.height}.`);
      }
      return { x, y, what: `(${x}, ${y})`, detail: { x, y }, note: "" };
    }
    return fail('Error: target must be {"type":"ref","ref":"ref_N"} or {"type":"coordinate","x":N,"y":N}.');
  };
  const isResult = (p: any): p is ToolResult => !!p && Array.isArray(p.content);

  const click = async (target: Target, button: "left" | "right", count: number, modifiers: number, label: string) => {
    const p = await pointOf(target);
    if (isResult(p)) return p;
    step(label, p.detail);
    await mouse("mouseMoved", p.x, p.y, { modifiers });
    for (let i = 1; i <= count; i++) {
      await mouse("mousePressed", p.x, p.y, { button, buttons: button === "left" ? 1 : 2, clickCount: i, modifiers });
      await mouse("mouseReleased", p.x, p.y, { button, buttons: 0, clickCount: i, modifiers });
    }
    await settle();
    return text(`${p.note}Clicked ${p.what}.`);
  };

  /** Keys typed or pressed go nowhere secret: the field that has the keys is checked first. */
  const keysAllowed = async (): Promise<ToolResult | null> => {
    // Not known is not allowed: a page whose state cannot be read gets no keys.
    const f = await focusNow().catch(() => undefined);
    live();
    if (f === undefined) return fail("Refused: it could not be checked which field has the keys. Read the page again, then try once more.");
    if (f?.secret)
      return fail(`Refused: ${f.what} is a secret field (a password, a card or a one-time code). Ask the owner to type it: use ask_owner.`);
    if (f?.frame?.payment)
      return fail(`Refused: the keys are in a payment form of ${f.frame.host || "another site"}. The owner fills it in: use ask_owner.`);
    return null;
  };
  const pressKey = async (k: NonNullable<ReturnType<typeof keyEvent>>) => {
    const s = await driver.session();
    const common = { key: k.key, code: k.code, windowsVirtualKeyCode: k.keyCode, nativeVirtualKeyCode: k.keyCode, modifiers: k.modifiers };
    await send(
      "Input.dispatchKeyEvent",
      { type: k.text ? "keyDown" : "rawKeyDown", ...common, ...(k.text ? { text: k.text, unmodifiedText: k.text } : {}) },
      s,
    );
    await send("Input.dispatchKeyEvent", { type: "keyUp", ...common }, s);
  };

  const RUN: Record<string, (a: any) => Promise<ToolResult>> = {
    navigate: async (a) => {
      left = "";
      const s = await driver.session();
      const raw = String(a.url || "").trim();
      if (/^(back|forward)$/i.test(raw)) {
        step("navigate", { action: raw.toLowerCase() });
        const h = await send("Page.getNavigationHistory", {}, s);
        const entry = h.entries?.[h.currentIndex + (/^back$/i.test(raw) ? -1 : 1)];
        if (!entry) return fail(`Error: there is no page to go ${raw.toLowerCase()} to.`);
        await leave("Page.navigateToHistoryEntry", { entryId: entry.id }, s);
      } else if (/^reload$/i.test(raw)) {
        step("navigate", { action: "reload" });
        await leave("Page.reload", {}, s);
      } else {
        const url = /^https?:\/\//i.test(raw) ? toAddress(raw) : /^[^\s:/]+\.[a-z]{2,}([/?#:]|$)/i.test(raw) ? toAddress(raw) : null;
        if (!url) return fail("Error: only http and https addresses can be opened (or back, forward, reload).");
        step("navigate", { url });
        const asked = Date.now();
        const r = await leave("Page.navigate", { url }, s);
        if (r?.isDownload || (r?.errorText === "net::ERR_ABORTED" && downloading(asked)))
          return text(
            "That address is a file: its download has started, and a later result names it in downloads/. The page is as it was.",
          );
        if (r?.errorText) return fail(`Error: the page could not be opened (${r.errorText}).`);
      }
      await settle(15000, true); // back and reload answer before the page asks: the same yes
      return text(`Opened.${left}`);
    },
    read_page: async (a) => {
      const filter = a.filter === "interactive" || a.filter === "all" ? a.filter : "";
      const depth = Math.min(40, Math.max(1, Math.round(Number(a.depth) || 15)));
      const ref = a.ref ? String(a.ref) : "";
      step("read_page", filter ? { filter } : {});
      const r = await inPage(`read(${JSON.stringify(filter)}, ${depth}, ${JSON.stringify(ref)})`);
      if (r?.stale) return fail(`Error: ${ref} is stale or not found on the current page. Re-read the page to get fresh references.`);
      const body = String(r?.text || "");
      return text(
        r?.cut ? `${body}\n… cut at ${READ_MAX} characters: read part of it with ref, a smaller depth, or filter "interactive".` : body,
      );
    },
    get_page_text: async () => {
      step("get_page_text", {});
      const t = String((await inPage("text()")) || "");
      return text(t.length > READ_MAX ? `${t.slice(0, READ_MAX)}\n… cut at ${READ_MAX} characters.` : t);
    },
    screenshot: async () => {
      step("screenshot", {});
      const s = await driver.session();
      // A screenshot is taken only with the secret fields covered.
      const covered = await learnAll()
        .then(() => inPage("mask(true)"))
        .then(
          () => true,
          () => false,
        );
      if (!covered) return fail("Error: the secret fields of this page could not be covered, so no screenshot was taken. Use read_page.");
      try {
        const { data } = await send("Page.captureScreenshot", { format: "jpeg", quality: 70 }, s);
        const v = driver.view();
        return {
          content: [
            { type: "image", data, mimeType: "image/jpeg" },
            { type: "text", text: `Screenshot, ${v.width}x${v.height}.` },
          ],
        };
      } finally {
        await inPage("mask(false)").catch(() => 0);
      }
    },
    left_click: (a) => click(a.target, "left", 1, modifierBits(a.modifiers), "left_click"),
    double_click: (a) => click(a.target, "left", 2, modifierBits(a.modifiers), "double_click"),
    triple_click: (a) => click(a.target, "left", 3, modifierBits(a.modifiers), "triple_click"),
    right_click: (a) => click(a.target, "right", 1, modifierBits(a.modifiers), "right_click"),
    hover: async (a) => {
      const p = await pointOf(a.target);
      if (isResult(p)) return p;
      step("hover", p.detail);
      await mouse("mouseMoved", p.x, p.y);
      await sleep(settleMs);
      return text(`${p.note}The mouse is over ${p.what}.`);
    },
    scroll: async (a) => {
      const v = driver.view();
      const p = a.target
        ? await pointOf(a.target)
        : { x: Math.round(v.width / 2), y: Math.round(v.height / 2), what: "the page", note: "" };
      if (isResult(p)) return p;
      const dir = String(a.scroll_direction || "down");
      const n = Math.min(10, Math.max(1, Math.round(Number(a.scroll_amount) || 3)));
      step("scroll", { dir, n });
      const d = n * 100;
      await mouse("mouseWheel", p.x, p.y, {
        deltaX: dir === "left" ? -d : dir === "right" ? d : 0,
        deltaY: dir === "up" ? -d : dir === "down" ? d : 0,
      });
      await sleep(settleMs);
      return text(`Scrolled ${dir}.`);
    },
    scroll_to: async (a) => {
      if (a.target?.type !== "ref") return fail('Error: scroll_to takes {"type":"ref","ref":"ref_N"}.');
      const p = await pointOf(a.target);
      if (isResult(p)) return p;
      step("scroll_to", p.detail);
      return text(`${p.what} is on screen.`);
    },
    type: async (a) => {
      const t = String(a.text ?? "");
      if (!t) return fail("Error: nothing to type.");
      const no = await keysAllowed();
      if (no) return no;
      step("type", { chars: [...t].length });
      const s = await driver.session();
      const lines = t.split("\n");
      for (let i = 0; i < lines.length; i++) {
        // After an Enter the keys may be somewhere else (a form that moved on): checked again.
        if (i > 0) {
          const again = await keysAllowed();
          if (again) return again;
        }
        if (lines[i]) await send("Input.insertText", { text: lines[i] }, s);
        if (i < lines.length - 1) await pressKey(keyEvent("Enter") as NonNullable<ReturnType<typeof keyEvent>>);
      }
      await settle(3000);
      return text("Typed.");
    },
    key: async (a) => {
      const keys = String(a.text || "")
        .split(/\s+/)
        .filter(Boolean)
        .map((k) => [k, keyEvent(k)] as const);
      const bad = keys.find(([, k]) => !k);
      if (!keys.length || bad) return fail(`Error: ${quoted(bad ? bad[0] : a.text)} is not a key this tool knows.`);
      const repeat = Math.min(100, Math.max(1, Math.round(Number(a.repeat) || 1)));
      step("key", { keys: String(a.text).slice(0, 60) });
      // No key reaches a secret field but those that only move (Tab, Escape, the arrows): not one that types, nor a
      // shortcut (ctrl+c; shift+Delete cuts, shift+Insert pastes). The field that has the keys is checked before each
      // one, as a Tab before it may have moved into one.
      for (let i = 0; i < repeat; i++)
        for (const [, k] of keys) {
          if ((k?.modifiers ?? 0) & 7 || !/^(Tab|Escape|Arrow(Up|Down|Left|Right)|Home|End|Page(Up|Down))$/.test(k?.key || "")) {
            const no = await keysAllowed();
            if (no) return no;
          }
          await pressKey(k as NonNullable<ReturnType<typeof keyEvent>>);
        }
      await settle(3000);
      return text("Pressed.");
    },
    form_input: async (a) => {
      if (a.target?.type !== "ref") return fail('Error: form_input takes {"type":"ref","ref":"ref_N"}.');
      const ref = String(a.target.ref || "");
      const r = await inPage(`set(${JSON.stringify(ref)}, ${JSON.stringify(a.value ?? "")})`);
      if (!r || r.stale) return fail(`Error: ${ref} is stale or not found on the current page. Re-read the page to get fresh references.`);
      if (r.secret)
        return fail(
          `Refused: ${r.what} is a secret field (a password, a card or a one-time code). Ask the owner to type it: use ask_owner.`,
        );
      if (r.error) return fail(`Error: ${r.error}.`);
      step("form_input", { name: String(r.name || "").slice(0, 120) });
      if (r.type) {
        const s = await driver.session();
        const v = String(a.value ?? "");
        if (v) await send("Input.insertText", { text: v }, s);
        else await pressKey(keyEvent("Delete") as NonNullable<ReturnType<typeof keyEvent>>);
        await settle(3000);
        return text(`${r.what} [${ref}] filled in.`);
      }
      await settle(3000);
      return text(`${r.done}.`);
    },
    wait: async (a) => {
      const secs = Math.min(30, Math.max(0, Number(a.duration) || 0));
      step("wait", { secs });
      await sleep(secs * 1000);
      return text(`Waited ${secs} seconds.`);
    },
    new_tab: async (a) => {
      const raw = String(a.url || "").trim();
      const url = raw ? toAddress(raw) : "about:blank";
      if (!url || (raw && !/^https?:/i.test(url))) return fail("Error: only http and https addresses can be opened.");
      step("new_tab", raw ? { url } : {});
      live();
      const id = await driver.openTab(url);
      if (raw) await settle(15000);
      return text(`Created new tab with tab_id: ${tabIdOf(id)}, URL: ${url}. It is now the current tab.`);
    },
    list_tabs: async () => {
      step("list_tabs", {});
      const lines = driver
        .tabs()
        .map((t) => `• tab_id ${tabIdOf(t.id)}: ${quoted(t.title.slice(0, 200))} (${t.url.slice(0, 300)})${t.active ? " (current)" : ""}`);
      return text(`Available tabs:\n${lines.join("\n") || "none"}`);
    },
    switch_tab: async (a) => {
      const id = targetOf(String(a.tab_id || ""));
      if (!id || !driver.tabs().some((t) => t.id === id)) return fail(`Error: there is no tab ${quoted(a.tab_id)}. Use list_tabs.`);
      step("switch_tab", { tab: String(a.tab_id) });
      await driver.activate(id);
      return text(`Switched to tab ${a.tab_id}.`);
    },
    close_tab: async (a) => {
      const id = targetOf(String(a.tab_id || ""));
      if (!id || !driver.tabs().some((t) => t.id === id)) return fail(`Error: there is no tab ${quoted(a.tab_id)}. Use list_tabs.`);
      step("close_tab", { tab: String(a.tab_id) });
      await driver.closeTab(id);
      return text(`Closed tab ${a.tab_id}.`);
    },
    ask_owner: async (a) => {
      const reason = String(a.reason || "")
        .trim()
        .slice(0, 500);
      if (!reason) return fail("Error: say what you need the owner to do.");
      step("ask_owner", {});
      const said = await askOwner(reason);
      return text(said);
    },
  };

  let chain: Promise<any> = Promise.resolve();
  /** Run one tool call; an error is the tool's answer (isError), never a thrown error. */
  const call = (name: string, args: any, dropped: () => boolean = () => false): Promise<ToolResult> => {
    const run = async (): Promise<ToolResult> => {
      if (dropped()) return fail("Error: the caller is gone."); // a script that ended while its calls waited
      const fn = Object.hasOwn(RUN, name) ? RUN[name] : null;
      if (!fn) return fail(`Error: there is no tool ${quoted(name)}.`);
      try {
        live();
        await driver.start();
        live();
        driver.touch();
        const before = await clearDialog();
        const r = await fn(args && typeof args === "object" ? args : {});
        const after = await clearDialog();
        const notes =
          before +
          after +
          extraNotes()
            .map((n) => n + "\n")
            .join("");
        const out = name === "ask_owner" || name === "wait" ? r : withWhere(r);
        return notes ? { ...out, content: [{ type: "text", text: notes.trim() }, ...out.content] } : out;
      } catch (e: any) {
        return fail(`Error: ${String(e?.message || e).slice(0, 300)}`);
      }
    };
    const next = chain.then(run, run);
    chain = next.catch(() => {});
    return next;
  };

  return { call, tools: TOOLS };
};
