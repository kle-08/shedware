// The "Pictures" tab of the chat's model picker: which image model draws (docs/graphics.md). The owner picks a
// provider among those that have a key in the vault and types the model's name; what is chosen is what every
// picture is made with (the assistant's, a build's, an app's icon). No price and no usage are shown: what
// pictures cost is read at the provider.
import { t } from "./i18n.js";
import { el } from "./dom.js";

const PROVIDER_NAMES = { gemini: "Gemini", openai: "OpenAI" };

/**
 * Build the tab's content.
 * @param {(path: string, body?: Object) => Promise<any>} api the shell's API call
 * @returns {Promise<{node: HTMLElement, save: () => Promise<{ok: boolean, error?: string, changed: boolean}>}>}
 */
export const pictureModelTab = async (api) => {
  const node = el("div", "modal-pane");
  node.dataset.pane = "pictures";
  let cur = null;
  try {
    const r = await api("/settings/pictures");
    if (r && r.ok) cur = r;
  } catch {
    /* the orchestrator is unreachable or refused: said below */
  }
  if (!cur) {
    node.append(el("div", "modal-sub", t("model.pic.unavailable")));
    return { node, save: async () => ({ ok: true, changed: false }) };
  }
  const withKey = (cur.providers || []).filter((p) => p.keySet);
  if (!withKey.length) {
    node.append(el("div", "modal-sub", t("model.pic.nokey")));
    return { node, save: async () => ({ ok: true, changed: false }) };
  }
  node.append(el("div", "modal-sub", t("model.pic.sub")));
  const field = (label, control) => {
    const wrap = el("label", "modal-field");
    wrap.append(el("span", "modal-lbl", label), control);
    node.append(wrap);
    return control;
  };
  const provider = el("select", "modal-sel");
  provider.dataset.pick = "picture-provider";
  for (const p of withKey) {
    const o = el("option", "", PROVIDER_NAMES[p.id] || p.id);
    o.value = p.id;
    provider.append(o);
  }
  // The provider in use, when it has a key; else the first that has one.
  const start = withKey.some((p) => p.id === cur.provider) ? cur.provider : withKey[0].id;
  provider.value = start;
  field(t("model.pic.provider"), provider);
  const model = el("input", "modal-sel");
  model.type = "text";
  model.dataset.pick = "picture-model";
  model.spellcheck = false;
  model.autocapitalize = "off";
  model.autocomplete = "off";
  const modelOf = (id) => (withKey.find((p) => p.id === id) || {}).model || "";
  model.value = modelOf(start);
  field(t("model.pic.model"), model);
  provider.onchange = () => (model.value = modelOf(provider.value));

  const save = async () => {
    const want = { provider: provider.value, model: model.value.trim() };
    if (want.provider === cur.provider && want.model === modelOf(cur.provider)) return { ok: true, changed: false };
    // The provider first: the model is kept for the provider that is in use when it is saved.
    const r = await api("/settings/pictures", want);
    return r && r.ok ? { ok: true, changed: true } : { ok: false, changed: false, error: (r && r.error) || "?" };
  };
  return { node, save };
};
