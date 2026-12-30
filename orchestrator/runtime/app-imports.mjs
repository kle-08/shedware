// Shared pai:os import construction for SERVER-SIDE WASM runs (the schedule runtime and the playtest
// harness). This mirrors the import map built in host-web/js/sdk.js `start()`, constructed only for the
// app's granted caps. Factoring it here (instead of copy-pasting into each worker) keeps the two
// server-side runtimes on ONE mediation surface, so a playtest "green" verdict reflects the same
// enforcement the real schedule/client path uses and the two cannot silently drift apart.
//
// The caller injects the parts that differ between runtimes:
//   - `ui`      : { render, present, frame } handlers. schedule drops them (no display); playtest captures.
//   - `nowIso`  : timestamp source. schedule uses real time; playtest a virtual clock (determinism).
//   - `entId`   : entity-id generator. schedule random; playtest a seeded counter (determinism).
//   - `rid`     : request-id generator for net/ai/files.
//   - `pending` : the Set of in-flight request ids the worker drains to decide quiescence.
// Everything else (storage/scratch/notify/data/net/ai/files semantics + the 64KB-ish caps) is identical.

/**
 * @param {Object} cfg
 * @param {Function} cfg.post       postMessage to the main thread
 * @param {Object}   cfg.caps       granted capabilities
 * @param {Object}   [cfg.storage]  seed KV { key: Uint8Array | number[] }
 * @param {Array}    [cfg.entities] entity snapshot the app may read
 * @param {number}   [cfg.valueMax]
 * @param {Set}      cfg.pending    request ids the app is awaiting (net/ai/files)
 * @param {Function} cfg.rid        (prefix) => unique request id
 * @param {Function} cfg.entId      () => a new entity id
 * @param {Function} cfg.nowIso     () => ISO timestamp for created_at/updated_at
 * @param {Object}   [cfg.ui]       { render, present, frame } handlers (default no-op)
 * @param {string}   [cfg.createdBy] provenance.created_by on commits (default "schedule")
 * @param {Object}   [cfg.decls]    declared shapes of data types, by type name (data/contracts.ts): a commit
 *                                  that does not fit is refused here as the real store refuses it
 * @returns {Object} the pai:os imports map
 */
import { withLegacyNames } from "./capabilities.mjs";
import { checkRecord, parseDataTypes } from "../data/contracts.ts";
import { readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * The data types an app declares, read from the manifest.toml next to the bundle's web/ folder. {} when there
 * is none (an installed copy carries no manifest.toml) — then nothing is checked, as before.
 * @param {string} webDir
 * @returns {Object}
 */
export const declsNear = (webDir) => {
  try {
    return parseDataTypes(readFileSync(join(webDir, "..", "manifest.toml"), "utf8")).types;
  } catch {
    return {}; // no manifest beside the bundle
  }
};

export const buildImports = ({
  post,
  caps,
  storage = {},
  entities = [],
  valueMax = 65536,
  pending,
  rid,
  entId,
  nowIso,
  ui = {},
  createdBy = "schedule",
  context = "",
  decls = {},
}) => {
  const noop = () => {};
  const imports = {
    // No real display on the VM: the schedule runtime drops these; the playtest harness captures them.
    "pai:os/ui": { render: ui.render || noop },
    "pai:os/view": { present: ui.present || noop },
    "pai:os/canvas": { present: ui.frame || noop },
    "pai:os/log": {
      write(level, message) {
        post({ type: "log", level, message: String(message).slice(0, 2000) });
      },
    },
  };

  if (caps.storage === "own") {
    const mem = new Map();
    for (const k of Object.keys(storage)) {
      // snapshot values cross the thread boundary as plain arrays/Buffers → normalise to Uint8Array
      const v = storage[k];
      mem.set(k, v instanceof Uint8Array ? v : new Uint8Array(v));
    }
    imports["pai:os/storage"] = {
      get(key) {
        return mem.has(key) ? mem.get(key) : undefined;
      },
      put(key, value) {
        const u = value instanceof Uint8Array ? value : new Uint8Array(value);
        if (u.length > valueMax) return { tag: "err", val: `value too large: ${u.length} > ${valueMax}` };
        mem.set(key, u);
        post({ type: "storage-write", key, value: u });
      },
      delete(key) {
        mem.delete(key);
        post({ type: "storage-write", key, value: null });
      },
      // jco camelCases the multi-word WIT method `list-keys` → `listKeys`; it destructures that exact
      // name at instantiation, so we MUST expose both spellings (sdk.js does the same) or the app traps
      // with "unexpectedly undefined instance import 'listKeys'" before init even runs.
      "list-keys": storageListKeys,
      listKeys: storageListKeys,
    };
    function storageListKeys(prefix, cursor, limit) {
      let keys = [...mem.keys()].filter((k) => k.startsWith(prefix)).sort();
      let start = cursor ? keys.findIndex((k) => k > cursor) : 0;
      if (start < 0) start = keys.length;
      const page = keys.slice(start, start + Math.min(limit >>> 0, 1000));
      const next = start + page.length < keys.length ? page[page.length - 1] : undefined;
      return { keys: page, cursor: next };
    }
  }

  if (caps.scratch === true) {
    const smem = new Map();
    imports["pai:os/scratch"] = {
      get(key) {
        const v = smem.get(key);
        return v !== undefined ? v : undefined;
      },
      set(key, value) {
        const s = String(value);
        if (s.length > valueMax) return { tag: "err", val: `value too large: ${s.length} > ${valueMax}` };
        smem.set(key, s);
      },
      delete(key) {
        smem.delete(key);
      },
    };
  }

  if (caps.notify === true) {
    imports["pai:os/notify"] = {
      post(title, body) {
        post({ type: "notify", title: String(title).slice(0, 200), body: String(body).slice(0, 2000) });
      },
    };
  }

  // Shared entity store: reads served from the snapshot the main thread loaded (the app's granted read
  // types); commits apply to the local snapshot AND are mirrored to the main thread.
  if (caps.data) {
    let snap = entities.slice();
    imports["pai:os/data"] = {
      query(filter) {
        let f = {};
        try {
          f = JSON.parse(filter);
        } catch {
          return { tag: "err", val: "bad filter json" };
        }
        let items = snap.filter((e) => e.type === f.type && e.status === "active");
        for (const [k, v] of Object.entries(f.where || {})) items = items.filter((e) => e.data[k] === v);
        const limit = Math.min(Math.max(Number(f.limit) || 100, 1), 1000);
        return JSON.stringify({ items: items.slice(0, limit), cursor: null });
      },
      get(id) {
        const e = snap.find((x) => x.id === id);
        return e ? JSON.stringify(e) : undefined;
      },
      commit(ops) {
        let list;
        try {
          list = JSON.parse(ops);
        } catch {
          return { tag: "err", val: "bad ops json" };
        }
        // Checked as the real store checks it (docs/data-contracts.md): one record that does not fit its declared
        // type refuses the whole commit. Without this a headless run accepted any shape, so an app that wrote
        // against its own declaration passed every check and lost its data on the owner's screen.
        for (const op of Array.isArray(list) ? list : []) {
          const cur = op && op.kind === "patch" ? snap.find((x) => x.id === op.id) : null;
          const type = op && op.kind === "create" ? op.type : cur ? cur.type : null;
          if (!type || !decls[type]) continue;
          const bad = checkRecord(decls[type], op.kind === "create" ? op.data || {} : { ...cur.data, ...(op.patch || {}) });
          if (bad) return { tag: "err", val: `${type}: ${bad}` };
        }
        const results = [];
        const iso = nowIso();
        for (const op of list) {
          if (op.kind === "create") {
            op.id = op.id || entId();
            snap.push({
              id: op.id,
              type: op.type,
              type_version: op.type_version || 1,
              data: op.data || {},
              links: op.links || [],
              provenance: { created_by: createdBy },
              status: "active",
              created_at: iso,
              updated_at: iso,
            });
            results.push({ id: op.id, ok: true });
          } else if (op.kind === "patch") {
            const e = snap.find((x) => x.id === op.id);
            if (e) Object.assign(e.data, op.patch || {});
            results.push({ id: op.id, ok: true });
          } else if (op.kind === "archive") {
            const e = snap.find((x) => x.id === op.id);
            if (e) e.status = "archived";
            results.push({ id: op.id, ok: true });
          } else {
            results.push({ ok: false });
          }
        }
        post({ type: "data-commit", ops: list });
        return JSON.stringify({ results });
      },
      subscribe() {
        return "{}";
      },
    };
  }

  if (caps.ai) {
    imports["pai:os/ai"] = {
      ask(prompt) {
        const p = String(prompt);
        if (p.length > 32768) return { tag: "err", val: `prompt too large: ${p.length} > 32768` };
        const id = rid("ai-");
        pending.add(id);
        post({ type: "ai-ask", id, prompt: p });
        return id;
      },
    };
  }

  if (caps.net) {
    imports["pai:os/net"] = {
      get(url) {
        const u = String(url);
        if (u.length > 2048) return { tag: "err", val: `url too large: ${u.length} > 2048` };
        const id = rid("net-");
        pending.add(id);
        post({ type: "net-get", id, url: u });
        return id;
      },
      // A request with a method, the app's own headers and a body (JSON, see world.wit). The driver decides
      // whether this app may write; here only the size is checked, as in the browser SDK.
      request(req) {
        const r = String(req);
        if (r.length > 300000) return { tag: "err", val: `request too large: ${r.length} > 300000` };
        const id = rid("net-");
        pending.add(id);
        post({ type: "net-request", id, req: r });
        return id;
      },
    };
  }

  if (caps.files) {
    imports["pai:os/files"] = {
      put(key, content) {
        const id = rid("file-");
        pending.add(id);
        post({ type: "file-op", id, op: "put", key: String(key), content: String(content) });
        return id;
      },
      get(key) {
        const id = rid("file-");
        pending.add(id);
        post({ type: "file-op", id, op: "get", key: String(key) });
        return id;
      },
      delete(key) {
        const id = rid("file-");
        pending.add(id);
        post({ type: "file-op", id, op: "delete", key: String(key) });
        return id;
      },
      "list-keys": fileListKeys,
      listKeys: fileListKeys, // jco camelCases list-keys (see storage note above)
      // A picker or the camera needs the owner at the screen; a run on the VM has nobody there. The app gets a
      // plain error it can show or ignore. Missing, these made instantiate() fail for EVERY run of an app that
      // merely imports them ("unexpectedly undefined instance import 'requestPhoto'" — the freelance run).
      "request-upload": noOneThere,
      requestUpload: noOneThere,
      "request-photo": noOneThere,
      requestPhoto: noOneThere,
    };
    function noOneThere() {
      return { tag: "err", val: "nobody is at the screen during this run: ask for a file or a photo while the owner uses the app" };
    }
    function fileListKeys(prefix) {
      const id = rid("file-");
      pending.add(id);
      post({ type: "file-op", id, op: "list", prefix: String(prefix) });
      return id;
    }
  }

  // external-bucket (docs/design/external-bucket.md): OS-mediated access to the owner's OWN registered cloud
  // bucket. Like net/files, async: returns a request-id; the result arrives via on_event {source:"bucket"}.
  if (caps.bucket) {
    imports["pai:os/bucket"] = {
      get(key) {
        const id = rid("bkt-");
        pending.add(id);
        post({ type: "bucket-op", id, op: "get", key: String(key) });
        return id;
      },
      put(key, content, contentType) {
        const id = rid("bkt-");
        pending.add(id);
        post({
          type: "bucket-op",
          id,
          op: "put",
          key: String(key),
          content: String(content),
          contentType: String(contentType || "application/octet-stream"),
        });
        return id;
      },
      "list-keys": bucketListKeys,
      listKeys: bucketListKeys, // jco camelCases list-keys (see storage note above)
    };
    function bucketListKeys(prefix) {
      const id = rid("bkt-");
      pending.add(id);
      post({ type: "bucket-op", id, op: "list", prefix: String(prefix) });
      return id;
    }
  }

  // player (docs/design/player.md): app-controlled media playback. In the REAL client sdk.js drives a <video>/
  // <audio> element SYNCHRONOUSLY in-iframe; headless there is no DOM media element, so the driver MOCKS
  // it — play() posts a "player-op" and the driver synthesizes loadedmetadata + timeupdate(s) + ended back
  // as "player-event" → on_event {source:"player"}. play() registers a pending id (drained when the mocked
  // sequence ends) so a driven step waits for the playback events. The ops stay SYNCHRONOUS (result<_>):
  // they post + return nothing on success, matching the WIT (unlike the async net/bucket request-id shape).
  if (caps.player) {
    let curKey = null;
    const op = (o, extra = {}) => post({ type: "player-op", op: o, key: curKey, ...extra });
    // In the browser, sdk.js knows a slot is mounted from the live DOM; headless there is no DOM, so we
    // track it by scanning each presented view for a node with `a.player` (the player-slot marker). This
    // mirrors the real "no player slot mounted" Err and keeps the mock deterministic.
    let hasSlot = false;
    const scanSlot = (node) => {
      if (!node || typeof node !== "object") return false;
      // Same rule as the real renderer (sdk.js): only a <video>/<audio> node is a slot. Accepting any
      // tag here let an app that put `player` on a <div> pass every headless run and fail on screen.
      if ((node.t === "video" || node.t === "audio") && node.a && typeof node.a.player === "string") return true;
      if (Array.isArray(node.ch)) for (const c of node.ch) if (scanSlot(c)) return true;
      return false;
    };
    const basePresent = imports["pai:os/view"].present;
    imports["pai:os/view"] = {
      present(doc) {
        try {
          const d = typeof doc === "string" ? JSON.parse(doc) : doc;
          hasSlot = scanSlot(d && (d.root || d));
        } catch {
          /* not there or not valid JSON: keep the default */
        }
        return basePresent(doc);
      },
    };
    const needSlot = () => {
      if (!hasSlot) return { tag: "err", val: "no player slot mounted" };
      return null;
    };
    imports["pai:os/player"] = {
      play(key) {
        const k = String(key);
        if (k.length > 1024) return { tag: "err", val: `key too large: ${k.length} > 1024` };
        const ns = needSlot();
        if (ns) return ns;
        curKey = k;
        const id = rid("ply-");
        pending.add(id);
        op("play", { id, key: k });
      },
      pause() {
        const ns = needSlot();
        if (ns) return ns;
        op("pause");
      },
      resume() {
        const ns = needSlot();
        if (ns) return ns;
        op("resume");
      },
      seek(seconds) {
        const ns = needSlot();
        if (ns) return ns;
        op("seek", { seconds: Number(seconds) || 0 });
      },
      stop() {
        const ns = needSlot();
        if (ns) return ns;
        curKey = null;
        op("stop");
      },
      // jco camelCases set-rate. No slot needed, as in the browser.
      setRate(rate) {
        const r = Math.round(Number(rate) * 100) / 100; // a stepped 0.1 arrives as 3.0000000000000004
        if (!(r >= 0.5 && r <= 3)) return { tag: "err", val: "rate must be between 0.5 and 3" };
        op("rate", { rate: r });
      },
    };
  }

  // connector (docs/design/connector.md): OS-mediated external service (an MCP server or an OAuth HTTP API the owner
  // registered). Async like net/bucket: returns a request-id; the result arrives via on_event
  // {source:"connector"}. The OS routes by the connector's registered backend + enforces which tool/op is
  // allowed (registry allow ∩ manifest allow) and validates args; the app never sees creds.
  if (caps.connector) {
    imports["pai:os/connector"] = {
      request(connector, op) {
        const id = rid("con-");
        pending.add(id);
        post({ type: "connector-op", id, connector: String(connector), op: String(op) });
        return id;
      },
    };
  }

  // location (docs/device.md): async like net — the driver answers "locate" with "location-result".
  if (caps.location) {
    imports["pai:os/location"] = {
      request() {
        const id = rid("loc-");
        pending.add(id);
        post({ type: "locate", id });
        return id;
      },
    };
  }

  // context (docs/context.md): the owner-APPROVED context pack for this app, loaded by the shell at start.
  // SYNCHRONOUS — just returns the string (no round-trip). "" if the owner approved none.
  if (caps.context) {
    imports["pai:os/context"] = {
      get() {
        return String(context || "");
      },
    };
  }

  // An app built before the protocol was renamed asks for the same interfaces under the old name.
  return withLegacyNames(imports);
};
