// The ONE place capabilities are declared. A capability's *behaviour* (WIT interface
// + host impl in host-test + the SDK/shell bridge) is still written per-capability —
// that's the real feature. But the repetitive PLUMBING (import whitelist, owner-sign
// on a sensitive gain, which fields are capabilities) is derived from this list, so
// adding a capability is one entry here plus its behaviour — not edits scattered
// across verifyImports/capsOf/installToWeb/requiredSigner.
//
// `granted(caps)` reads a caps object (spec.capabilities OR a stored capsOf result —
// same field shape). `sensitive` caps require an owner signature when newly gained.

/** The protocol's package name: what an app imports its interfaces from (`pai:os/net@0.1.0`). */
export const NS = "pai:os";
/**
 * The name the protocol had until 2026-12-13. Apps built before then still import their interfaces under it.
 * They keep running: every place that hands an app its interfaces offers them under both names (the shell's
 * SDK, the server-side runtimes), and the source of such an app is rewritten to the new name when it is next
 * changed (build/worktree.ts). Remove once no installed app uses it.
 */
export const LEGACY_NS = "khoa:os";
/** An import under the old name, read as the same import under the new one. */
export const canonImport = (name) => (String(name).startsWith(LEGACY_NS + "/") ? NS + String(name).slice(LEGACY_NS.length) : String(name));
/** Offer every interface of an import table under the old name too (same objects). Mutates and returns it. */
export const withLegacyNames = (imports) => {
  for (const k of Object.keys(imports)) if (k.startsWith(NS + "/")) imports[LEGACY_NS + k.slice(NS.length)] ??= imports[k];
  return imports;
};
/** Source text written against the old name, as it reads under the new one (Rust paths, the SDK crate, JS specifiers). */
export const migrateLegacySource = (text) =>
  String(text)
    .replaceAll("khoa:os", "pai:os")
    .replaceAll("khoa::os", "pai::os")
    .replaceAll("khoa_sdk", "pai_sdk")
    .replaceAll("khoa-sdk", "pai-sdk");

export const CAPABILITIES = [
  { name: "ui", import: "pai:os/ui@0.1.0", always: true },
  { name: "view", import: "pai:os/view@0.1.0", always: true },
  { name: "log", import: "pai:os/log@0.1.0", always: true },
  { name: "storage", import: "pai:os/storage@0.1.0", sensitive: true, granted: (c) => c.storage === "own" },
  { name: "notify", import: "pai:os/notify@0.1.0", sensitive: true, granted: (c) => c.notify === true },
  { name: "canvas", import: "pai:os/canvas@0.1.0", sensitive: true, granted: (c) => c.canvas === true },
  { name: "scratch", import: "pai:os/scratch@0.1.0", granted: (c) => c.scratch === true },
  { name: "data", import: "pai:os/data@0.1.0", granted: (c) => !!c.data },
  { name: "ai", import: "pai:os/ai@0.1.0", sensitive: true, granted: (c) => !!c.ai },
  { name: "net", import: "pai:os/net@0.1.0", sensitive: true, granted: (c) => !!c.net },
  { name: "files", import: "pai:os/files@0.1.0", sensitive: true, granted: (c) => !!c.files },
  // external-bucket: OS-mediated access to an OWNER-REGISTERED cloud bucket the app names in its
  // manifest (docs/design/external-bucket.md). SENSITIVE — the owner approves at publish. Creds live in the
  // vault and never reach the app; the app only names keys.
  { name: "bucket", import: "pai:os/bucket@0.1.0", sensitive: true, granted: (c) => !!c.bucket },
  // player: app-controlled media playback (docs/design/player.md). NOT sensitive — it only CONTROLS a media
  // element in-iframe (play/pause/seek) and forwards playback events; the media BYTES are already gated
  // by the files/bucket cap that holds the key. A plain [capabilities.player] declaration grants it.
  { name: "player", import: "pai:os/player@0.1.0", granted: (c) => !!c.player },
  // connector: OS-mediated access to an OWNER-REGISTERED external service (docs/design/connector.md) — an MCP
  // server (first-party or an aggregator) or an OAuth HTTP API the app names in its manifest. SENSITIVE —
  // the owner approves at publish. Tokens/creds live in the vault and never reach the app; the app only
  // names a connector id + (optionally) narrows which tools it may call.
  { name: "connector", import: "pai:os/connector@0.1.0", sensitive: true, granted: (c) => !!c.connector },
  // context: the app receives an owner-APPROVED context pack (no page of its own yet) via context::get(). NOT
  // sensitive at the cap level — the real gate is the OWNER approving the pack's CONTENT (what gets shared);
  // without an approved pack, get() returns "". A plain [capabilities.context] declaration grants the import.
  { name: "context", import: "pai:os/context@0.1.0", granted: (c) => !!c.context },
  // location: where the owner's device is (docs/device.md). SENSITIVE — the owner approves it at publish,
  // and the device asks them again the first time. Coarse (~1 km) unless the manifest says precise = true.
  { name: "location", import: "pai:os/location@0.1.0", sensitive: true, granted: (c) => !!c.location },
  // schedule is a DECLARATION, not an import: the app gains no new interface, it just becomes
  // eligible to be woken on the VM (on_event{source:"schedule"}). No `import` → see allowedImports.
  { name: "schedule", sensitive: true, granted: (c) => !!c.schedule },
  // accepts is a DECLARATION (no import, not sensitive): the kinds this app can RECEIVE from a cross-app
  // drop (docs/share). Listed here so it's a CAP_FIELD → pickCaps keeps it in the published manifest.json
  // (the client reads capabilities.accepts to know which windows are valid drop targets). The drop gesture
  // is the authorization; receiving a dropped reference grants no standing access.
  { name: "accepts", granted: (c) => Array.isArray(c.accepts) && c.accepts.length > 0 },
];

/** Manifest capability field names (everything that isn't an always-on interface). */
export const CAP_FIELDS = CAPABILITIES.filter((c) => !c.always).map((c) => c.name);

/** The set of pai:os imports an app with these caps is allowed to use. */
export const allowedImports = (caps) => {
  const out = new Set();
  // `&& c.import` so a declaration-only capability (schedule) never adds `undefined`.
  for (const c of CAPABILITIES) if (c.import && (c.always || (c.granted && c.granted(caps)))) out.add(c.import);
  return out;
};

/** How often an app's schedule runs, in milliseconds ("30s", "15m", "1h", "2d"); an hour when unreadable. */
export const everyMs = (s) => {
  const m = String(s || "")
    .trim()
    .match(/^(\d+)\s*(s|m|h|d)$/);
  if (!m) return 3600000;
  return Number(m[1]) * { s: 1000, m: 60000, h: 3600000, d: 86400000 }[m[2]];
};

/** The daily limit a capability really has: its own figure, else the default the handlers use (cap-handlers.ts). */
const DAILY_DEFAULT = { ai: 50, net: 1000, files: 1000 };
const dailyCap = (caps, name) => Number(caps?.[name]?.daily_cap) || DAILY_DEFAULT[name];
const strings = (v) => (Array.isArray(v) ? v.map(String) : []);
/** A host list covers a host as the network guard reads it: the host itself, or any name under it. */
const hostCovered = (have, host) => have.some((h) => host === h || host.endsWith("." + h));
/** A key prefix list covers a prefix when one of its entries is that prefix or a start of it. */
const prefixCovered = (have, prefix) => have.some((p) => prefix === p || prefix.startsWith(p));
/** A tool pattern list covers a pattern: the same name, or under a `name*` entry. */
const toolCovered = (have, tool) => have.some((p) => tool === p || (p.endsWith("*") && tool.startsWith(p.slice(0, -1))));

/**
 * The capabilities `next` holds WIDER than `prev` held them: the same capability, reaching more. Until
 * 2026-12-18 only a new capability name and five flags counted, so a change signed by the agent alone (a
 * repair, the nightly improver, any modify) could add a host to the network list, open a whole bucket, take
 * another app's data type, run every 30 seconds instead of daily, or call every tool of a connector
 * (AUDIT.md S27). Each rule below reads the scope the way the handler that enforces it does.
 * @param {Object} prev the capabilities of the installed version
 * @param {Object} next the capabilities of the new one
 * @param {{foreignTypes?: Iterable<string>}} [opts] data types declared by OTHER apps; without it, data is not judged
 * @returns {string[]} capability names, each once
 */
export const widenedScopes = (prev, next, opts = {}) => {
  const p = prev || {},
    n = next || {};
  const out = new Set();
  if (p.net && n.net) {
    if (n.net.open && !p.net.open) out.add("net");
    if (n.net.write && !p.net.write) out.add("net"); // reading a host is not sending to it
    if (n.net.background_write && !p.net.background_write) out.add("net"); // nor is sending while nobody is watching
    if (n.net.images === "any" && p.net.images !== "any") out.add("net");
    // A host the owner never approved. An app that may reach any host already has nothing left to gain here.
    if (!p.net.open && strings(n.net.hosts).some((h) => !hostCovered(strings(p.net.hosts), h))) out.add("net");
    if (dailyCap(n, "net") > dailyCap(p, "net")) out.add("net");
  }
  if (p.ai && n.ai) {
    if (n.ai.tier === "smart" && p.ai.tier !== "smart") out.add("ai"); // the dearer model
    if (dailyCap(n, "ai") > dailyCap(p, "ai")) out.add("ai");
  }
  if (p.files && n.files) {
    for (const k of ["read", "write"])
      if (strings(n.files.shared?.[k]).some((t) => !strings(p.files.shared?.[k]).includes(t))) out.add("files");
    if (dailyCap(n, "files") > dailyCap(p, "files")) out.add("files");
  }
  if (p.bucket && n.bucket) {
    if (n.bucket.name !== p.bucket.name) out.add("bucket");
    // Reading: an empty list is the whole bucket. Writing: an empty list is no writing at all.
    const pr = strings(p.bucket.read),
      nr = strings(n.bucket.read);
    if (pr.length && (!nr.length || nr.some((x) => !prefixCovered(pr, x)))) out.add("bucket");
    if (strings(n.bucket.write).some((x) => !prefixCovered(strings(p.bucket.write), x))) out.add("bucket");
  }
  if (p.schedule && n.schedule && everyMs(n.schedule.every) < everyMs(p.schedule.every)) out.add("schedule");
  if (n.location && n.location.precise && p.location && !p.location.precise) out.add("location"); // exact, not ~1 km
  // A connector's tool list: empty means every tool the owner allowed it.
  const had = new Map(connectorGrants(p).map((g) => [g.name, g.allow.tools]));
  for (const g of connectorGrants(n)) {
    const before = had.get(g.name);
    if (!before || !before.length) continue; // a new connector is a gain (below), and "every tool" cannot widen
    if (!g.allow.tools.length || g.allow.tools.some((t) => !toolCovered(before, t))) out.add("connector");
  }
  // Another app's data: a type some other app declared, that this app did not reach before.
  if (n.data && opts.foreignTypes) {
    const foreign = new Set(opts.foreignTypes);
    for (const k of ["read", "write", "subscribe"])
      if (strings(n.data[k]).some((t) => foreign.has(t) && !strings(p.data?.[k]).includes(t))) out.add("data");
  }
  return [...out];
};

/**
 * Does `next` need the owner's signature, given what `prev` already had? Yes when it holds a sensitive
 * capability `prev` did not, a connector `prev` did not, or any capability wider than before (widenedScopes).
 * @param {Object} prev
 * @param {Object} next
 * @param {{foreignTypes?: Iterable<string>}} [opts]
 * @returns {boolean}
 */
export const gainedSensitive = (prev, next, opts = {}) => {
  if (CAPABILITIES.some((c) => c.sensitive && c.granted && c.granted(next) && !(prev && c.granted(prev)))) return true;
  // A connector the app did not hold before is a new grant too, even when it already held another one.
  const had = new Set(connectorGrants(prev).map((g) => g.name));
  if (connectorGrants(next).some((g) => !had.has(g.name))) return true;
  return widenedScopes(prev, next, opts).length > 0;
};

/**
 * Every connector an app is granted, first one first: [{ name, allow: { tools } }]. One connector is
 * `caps.connector = { name, allow }`; further ones sit in `caps.connector.also`, same shape each.
 * @param {Object} caps
 * @returns {Array<{name:string, allow:{tools:Array<string>}}>}
 */
export const connectorGrants = (caps) => {
  const c = caps && caps.connector;
  if (!c || !c.name) return [];
  const all = [{ name: c.name, allow: c.allow || { tools: [] } }, ...(Array.isArray(c.also) ? c.also : [])];
  const seen = new Set();
  return all
    .filter((g) => g && typeof g.name === "string" && g.name && !seen.has(g.name) && seen.add(g.name))
    .map((g) => ({ name: g.name, allow: { tools: Array.isArray(g.allow?.tools) ? g.allow.tools : [] } }));
};

/** Copy the capability fields that are set, from a spec's capabilities object. */
export const pickCaps = (capabilities = {}) => {
  const out = {};
  for (const f of CAP_FIELDS) if (capabilities[f] !== undefined) out[f] = capabilities[f];
  return out;
};

/**
 * Parse the [capabilities] of a manifest.toml into a caps object — the SINGLE
 * source of truth for what an app is granted (it matches the code the agent
 * actually wrote). Covers the constrained manifest shape the builder/agent emit:
 *   storage = "own" | false ; notify/canvas/scratch = bool
 *   [capabilities.ai]   tier = "fast|smart", daily_cap = N
 *   [capabilities.data] read/write/subscribe = ["type", ...]
 * Returns {} when the section is absent (storage omitted means "no storage").
 */
export const parseManifestCaps = (tomlText) => {
  const text = String(tomlText || "");
  const section = (name) => {
    const re = new RegExp(`\\[${name.replace(".", "\\.")}\\]([\\s\\S]*?)(?:\\n\\[|$)`);
    const m = text.match(re);
    return m ? m[1] : null;
  };
  const scalar = (body, key) => {
    const m = body && body.match(new RegExp(`(?:^|\\n)\\s*${key}\\s*=\\s*("[^"]*"|true|false|\\d+)`));
    if (!m) return undefined;
    const v = m[1];
    if (v === "true") return true;
    if (v === "false") return false;
    if (/^\d+$/.test(v)) return Number(v);
    return v.slice(1, -1);
  };
  const list = (body, key) => {
    const m = body && body.match(new RegExp(`(?:^|\\n)\\s*${key}\\s*=\\s*\\[([^\\]]*)\\]`));
    if (!m) return undefined;
    const items = [...m[1].matchAll(/"([^"]*)"/g)].map((x) => x[1]);
    return items;
  };
  const cap = section("capabilities");
  const out = {};
  if (cap) {
    const storage = scalar(cap, "storage");
    if (storage !== undefined) out.storage = storage;
    for (const k of ["notify", "canvas", "scratch"]) {
      const v = scalar(cap, k);
      if (v !== undefined) out[k] = v;
    }
    // [capabilities] accepts = ["image","file","text",...] — kinds this app can RECEIVE from a cross-app
    // drag-drop (docs/share). Not an import, not sensitive: the user's drop gesture is the authorization;
    // this just lets the shell know which windows are valid drop targets for a given payload kind.
    const acc = list(cap, "accepts");
    if (acc && acc.length) out.accepts = acc;
  }
  const ai = section("capabilities.ai");
  if (ai) out.ai = { tier: scalar(ai, "tier") || "fast", daily_cap: scalar(ai, "daily_cap") || 0 };
  const net = section("capabilities.net");
  if (net)
    out.net = {
      hosts: list(net, "hosts") || [],
      daily_cap: scalar(net, "daily_cap") || 0,
      // Broad-net opt-ins (owner-approved; see feedback-pai-os-broad-net-risk). images="any" → <img> from any
      // https host (LOW risk, GET-only, response unreadable). open=true → net.get/post to ANY PUBLIC host (HIGH
      // risk, a real exfil channel — still SSRF-guarded in net.mjs). For aggregators whose target hosts are
      // unbounded/user-supplied and can't be enumerated at build time.
      images: scalar(net, "images") === "any" ? "any" : "",
      open: scalar(net, "open") === true,
      // write = true → net::request may also POST/PUT/PATCH/DELETE to the approved hosts (book, submit,
      // change something there). Without it the app can only read. Owner-approved like the flags above.
      ...(scalar(net, "write") === true ? { write: true } : {}),
      // background_write = true → a scheduled run (nobody watching) may send too. Without it a background run
      // only reads. Meaningful only with write; owner-approved like the flags above.
      ...(scalar(net, "write") === true && scalar(net, "background_write") === true ? { background_write: true } : {}),
    };
  const files = section("capabilities.files");
  if (files) {
    out.files = { daily_cap: scalar(files, "daily_cap") || 0, shared: { read: [], write: [] } };
    const sh = section("capabilities.files.shared");
    if (sh) out.files.shared = { read: list(sh, "read") || [], write: list(sh, "write") || [] };
  }
  const sched = section("capabilities.schedule");
  if (sched) out.schedule = { every: scalar(sched, "every") || "1h" };
  // [capabilities.bucket] name="<registered bucket id>"; read/write optional prefix narrowing
  // (omit = whole bucket, owner's risk). name is required.
  const bucket = section("capabilities.bucket");
  if (bucket) {
    const name = scalar(bucket, "name");
    if (name) out.bucket = { name, read: list(bucket, "read") || [], write: list(bucket, "write") || [] };
  }
  // [capabilities.player] is a plain declaration (no sub-fields) — the app just controls its media element.
  const player = section("capabilities.player");
  if (player) out.player = true;
  // [capabilities.context] is a plain declaration — the app receives its owner-approved context pack.
  const context = section("capabilities.context");
  if (context) out.context = true;
  // [capabilities.location] — optional precise = true (exact position; without it the app gets ~1 km).
  const location = section("capabilities.location");
  if (location != null) out.location = { precise: scalar(location, "precise") === true };
  // [capabilities.connector] name="<registered connector id>"; tools optional (narrows which tools the app
  // may call — intersected server-side with the registry's own allow). name is required.
  // An app that needs MORE than one adds a table per extra connector: [capabilities.connector.<id>] tools=[...].
  const connector = section("capabilities.connector");
  const grants = [];
  const first = connector && scalar(connector, "name");
  if (first) grants.push({ name: first, allow: { tools: list(connector, "tools") || [] } });
  for (const m of text.matchAll(/\[capabilities\.connector\.([a-z0-9][a-z0-9-]*)\]([\s\S]*?)(?=\n\[|$)/g)) {
    if (!grants.some((g) => g.name === m[1])) grants.push({ name: m[1], allow: { tools: list(m[2], "tools") || [] } });
  }
  if (grants.length) out.connector = { ...grants[0], ...(grants.length > 1 ? { also: grants.slice(1) } : {}) };
  const data = section("capabilities.data");
  if (data) {
    out.data = {};
    for (const k of ["read", "write", "subscribe"]) {
      const l = list(data, k);
      // Strip RESERVED (OS/owner-owned) types: data grants are per-TYPE with no per-owner filter, so a
      // grant on e.g. `note` would expose the owner's MEMORY + other apps' notes. Apps may only grant on
      // their OWN types, never these system/private ones. (Defense also repeated in server appGrants.)
      if (l) out.data[k] = l.filter((t) => !RESERVED_DATA_TYPES.has(String(t)));
    }
  }
  return out;
};

/**
 * The reserved types a manifest asks a data grant on (they are dropped by parseManifestCaps). A build is sent
 * back to fix them: dropped silently, the app ended up with a data grant on nothing and nowhere to keep its
 * records.
 * @param {string} tomlText
 * @returns {string[]}
 */
export const reservedDataTypesIn = (tomlText) => {
  const m = String(tomlText || "").match(/\[capabilities\.data\]([\s\S]*?)(?:\n\[|$)/);
  if (!m) return [];
  const named = [...m[1].matchAll(/"([^"]*)"/g)].map((x) => x[1]);
  return [...new Set(named.filter((t) => RESERVED_DATA_TYPES.has(t)))];
};

// Entity types an app's `data` capability can NEVER touch — they hold the owner's private data or OS
// internals, and data grants don't filter by owner. (docs/security-claims.md section 1; red-team finding #1.)
export const RESERVED_DATA_TYPES = new Set(["note", "file", "shell", "workspace", "utterance", "skin", "presentation", "request", "job"]);

/**
 * Data grants with the owner's own types taken out: what an app or a service may really be handed, whatever
 * its manifest or its approved envelope lists.
 * @param {{read?: string[], write?: string[], subscribe?: string[]}|null|undefined} grants
 */
export const withoutReservedTypes = (grants) => {
  const clean = (a) => (Array.isArray(a) ? a.filter((t) => !RESERVED_DATA_TYPES.has(String(t))) : []);
  return { read: clean(grants?.read), write: clean(grants?.write), subscribe: clean(grants?.subscribe) };
};
