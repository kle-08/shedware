// The first tab of the chat's model picker: which provider does the work of the OS, with which model (issue #185). One
// place to change; every kind of work follows. "Try it" asks the new one a few short questions before anything depends
// on it. A change of provider, or a new key, is signed by the device (orchestrator/llm/provider-setting.ts).
import { t } from "./i18n.js";
import { el } from "./dom.js";
import { IC, lineIcon } from "./icons.js";
import { OS } from "./kernel.js";
import { ORCH_URL, isBadSignature, rePairDevice } from "./api.js";

const CLI = "claude-cli";
/** What the picker calls a server that is not one of the known ones. */
const OTHER = "other";
// The orchestrator asks up to four questions, each of which may take two minutes on a server that loads its model first
// (orchestrator/llm/try-model.ts), and reads the list of models.
const TRY_MS = 4 * 120000 + 30000;

/** What is signed names the key by its hash. */
const hashOf = async (/** @type {string} */ text) => {
  const h = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(h)].map((b) => b.toString(16).padStart(2, "0")).join("");
};

/**
 * Build the tab's content.
 * @param {(path: string, body?: Object, timeoutMs?: number) => Promise<any>} api the shell's API call
 * @returns {Promise<{node: HTMLElement, save: () => Promise<{ok: boolean, error?: string, changed: boolean}>}>}
 */
export const chatModelTab = async (api) => {
  const node = el("div", "modal-pane");
  node.dataset.pane = "chat";
  const [cur, cli] = await Promise.all(["/settings/provider", "/settings/models"].map((path) => api(path).catch(() => null)));
  if (!cur?.ok || !cli?.ok) {
    node.append(el("div", "modal-sub", t("model.unavailable")));
    return { node, save: async () => ({ ok: true, changed: false }) };
  }
  node.append(el("div", "modal-sub", t(cur.fixed ? "model.fixed" : "model.sub")));
  let fields = 0;
  const field = (label, control, pick, into = node) => {
    const wrap = el("div", "modal-field");
    const lbl = el("label", "modal-lbl", label);
    control.id = `model-field-${fields++}`;
    lbl.htmlFor = control.id;
    control.dataset.pick = pick;
    wrap.append(lbl, control);
    into.append(wrap);
    return wrap;
  };
  const select = (options, value) => {
    const sel = el("select", "modal-sel");
    for (const [v, text] of options) {
      const o = el("option", "", text);
      o.value = v;
      sel.append(o);
    }
    // A value that is none of these (a model named in the environment) is shown as it is: an empty select would be
    // saved as an empty name.
    if (value && !options.some(([v]) => v === value)) {
      const o = el("option", "", value);
      o.value = value;
      sel.append(o);
    }
    sel.value = value;
    return sel;
  };
  const input = (type = "text") => {
    const inp = el("input", "modal-sel");
    inp.type = type;
    inp.autocomplete = "off";
    inp.autocapitalize = "off";
    inp.spellcheck = false;
    return inp;
  };

  const provider = select(
    [
      [CLI, t("model.p.cli")],
      ["anthropic", t("model.p.anthropic")],
      ["openai", t("model.p.openai")],
      [OTHER, t("model.p.other")],
    ],
    cur.now.baseUrl ? OTHER : cur.now.provider,
  );
  field(t("model.provider"), provider, "provider");

  // Claude, through its own program: the two choices that have always been here.
  const names = () => [
    ["sonnet", t("model.sonnet")],
    ["opus", t("model.opus")],
    ["haiku", t("model.haiku")],
  ];
  const master = select(names(), cli.master);
  const builder = select(names(), cli.builder);
  const forCli = [field(t("model.master"), master, "master"), field(t("model.builder"), builder, "builder")];

  // Any other provider.
  const base = input("url");
  base.placeholder = "https://openrouter.ai/api/v1";
  const model = input();
  const list = el("datalist");
  list.id = "model-names";
  model.setAttribute("list", list.id);
  const key = input("password");
  const baseField = field(t("model.base"), base, "base");
  const forApi = [field(t("model.name"), model, "model"), field(t("model.key"), key, "key")];
  const more = el("details", "model-more");
  more.append(el("summary", null, t("model.more")));
  const sees = input();
  sees.setAttribute("list", list.id);
  sees.placeholder = t("model.sees.ph");
  const context = input();
  context.inputMode = "numeric";
  context.placeholder = t("model.context.ph");
  field(t("model.sees"), sees, "sees", more);
  field(t("model.context"), context, "context", more);
  node.append(list, more);
  if (cur.own.length) node.append(el("div", "modal-note", t("model.own", { list: cur.own.join(", ") })));

  const said = el("ul", "model-try-list");
  said.setAttribute("role", "status");
  const tryIt = el("button", "set-btn", t("model.try"));
  tryIt.type = "button";
  tryIt.dataset.act = "try";
  node.append(tryIt, said);

  /** The place that is chosen now, as the orchestrator knows it. */
  const known = () =>
    cur.places.find((p) =>
      provider.value === OTHER
        ? p.baseUrl && (!base.value || p.baseUrl === base.value.trim().replace(/\/+$/, ""))
        : p.provider === provider.value && !p.baseUrl,
    );
  const showKey = () => (key.placeholder = t(known()?.keySet ? "model.key.set" : "model.key.none"));
  /** Results are about what was asked, not about what is typed since. */
  let asked = 0;
  const forget = () => {
    asked++;
    said.replaceChildren();
    tryIt.disabled = false;
  };
  const show = () => {
    const isCli = provider.value === CLI;
    base.value = "";
    const place = known();
    base.value = provider.value === OTHER ? place?.baseUrl || "" : "";
    model.value = place?.model || "";
    model.placeholder = place?.usual || "vendor/model";
    sees.value = place?.sees || "";
    context.value = place?.context ? String(place.context) : "";
    key.value = "";
    more.open = !!(sees.value || context.value);
    for (const f of forCli) f.hidden = !isCli;
    for (const f of [...forApi, more]) f.hidden = isCli;
    baseField.hidden = provider.value !== OTHER;
    list.replaceChildren();
    showKey();
    forget();
  };
  provider.onchange = show;
  show();
  base.oninput = () => {
    showKey();
    list.replaceChildren();
  };
  node.addEventListener("input", forget);
  if (cur.fixed) for (const c of [provider, base, model, key, sees, context]) c.disabled = true;

  const wanted = () =>
    provider.value === CLI
      ? { provider: CLI }
      : {
          provider: provider.value === OTHER ? "openai" : provider.value,
          baseUrl: base.value.trim(),
          model: model.value.trim(),
          sees: sees.value.trim(),
          context: context.value.trim().replace(/[.,\s_]/g, ""),
          key: key.value.trim(),
        };
  /** An address is asked for: without one this would be OpenAI, with its key. */
  const missing = () => (provider.value === OTHER && !base.value.trim() ? t("model.base") : "");

  const line = (good, text) => {
    const li = el("li", good ? "ok" : "no");
    li.append(lineIcon(good ? IC.check : IC.close), el("span", null, text));
    said.append(li);
  };
  tryIt.onclick = async () => {
    if (missing()) return base.focus();
    forget();
    const mine = asked;
    tryIt.disabled = true;
    said.append(el("li", null, t("model.trying")));
    const r = await api("/settings/provider/try", wanted(), TRY_MS).catch((e) => ({ ok: false, error: String(e?.message || e) }));
    if (mine !== asked) return;
    tryIt.disabled = false;
    said.replaceChildren();
    if (!r?.ok || !r.answers) line(false, t("model.try.answers.no", { why: r?.error || "?" }));
    if (!r?.ok) return;
    for (const id of r.models) {
      const o = el("option");
      o.value = id;
      list.append(o);
    }
    if (!r.answers) return;
    line(true, t("model.try.answers"));
    for (const [what, r1] of Object.entries({ tools: r.tools, pictures: r.pictures }))
      line(
        r1.able,
        r1.able === null
          ? t(`model.try.${what}.unknown`, { why: r1.why || "?" })
          : t(r1.able ? `model.try.${what}` : `model.try.${what}.no`),
      );
    if (r.seesTools)
      line(
        r.seesTools.able,
        r.seesTools.able === null
          ? t("model.try.tools.unknown", { why: r.seesTools.why || "?" })
          : t(r.seesTools.able ? "model.try.seestools" : "model.try.seestools.no"),
      );
    line(r.builder.there, t(r.builder.there ? "model.try.builder" : "model.try.builder.no", { name: r.builder.name }));
  };

  /** @returns {Promise<{ok: boolean, error?: string, changed: boolean}>} */
  const saveProvider = async () => {
    const want = wanted();
    if (want.provider === CLI ? cur.now.provider === CLI : false) return { ok: true, changed: false };
    if (missing()) {
      base.focus();
      return { ok: false, changed: false };
    }
    const place = known();
    const { now } = cur;
    const same = !!place && place.provider === now.provider && place.baseUrl === now.baseUrl;
    if (same && !want.key && want.model === now.model && want.sees === now.sees && Number(want.context || 0) === now.context)
      return { ok: true, changed: false };
    // The orchestrator tidies the address: what it will use is what the device has to sign.
    const check = await api("/settings/provider/check", want);
    if (!check?.ok) return { ok: false, changed: false, error: check?.error || "?" };
    let signature;
    const message = `model-provider:${check.place}:${want.key ? await hashOf(want.key) : ""}`;
    if (check.moved || want.key) {
      const name = check.baseUrl ? new URL(check.baseUrl).host : provider.selectedOptions[0]?.textContent || "";
      signature = await OS.confirm(t("model.sign.title", { place: name }), t("model.sign.body"), message);
      if (!signature) return { ok: false, changed: false };
    }
    let r = await api("/settings/provider/set", { ...want, signature });
    // The orchestrator no longer knows this device (its data was reset): paired again, the same change is signed again.
    if (signature && isBadSignature(r)) {
      await rePairDevice(ORCH_URL);
      r = await api("/settings/provider/set", { ...want, signature: await OS.sign(message) }); // (confirmed just now)
    }
    return r?.ok ? { ok: true, changed: true } : { ok: false, changed: false, error: r?.error || "?" };
  };

  const save = async () => {
    const p = cur.fixed ? { ok: true, changed: false } : await saveProvider();
    if (!p.ok || provider.value !== CLI) return p;
    if (master.value === cli.master && builder.value === cli.builder) return p;
    const r = await api("/settings/models", { master: master.value, builder: builder.value });
    return r?.ok ? { ok: true, changed: true } : { ok: false, changed: p.changed, error: r?.error || "?" };
  };
  return { node, save };
};
