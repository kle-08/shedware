// What the shell accepts from an app's frame. The frame runs the app; its own SDK applies these limits before
// it posts, but a limit kept only by the side being limited is not a limit (AUDIT.md S11). So the shell checks
// each message again, against the manifest the shell itself loaded: the capability the message needs, and the
// size and shape of what it carries. A refused message is dropped (and logged once per kind).

const KB = 1024;
const str = (v, max) => typeof v === "string" && v.length <= max;
const optStr = (v, max) => v === null || v === undefined || str(v, max);
// What an app keeps in its storage travels as BYTES (sdk.js posts a Uint8Array), never as text.
const optBytes = (v, max) => v === null || v === undefined || (v instanceof Uint8Array && v.byteLength <= max);
const jsonSize = (v) => {
  try {
    return JSON.stringify(v).length;
  } catch {
    return Infinity;
  }
};

/**
 * One rule per message type: `cap` — does the manifest grant what this message needs; `ok` — is it well-formed
 * and within the limits. A type with no rule here is not a message the shell knows.
 * @type {Record<string, {cap?: (c: any) => boolean, ok?: (m: any) => boolean}>}
 */
const RULES = {
  ready: {},
  launched: {},
  "launch-error": { ok: (m) => optStr(m.message, 64 * KB) && (m.code === undefined || m.code === "app_hung") },
  "app-error": { ok: (m) => optStr(m.message, 64 * KB) && m.code === undefined },
  render: { ok: (m) => str(m.tree, 256 * KB) },
  "view-text": { ok: (m) => str(m.text, 1024 * KB) },
  frame: { cap: (c) => c.canvas === true, ok: (m) => str(m.scene, 256 * KB) },
  log: { ok: (m) => optStr(m.message, 8192 + 64) },
  notify: { cap: (c) => c.notify === true, ok: (m) => str(m.title, 200) && str(m.body, 2000) && optStr(m.cardId, 256) },
  "storage-write": { cap: (c) => c.storage === "own", ok: (m) => str(m.key, 1024) && m.key.length > 0 && optBytes(m.value, 64 * KB) },
  "scratch-write": { cap: (c) => c.scratch === true, ok: (m) => str(m.key, 1024) && optStr(m.value, 64 * KB) },
  "data-commit": { cap: (c) => !!c.data, ok: (m) => Array.isArray(m.ops) && m.ops.length <= 500 && jsonSize(m.ops) <= 2048 * KB },
  "data-subscribe": { cap: (c) => !!c.data },
  "export-doc": {
    ok: (m) => optStr(m.etype, 128) && str(m.format, 16) && optStr(m.fname, 200) && optStr(m.html, 8192 * KB),
  },
  "ai-ask": { cap: (c) => !!c.ai, ok: (m) => str(m.prompt, 32768) },
  "net-get": { cap: (c) => !!c.net, ok: (m) => str(m.url, 2048) },
  // The request itself (method, headers, write grant) is judged by the orchestrator; the shell bounds its size.
  "net-request": { cap: (c) => !!c.net, ok: (m) => str(m.req, 300000) },
  "file-op": {
    cap: (c) => !!c.files,
    ok: (m) =>
      ["put", "get", "delete", "list"].includes(m.op) && optStr(m.key, 1024) && optStr(m.prefix, 1024) && optStr(m.content, 1024 * KB),
  },
  "file-pick": { cap: (c) => !!c.files, ok: (m) => Array.isArray(m.files) && m.files.length <= 50 && optStr(m.error, 500) },
  // No capability rule: the orchestrator decides (and answers with an error the app can show).
  "media-url": { ok: (m) => str(m.key, 1024) },
  "bucket-op": {
    cap: (c) => !!c.bucket,
    ok: (m) => str(m.op, 16) && optStr(m.key, 1024) && optStr(m.prefix, 1024) && optStr(m.content, 256 * KB),
  },
  "bucket-url": { cap: (c) => !!c.bucket, ok: (m) => str(m.key, 1024) },
  "picture-url": { ok: (m) => str(m.name, 40) },
  "connector-op": { cap: (c) => !!c.connector, ok: (m) => jsonSize(m) <= 80 * KB },
  "drag-start": { ok: (m) => str(m.payload, 64 * KB) },
  "drag-move": { ok: (m) => Number.isFinite(m.x) && Number.isFinite(m.y) },
  "drag-end": { ok: (m) => Number.isFinite(m.x) && Number.isFinite(m.y) },
  locate: { cap: (c) => !!c.location },
  copy: { ok: (m) => str(m.text, 100000) },
  "pointer-down": {}, // a press somewhere in the frame: the shell brings the window forward, nothing else
  "open-app": { ok: (m) => str(m.item, 2000) }, // a tile asks for its own app's window: no capability, the shell checks the tap
  "gfx-stats": { ok: (m) => Number.isFinite(m.fps) && m.fps >= 0 && m.fps <= 1000 }, // a graphics app's frame rate, from its frame's page
  // A graphics app asks for one of ITS OWN pictures (the ones the OS made for it) by name, as a bitmap to draw
  // with. The name is a picture name and nothing else; the width, when given, is a size to scale it to.
  "gfx-picture": {
    ok: (m) =>
      typeof m.name === "string" &&
      /^[a-z0-9][a-z0-9-]{0,39}$/.test(m.name) &&
      Number.isInteger(m.id) &&
      (m.width === undefined || (Number.isFinite(m.width) && m.width >= 0 && m.width <= 4096)),
  },
  // …and for one of the models that came with it (a file of its own bundle), by name, as bytes to read.
  "gfx-model": { ok: (m) => typeof m.name === "string" && /^[a-z0-9][a-z0-9-]{0,39}$/.test(m.name) && Number.isInteger(m.id) },
};

/**
 * The only messages the frame of a graphics app may send (js/graphics/). Such an app runs its own JavaScript,
 * so its frame is given no view, no data, no network and no file message at all, whatever its manifest says.
 * What it may ask for is a picture of its own (`gfx-picture`: made by the OS for this app) and a model of its
 * own (`gfx-model`: a file of its signed bundle), each named by the app, never an address.
 */
const GRAPHICS_TYPES = new Set([
  "ready",
  "launched",
  "launch-error",
  "app-error",
  "log",
  "storage-write",
  "pointer-down",
  "gfx-stats",
  "gfx-picture",
  "gfx-model",
]);

/**
 * @param {{capabilities?: Object}} manifest the manifest the SHELL loaded for this frame
 * @param {any} m a message from the frame
 * @returns {string|null} why the message is refused, or null when it may be handled
 */
export const bridgeRefusal = (manifest, m) => {
  if (!m || typeof m !== "object" || typeof m.type !== "string") return "not a message";
  const rule = Object.hasOwn(RULES, m.type) ? RULES[m.type] : null;
  if (!rule) return `unknown message "${m.type.slice(0, 40)}"`;
  const caps = (manifest && manifest.capabilities) || {};
  if (rule.cap && !rule.cap(caps)) return `"${m.type}" needs a capability this app was not granted`;
  if (m.id !== undefined && !(typeof m.id === "string" ? m.id.length <= 128 : Number.isFinite(m.id)))
    return `"${m.type}" has a malformed id`;
  if (rule.ok && !rule.ok(m)) return `"${m.type}" is malformed or over its size limit`;
  return null;
};

/**
 * The same check for the frame of a graphics app: a short list of message types, then the rule of each.
 * @param {{capabilities?: Object}} manifest the manifest the SHELL loaded for this frame
 * @param {any} m a message from the frame
 * @returns {string|null} why the message is refused, or null when it may be handled
 */
export const graphicsRefusal = (manifest, m) => {
  if (m && typeof m === "object" && typeof m.type === "string" && !GRAPHICS_TYPES.has(m.type))
    return `a graphics app may not send "${m.type.slice(0, 40)}"`;
  return bridgeRefusal(manifest, m);
};
