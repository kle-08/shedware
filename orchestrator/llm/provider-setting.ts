// The owner's choice of provider, made in the chat's model picker (issue #185, step 5): one place to change, and every
// kind of work follows (models.ts). It is kept as `os` in providers.json, the file the owner may also write by hand.
//
// What the assistant is told and shows goes to this provider, so a change of place is signed by the owner's device, as
// a new key is. A key belongs to the address it was entered for: its name in the vault is made from that address, here,
// and a request can not name another one. Else a session alone could have any secret of the vault sent anywhere.
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { isIPv4 } from "node:net";
import { paths } from "../config/paths.ts";
import { badSignature } from "../lib/fail.ts";
import { writeJsonAtomic } from "../lib/json-file.ts";
import { isPaired, verifyDevice } from "../security/devices.ts";
import { readVaultSecret, updateVault } from "../security/vault.ts";
import { OPENAI_BASE } from "./llm.mjs";
import {
  ANTHROPIC_KEYS,
  CLI,
  belongs,
  OPENAI_KEYS,
  type OsProvider,
  openAiKeyNames,
  providerFixed,
  providersFile,
  resolveOsProvider,
  usualModel,
} from "./models.ts";
import { tryModel } from "./try-model.ts";

type Deps = { logActivity: (kind: string, text: string) => void; tx: (key: string, vars?: Record<string, unknown>) => string };
type Wanted = { os: OsProvider; key?: string };

const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");

const PROVIDERS = [CLI, "anthropic", "openai"];

/** The server a line is about: two lines with the same one share a key. */
const placeOf = (o: { provider: string; base_url?: string }): string =>
  o.provider === "openai" ? `openai ${tidyBase(o.base_url || "") || OPENAI_BASE}` : o.provider;

/** The address as the requests need it: what is copied from a manual often has more. "" for OpenAI's own. */
const tidyBase = (v: string): string => {
  const base = v
    .trim()
    .replace(/\/+$/, "")
    .replace(/\/(chat\/completions|models)$/, "")
    .replace(/\/+$/, "");
  return base === OPENAI_BASE ? "" : base;
};

/** A machine of the owner's own, which a request reaches without crossing the internet. */
const isNear = (host: string): boolean =>
  isIPv4(host)
    ? /^(127|10|192\.168|172\.(1[6-9]|2\d|3[01])|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7]))\./.test(host)
    : /^(\[(::1|f[cd][0-9a-f]{2}:.*)\]|[^.:]+|.+\.(localhost|local|internal|lan|home\.arpa))$/i.test(host);

/** Why requests, with a key and what the owner writes, are not sent to this address; null when they may be. */
export const baseProblem = (base: string): "format" | "plain" | null => {
  let u: URL;
  try {
    u = new URL(base);
  } catch {
    return "format";
  }
  if (!/^https?:$/.test(u.protocol) || u.username || u.password || u.search || u.hash || base.length > 300) return "format";
  return u.protocol === "http:" && !isNear(u.hostname) ? "plain" : null;
};

/** The vault names of a provider's key, in the order they are read. A server's: its host, for the owner to read, and a
 *  mark of its whole address, since one host may have several customers. */
const keyNamesOf = ({ provider, base_url }: { provider: string; base_url?: string }): string[] =>
  provider === "anthropic"
    ? ANTHROPIC_KEYS
    : provider !== "openai"
      ? []
      : base_url
        ? [`MODEL_KEY.${new URL(base_url).host.replace(/[^a-z0-9.-]/gi, "_").slice(0, 80)}.${sha256(tidyBase(base_url)).slice(0, 8)}`]
        : OPENAI_KEYS;
const inVault = (names: string[]) => names.find((n) => typeof readVaultSecret(n) === "string" && readVaultSecret(n));
/** The names a line's key is looked for under. */
const namesFor = (o: OsProvider): string[] => (o.provider === "openai" ? openAiKeyNames(o.key_name) : keyNamesOf(o));

/** Every line of providers.json that is about a server. */
const linesOf = (file: any): any[] =>
  [
    file.os,
    ...Object.values(file.kept || {}).map((k: any) => k?.os),
    ...Object.values(file.work || {}),
    ...Object.values(file.tiers || {}),
  ].filter((l) => l && typeof l === "object");
/** The key names those lines give, for the owner's list of keys. */
export const modelKeyNames = (): string[] => [
  ...new Set(
    linesOf(providersFile()).flatMap((l) => (typeof l.key_name === "string" && !OPENAI_KEYS.includes(l.key_name) ? [l.key_name] : [])),
  ),
];

/** What the picker is shown. No key, and no key's name. */
export const providerNow = () => {
  const file = providersFile();
  const os = resolveOsProvider();
  const places = new Map<string, OsProvider>();
  for (const o of [os, ...linesOf({ os: file.os, kept: file.kept }), ...PROVIDERS.map((provider) => ({ provider }))])
    if (PROVIDERS.includes(o.provider) && !places.has(placeOf(o))) places.set(placeOf(o), o);
  const show = (o: OsProvider) => ({
    provider: o.provider,
    model: o.model || "",
    usual: o.provider === CLI || o.base_url ? "" : usualModel(o.provider),
    baseUrl: tidyBase(o.base_url || ""),
    sees: o.sees || "",
    context: o.context || 0,
    keySet: !!inVault(namesFor(o)),
  });
  return {
    ok: true as const,
    /** Set in the environment (a Docker .env): that cannot be changed from here. */
    fixed: providerFixed(),
    now: show(os),
    places: [...places.values()].map(show),
    /** Kinds of work with a line of their own, which does not follow this choice. */
    own: [
      ...Object.keys(file.work || {}).filter((k) => !belongs(file.work[k] || {}, os)),
      ...Object.keys(file.tiers || {}).map((k) => `ai ${k}`),
    ],
  };
};

/** What the shell asks for, checked. */
export const wantedProvider = (body: any): ({ ok: true } & Wanted) | { ok: false; error: string; vars?: Record<string, unknown> } => {
  const no = (error: string, vars?: Record<string, unknown>) => ({ ok: false as const, error: `err.provider.${error}`, vars });
  const text = (v: unknown) => (typeof v === "string" ? v.trim() : "");
  const provider = text(body?.provider);
  if (!PROVIDERS.includes(provider)) return no("unknown");
  if (provider === CLI) return { ok: true, os: { provider } };
  const base = provider === "openai" ? tidyBase(text(body.baseUrl)) : "";
  const bad = base && baseProblem(base);
  if (bad) return no(bad);
  const model = text(body.model);
  const sees = text(body.sees);
  if (base && !model) return no("model");
  if ([model, sees].some((m) => m && !/^[\x21-\x7e]{1,200}$/.test(m))) return no("model");
  // (What is no number is refused, not dropped: "32k" was saved as no size at all, and reported as saved.)
  const sized = body.context !== undefined && body.context !== null && String(body.context).trim() !== "" && Number(body.context) !== 0;
  const context = sized ? Number(body.context) : 0;
  if (sized && !(Number.isInteger(context) && context >= 4000 && context <= 10_000_000)) return no("context");
  const key = text(body.key);
  if (key && !/^[\x21-\x7e]{1,8192}$/.test(key)) return no("key");
  const os: OsProvider = {
    provider,
    ...(model ? { model } : {}),
    ...(base ? { base_url: base } : {}),
    ...(sees && sees !== model ? { sees } : {}),
    ...(context ? { context } : {}),
  };
  // The line that is there for this server is written as it was, with the key it names; for a new one the key is looked
  // for under the server's name.
  const file = providersFile();
  const there = linesOf({ os: resolveOsProvider(), kept: file.kept }).find((l) => placeOf(l) === placeOf(os));
  if (there?.base_url) os.base_url = there.base_url;
  if (there && !key) {
    if (there.key_name !== undefined) os.key_name = there.key_name;
  } else if (base) {
    const own = keyNamesOf(os)[0]!;
    os.key_name = key || inVault([own]) ? own : null;
  }
  return { ok: true, os, ...(key ? { key } : {}) };
};

/** What the device signs: where everything goes from now on, and the key that goes there. */
const messageOf = ({ os, key }: Wanted): string => `model-provider:${placeOf(os)}:${key ? sha256(key) : ""}`;

export const createProviderSetting = ({ logActivity, tx }: Deps) => {
  const file = () => paths.keyDir("providers.json");
  /** The file, to be written back: one that can not be read is not written over. */
  const forWriting = (): any | null => {
    if (!existsSync(file())) return {};
    try {
      const v = JSON.parse(readFileSync(file(), "utf8"));
      return v && typeof v === "object" && !Array.isArray(v) ? v : null;
    } catch {
      return null;
    }
  };

  const handleGetProvider = () => providerNow();

  const handleTryProvider = async (body: any) => {
    const w = wantedProvider(body);
    if (!w.ok) return { ok: false, error: tx(w.error, w.vars) };
    return { ok: true, ...(await tryModel({ ...w.os, ...(w.key ? { key: w.key } : {}) })) };
  };

  /** What would be saved, for the device to sign: the address as it will be used, and whether it is another place. */
  const handleCheckProvider = (body: any) => {
    const w = wantedProvider(body);
    if (!w.ok) return { ok: false, error: tx(w.error, w.vars) };
    return { ok: true, place: placeOf(w.os), baseUrl: w.os.base_url || "", moved: placeOf(resolveOsProvider()) !== placeOf(w.os) };
  };

  const handleSetProvider = (body: any) => {
    if (providerFixed()) return { ok: false, error: tx("err.provider.fixed") };
    const w = wantedProvider(body);
    if (!w.ok) return { ok: false, error: tx(w.error, w.vars) };
    const all = forWriting();
    if (!all) return { ok: false, error: tx("err.provider.file") };
    const before = resolveOsProvider();
    const moved = placeOf(before) !== placeOf(w.os);
    if (moved || w.key) {
      if (!isPaired()) return { ok: false, error: "no paired device" };
      if (!verifyDevice(messageOf(w), body.signature)) return badSignature();
    }
    if (w.key) {
      const names = keyNamesOf(w.os);
      try {
        updateVault((cur) => {
          cur[names.find((n) => cur[n]) || (w.os.provider === "anthropic" ? "ANTHROPIC" : names[0]!)] = w.key;
        });
      } catch {
        return { ok: false, error: tx("err.vault.unreadable") };
      }
    }
    if (moved) {
      // Lines that belong to the provider that was the default (models.ts `belongs`) run on its server, with its key and
      // often its model: the new one knows none of that. They are kept with it, and come back with it.
      // A line that says everything itself is the owner's choice whatever the default is, and stays: its provider, its
      // model and, for a server, its address and key. (One that left any of these to the default would run on the new
      // server, or stand alone without its key.)
      const work = Object.entries<any>(all.work || {});
      const complete = (l: any) =>
        !!l.provider && !!l.model && (l.provider !== "openai" || (l.base_url ? l.key_name !== undefined : !before.base_url));
      const alone = work.filter(([, l]) => l && belongs(l, before) && !complete(l));
      const kept = { ...all.kept, [placeOf(before)]: { os: before, work: Object.fromEntries(alone) } };
      const back = kept[placeOf(w.os)] || {};
      delete kept[placeOf(w.os)];
      all.kept = kept;
      // A line that says "openai" with no address meant OpenAI itself. Beside a default that is another server with
      // OpenAI's interface it would be taken for that server's: it is given OpenAI's address and key, and keeps its meaning.
      const others = work
        .filter((e) => !alone.includes(e))
        .map(([kind, l]): [string, any] => {
          if (l?.provider !== "openai" || l.base_url) return [kind, l];
          // (While OpenAI was the default, the line had the default's key.)
          const key = l.key_name || (before.provider === "openai" && !before.base_url ? before.key_name : undefined);
          if (w.os.provider === "openai" && w.os.base_url)
            return [kind, { ...l, base_url: OPENAI_BASE, key_name: key || inVault(OPENAI_KEYS) || OPENAI_KEYS[0] }];
          return [kind, key ? { ...l, key_name: key } : l];
        });
      all.work = { ...back.work, ...Object.fromEntries(others) };
      if (w.os.provider === CLI && back.os) w.os = back.os;
    } else if (w.os.provider === CLI) w.os = before;
    all.os = w.os;
    writeJsonAtomic(file(), all, { indent: 2, mode: 0o600 });
    logActivity("settings", `Model: ${placeOf(w.os)}${w.os.model ? ` · ${w.os.model}` : ""}`);
    return handleGetProvider();
  };
  return { handleGetProvider, handleCheckProvider, handleTryProvider, handleSetProvider };
};
