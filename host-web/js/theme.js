// Tier-1 customization on the device: verify + apply the signed config (tokens,
// presets, rules) and run the rule engine. A rule like
// `airplane.on -> theme.set("night")` swaps to a preset, with one-step Undo.
import { verifyFiles } from "./verify.js";
import { makeT } from "./lang.js";

const t = makeT({
  "policy.unsigned": { vi: "thay đổi system/policy thiếu chữ ký owner", en: "a system/policy change is missing the owner's signature" },
});

const SYS = new URL("../system/", import.meta.url);

const state = { tokens: null, presets: {}, rules: [], prevTokens: null };

const applyTokens = (tokens) => {
  const root = document.documentElement;
  root.style.setProperty("--bg", tokens.color.bg);
  root.style.setProperty("--fg", tokens.color.fg);
  root.style.setProperty("--accent", tokens.color.accent);
  root.style.fontSize = `${tokens.font.base_size}px`;
};

/**
 * Fetch, verify, and apply the current config. A config that changes
 * system/policy must be owner-signed, else it is refused.
 * @returns {Promise<{ok:boolean, by?:string, reason?:string, missing?:boolean}>}
 */
export const loadConfig = async (bust = "") => {
  const q = bust ? `?b=${encodeURIComponent(bust)}` : "";
  let config;
  try {
    const res = await fetch(new URL("config.json" + q, SYS));
    if (!res.ok) return { ok: false, missing: true }; // no config yet -> use defaults
    config = await res.json();
  } catch {
    return { ok: false, missing: true };
  }
  const v = await verifyFiles(SYS, "config.SHA256SUMS", "config.SIGNATURES", bust);
  if (!v.ok) return { ok: false, reason: v.reason };
  if (config.touchedPolicy && v.by !== "owner") {
    return { ok: false, reason: t("policy.unsigned") };
  }
  state.tokens = config.tokens || state.tokens;
  state.presets = config.presets || {};
  state.rules = config.rules || [];
  if (state.tokens) applyTokens(state.tokens);
  return { ok: true, by: v.by };
};

const parseCall = (s) => {
  const m = s.match(/^([a-z.]+)\("?([^")]*)"?\)/);
  return m ? [m[1], m[2]] : [s, ""];
};
const triggerName = (when) => when.split("(")[0];

/** Fire a trigger; returns { applied } so the shell can offer Undo. */
export const fireTrigger = (trigger) => {
  let applied = false;
  for (const rule of state.rules) {
    if (triggerName(rule.when) !== trigger) continue;
    const [fn, arg] = parseCall(rule.do);
    if (fn === "theme.set" && state.presets[arg]) {
      state.prevTokens = state.tokens;
      applyTokens(state.presets[arg]);
      state.tokens = state.presets[arg];
      applied = true;
    }
    // player.* / notify.* are OS services, out of Step-0 web scope.
  }
  return { applied };
};

export const undo = () => {
  if (!state.prevTokens) return false;
  applyTokens(state.prevTokens);
  state.tokens = state.prevTokens;
  state.prevTokens = null;
  return true;
};

export const currentTokens = () => state.tokens;
