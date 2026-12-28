// The vault as the OWNER sees it: every key NAME something has declared (a service, a connector, a bucket, an
// app's network host), whether it is set, who uses it, and whether the owner may change it. Names only — a
// value never enters this module. The same list is the write allowlist. A name that is not on it is set only as a
// NEW key (newNameProblem), which never overwrites an entry and never takes a name the OS manages itself.
import { authSecretNames, providerKeyName, providerKeySpellings } from "../integrations/net.mjs";
import { secretNames as mcpSecretNames } from "../integrations/mcps.mjs";
import { makeT } from "../i18n/i18n.mjs";
import { MESSAGES } from "../i18n/messages/core.mjs";

const t = makeT(MESSAGES);

/**
 * @typedef {Object} VaultItem
 * @property {string} name
 * @property {boolean} set          a value is in the vault
 * @property {boolean} required     its user does not work without it (false = an optional API key)
 * @property {null|"generated"|"system"|"unused"} locked  why the owner cannot SET it here (null = may);
 *           "unused" = a leftover nothing reads, which may still be deleted
 * @property {boolean} refreshed    an OAuth token the OS rewrites itself (still enterable: the first one, or after a revoke)
 * @property {Array<{kind:"service"|"connector"|"bucket"|"app"|"os", id:string, name?:string}>} users
 */

// Keys the OS itself reads (not an app or service): the model providers and web search. Each accepts a few
// spellings; the one already in the vault is shown, else the first. `nameKey` = a label that follows the OS
// language (looked up when the catalog is built); `name` = one that reads the same in every language.
const OS_KEYS = [
  { id: "openai", name: "model OpenAI", names: ["OPENAI", "OPENAI_API_KEY", "openai"] },
  { id: "anthropic", name: "model Anthropic", names: ["ANTHROPIC", "ANTHROPIC_API_KEY", "anthropic"] },
  { id: "tavily", nameKey: "vault.tavily", names: ["TAVILY", "TAVILY_API_KEY", "tavily"] },
  // The picture maker's image model (integrations/picture-maker.ts reads the same names).
  { id: "gemini", nameKey: "vault.pictures", names: ["GEMINI", "GEMINI_API_KEY", "gemini"] },
  // Dictation's speech model (integrations/speech.ts reads the same names).
  { id: "groq", nameKey: "vault.speech", names: ["GROQ", "GROQ_API_KEY", "groq"] },
];
// The OS file store keeps its settings as ONE structured entry ("r2"). Its two credentials can be rotated
// from here as "r2.<field>"; where it points (endpoint, bucket) cannot — changing that orphans every file —
// so the entry as a whole is not listed.
export const R2_FIELDS = ["access_key_id", "secret_access_key"];

/**
 * @param {Object} a
 * @param {Map<string,"string"|"other">} a.present  names in the vault file → the type of their value
 * @param {Array<{id:string, envelope:Object}>} [a.services]
 * @param {Array<Object>} [a.mcps]        MCP connector records
 * @param {Array<Object>} [a.connectors]  OAuth connector records (auth.secret_refs)
 * @param {Array<Object>} [a.buckets]     bucket records (secretRefs)
 * @param {Array<{id:string, name?:string, hosts:string[]}>} [a.apps]
 * @param {string[]} [a.models]  the key names that providers.json gives its model servers
 * @returns {VaultItem[]}
 */
export const vaultCatalog = ({ present, services = [], mcps = [], connectors = [], buckets = [], apps = [], models = [] }) => {
  const items = new Map();
  const add = (name, user, { required = true, locked = null, refreshed = false } = {}) => {
    if (!name || typeof name !== "string") return;
    const it = items.get(name) || { name, set: false, required: false, locked: null, refreshed: false, users: [] };
    if (!it.users.some((u) => u.kind === user.kind && u.id === user.id)) it.users.push(user);
    it.required = it.required || required;
    it.locked = it.locked || locked; // locked by ANY declarer stays locked
    it.refreshed = it.refreshed || refreshed;
    items.set(name, it);
  };
  for (const s of services) {
    const env = s.envelope || {};
    const user = { kind: "service", id: s.id };
    // A catalog backing store (Postgres…) gets its password generated; replacing it by hand locks the store
    // out of its own data, so the name is shown but not editable — also for the services that share it.
    for (const n of env.secrets || []) add(n, user, { locked: env.catalog ? "generated" : null });
    // The spelling already in the vault, else the preferred one (as for an app's host below): the owner may have
    // stored the key ahead of the service, and it must not read as unused.
    for (const h of env.net || []) if (providerKeyName(h)) add(authSecretNames(h).find((n) => present.has(n)) || providerKeyName(h), user);
  }
  for (const rec of mcps) for (const n of mcpSecretNames(rec)) add(n, { kind: "connector", id: rec.id });
  for (const rec of connectors) {
    const sr = rec.auth?.secret_refs || {};
    const user = { kind: "connector", id: rec.id };
    add(sr.client_id, user);
    add(sr.client_secret, user);
    add(sr.access_token, user, { refreshed: true });
    add(sr.refresh_token, user, { refreshed: true });
  }
  for (const rec of buckets) {
    const user = { kind: "bucket", id: rec.id };
    add(rec.secretRefs?.accessKey, user);
    add(rec.secretRefs?.secretKey, user);
  }
  for (const a of apps) {
    for (const h of a.hosts || []) {
      const names = authSecretNames(h);
      // A provider may accept more than one name; show the one already in the vault, else the preferred one.
      add(names.find((n) => present.has(n)) || names[0], { kind: "app", id: a.id, name: a.name }, { required: providerKeyName(h) != null });
    }
  }
  for (const k of OS_KEYS)
    add(
      k.names.find((n) => present.has(n)) || k.names[0],
      { kind: "os", id: k.id, name: k.nameKey ? t(k.nameKey) : k.name },
      { required: false },
    );
  for (const name of models) add(name, { kind: "os", id: "model", name: t("vault.model") }, { required: false });
  if (present.has("r2")) {
    const user = { kind: "os", id: "files", name: t("vault.r2") };
    for (const f of R2_FIELDS) add(`r2.${f}`, user);
  }
  for (const it of items.values()) {
    it.set = present.has(it.name);
    if (it.set && present.get(it.name) !== "string") it.locked = it.locked || "system"; // a structured entry, not a typed key
  }
  // What is in the vault but read by nothing the OS knows of: a leftover (a mistyped name, a removed app's
  // key). Listed so the owner sees the whole vault; it cannot be set, only deleted.
  // The "r2" entry itself is not a row: its two credentials above are what the owner can act on.
  for (const [name, type] of present)
    if (!items.has(name) && name !== "r2")
      items.set(name, { name, set: true, required: false, locked: type === "string" ? "unused" : "system", refreshed: false, users: [] });
  const rank = (it) => (it.required && !it.set ? 0 : it.locked === "unused" ? 4 : it.locked === "system" ? 3 : it.set ? 1 : 2);
  return [...items.values()].sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name));
};

/**
 * May the owner store a key under this name, which nothing has declared yet? It is then listed as unused until an
 * app, a service or a connector declares it. Null when it may; else why not:
 * `format` not a name; `system` the OS manages that name;
 * `net`    the key of a host. It would go out at once with the requests of an app that may already reach the host
 *          (or one above it), so it is set on the row that the app's approval makes, not ahead of it;
 * `taken`  it is on the list already, or another spelling of a key that is (OPENAI, OPENAI_API_KEY): both are read,
 *          and the new one could win over the one in use.
 * @param {string} name
 * @param {VaultItem[]} items
 * @param {string[]} generated  the names of secrets the OS makes itself (the catalog services')
 * @returns {null|"format"|"system"|"net"|"taken"}
 */
export const newNameProblem = (name, items, generated = []) => {
  if (/^net:/i.test(name)) return "net";
  if (!/^[A-Za-z][A-Za-z0-9._-]{0,99}$/.test(name)) return "format";
  if (/^r2(\.|$)/i.test(name) || generated.includes(name)) return "system";
  const same = [...OS_KEYS.map((k) => k.names), ...providerKeySpellings()].filter((names) => names.includes(name)).flat();
  return items.some((x) => x.name === name || same.includes(x.name)) ? "taken" : null;
};

/** May the owner set / replace this name from the OS? */
export const vaultWritable = (items, name) => {
  const it = items.find((x) => x.name === name);
  return !!it && !it.locked;
};
