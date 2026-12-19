import { imageGrantOf, safeMediaSrc } from "./safe-url.js";
// Renders a validated card tree into DOM. The app only describes cards; the OS
// draws them (spec §5). Actions call back into the shell, which forwards an
// event to the running app.

/**
 * @param {string} tag
 * @param {Object} [props]
 * @param {(Node|string)[]} [children]
 */
const el = (tag, props = {}, children = []) => {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === "class") node.className = v;
    else if (k === "dataset") Object.assign(node.dataset, v);
    else if (k.startsWith("on") && typeof v === "function") {
      node.addEventListener(k.slice(2), v);
    } else if (v !== undefined && v !== null) node.setAttribute(k, v);
  }
  for (const c of children) {
    if (c === null || c === undefined) continue;
    node.append(/** @type {any} */ (c).nodeType ? c : document.createTextNode(String(c)));
  }
  return node;
};

/**
 * @param {Array} actions
 * @param {(actionId: string) => void} fire
 */
const actionRow = (actions, fire) =>
  el(
    "div",
    { class: "actions" },
    (actions || []).map((a) => el("button", { class: `btn ${a.kind || "secondary"}`, onclick: () => fire(a.id) }, [a.label])),
  );

/** @param {Object} card @param {Function} onAction */
const renderInfo = (card, onAction, grant) =>
  el("article", { class: "card info" }, [
    card.title && el("h2", {}, [card.title]),
    card.subtitle && el("p", { class: "subtitle" }, [card.subtitle]),
    card.status && el("span", { class: `status ${card.status}` }, [card.status]),
    safeMediaSrc(card.image, grant) && el("img", { class: "media-img", src: safeMediaSrc(card.image, grant), alt: "" }),
    card.body && el("p", { class: "body" }, [card.body]),
    card.stats &&
      el(
        "dl",
        { class: "stats" },
        card.stats.flatMap((s) => [el("dt", {}, [s.label]), el("dd", {}, [String(s.value)])]),
      ),
    card.actions && actionRow(card.actions, (id) => onAction(card.id, id)),
  ]);

const renderDecision = (card, onAction, grant) =>
  el("article", { class: "card decision" }, [
    card.title && el("h2", {}, [card.title]),
    el(
      "ul",
      { class: "items" },
      (card.items || []).map((it) =>
        el("li", { class: "item", onclick: () => onAction(card.id, "open", it.id) }, [
          safeMediaSrc(it.thumb, grant) && el("img", { class: "thumb", src: safeMediaSrc(it.thumb, grant), alt: "" }),
          el("div", { class: "item-text" }, [
            el("div", { class: "item-title" }, [it.title]),
            it.subtitle && el("div", { class: "item-sub" }, [it.subtitle]),
          ]),
          it.meta && el("span", { class: "meta" }, [it.meta]),
        ]),
      ),
    ),
    card.actions && actionRow(card.actions, (id) => onAction(card.id, id)),
  ]);

const renderMedia = (card, onAction, grant) =>
  el("article", { class: "card media" }, [
    safeMediaSrc(card.artwork, grant) && el("img", { class: "artwork", src: safeMediaSrc(card.artwork, grant), alt: "" }),
    el("div", { class: "media-body" }, [
      card.title && el("h2", {}, [card.title]),
      card.subtitle && el("p", { class: "subtitle" }, [card.subtitle]),
      card.media &&
        el("p", { class: "media-meta" }, [`${card.media.kind}${card.media.duration_s ? ` · ${fmtDur(card.media.duration_s)}` : ""}`]),
    ]),
    card.actions && actionRow(card.actions, (id) => onAction(card.id, id)),
  ]);

const fmtDur = (s) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;

const renderBlock = (b) => {
  switch (b.type) {
    case "heading":
      return el(`h${Math.min(b.level || 2, 6)}`, {}, [b.text]);
    case "paragraph":
      return el("p", {}, [b.text]);
    case "quote":
      return el("blockquote", {}, [b.text, b.cite && el("cite", {}, [b.cite])]);
    case "list":
      return el(
        b.ordered ? "ol" : "ul",
        {},
        (b.items || []).map((i) => el("li", {}, [i])),
      );
    case "table":
      return el("table", {}, [
        el("thead", {}, [
          el(
            "tr",
            {},
            (b.headers || []).map((h) => el("th", {}, [h])),
          ),
        ]),
        el(
          "tbody",
          {},
          (b.rows || []).map((r) =>
            el(
              "tr",
              {},
              r.map((c) => el("td", {}, [c])),
            ),
          ),
        ),
      ]);
    case "chart":
      return el(
        "div",
        { class: "chart" },
        (b.series || []).map((pt) =>
          el("div", { class: "bar-row" }, [
            el("span", { class: "bar-label" }, [pt.label]),
            el("span", { class: "bar", style: `width:${Math.min(pt.value, 100)}%` }),
            el("span", { class: "bar-val" }, [String(pt.value)]),
          ]),
        ),
      );
    default:
      return el("p", { class: "unknown" }, [`[block: ${b.type}]`]);
  }
};

const renderDoc = (card) =>
  el("article", { class: "card doc" }, [card.title && el("h2", {}, [card.title]), ...(card.blocks || []).map(renderBlock)]);

const renderCollection = (card, onAction, grant) =>
  el("article", { class: "card collection" }, [
    card.title && el("h2", {}, [card.title]),
    card.filters &&
      el(
        "div",
        { class: "filters" },
        card.filters.map((f) => el("button", { class: "chip", onclick: () => onAction(card.id, `filter:${f.id}`) }, [f.label])),
      ),
    el(
      "div",
      { class: `coll ${card.layout || "list"}` },
      (card.items || []).map((it) =>
        el("div", { class: "coll-item", onclick: () => onAction(card.id, "open", it.id) }, [
          safeMediaSrc(it.thumb, grant) && el("img", { class: "thumb", src: safeMediaSrc(it.thumb, grant), alt: "" }),
          el("div", { class: "coll-text" }, [
            el("div", { class: "item-title" }, [it.title]),
            it.subtitle && el("div", { class: "item-sub" }, [it.subtitle]),
            it.badge && el("span", { class: "badge" }, [it.badge]),
            it.progress !== undefined &&
              el("div", { class: "progress" }, [el("span", { style: `width:${Math.round(it.progress * 100)}%` })]),
          ]),
        ]),
      ),
    ),
  ]);

const renderForm = (card, onAction) => {
  const values = {};
  const fieldNode = (f) => {
    values[f.id] = f.value ?? (f.kind === "toggle" || f.kind === "checkbox" ? false : "");
    let input;
    if (f.kind === "toggle" || f.kind === "checkbox") {
      input = el("input", { type: "checkbox" });
      if (f.value) input.checked = true;
      input.addEventListener("change", () => (values[f.id] = input.checked));
    } else if (f.kind === "select") {
      input = el(
        "select",
        {},
        (f.options || []).map((o) => el("option", { value: o.value }, [o.label])),
      );
      if (f.value) input.value = f.value;
      input.addEventListener("change", () => (values[f.id] = input.value));
    } else if (f.kind === "textarea") {
      input = el("textarea", {}, [f.value || ""]);
      input.addEventListener("input", () => (values[f.id] = input.value));
    } else {
      input = el("input", { type: "text", value: f.value || "" });
      input.addEventListener("input", () => (values[f.id] = input.value));
    }
    return el("label", { class: "field" }, [el("span", {}, [f.label]), input]);
  };
  return el("article", { class: "card form" }, [
    card.title && el("h2", {}, [card.title]),
    ...(card.fields || []).map(fieldNode),
    el("div", { class: "actions" }, [
      el("button", { class: "btn primary", onclick: () => onAction(card.id, card.submit.id, null, { ...values }) }, [
        card.submit?.label || "OK",
      ]),
    ]),
  ]);
};

const RENDERERS = {
  info: renderInfo,
  decision: renderDecision,
  media: renderMedia,
  doc: renderDoc,
  collection: renderCollection,
  form: renderForm,
};

/**
 * Render a card tree into `container`.
 * @param {HTMLElement} container
 * @param {Object} tree screen tree: { type: "screen", cards: [...] }
 * @param {(cardId: string, actionId: string, itemId?: string, values?: Object) => void} onAction
 * @param {Object} [manifest] the app's manifest: an image from outside loads only from a host it was approved for
 */
export const renderTree = (container, tree, onAction, manifest) => {
  const grant = imageGrantOf(manifest);
  container.replaceChildren();
  for (const card of tree.cards || []) {
    const fn = RENDERERS[card.type];
    container.append(fn ? fn(card, onAction, grant) : el("article", { class: "card" }, [`[card: ${card.type}]`]));
  }
};
