// Pure tests for host-web/js/bridge-guard.js (AUDIT.md S11):  node host-web/e2e/bridge-guard-test.mjs
import { bridgeRefusal } from "../js/bridge-guard.js";
let pass = 0,
  fail = 0;
const ok = (c, m) => {
  console.log(`${c ? "ok  " : "FAIL"}  ${m}`);
  c ? pass++ : fail++;
};
const app = (capabilities) => ({ id: "a", capabilities });
const allowed = (caps, m) => bridgeRefusal(app(caps), m) === null;

ok(
  allowed({}, { type: "ready" }) &&
    allowed({}, { type: "render", tree: "{}" }) &&
    allowed({}, { type: "log", level: "info", message: "x" }),
  "what every app does is accepted",
);
ok(
  !allowed({}, null) && !allowed({}, { type: 7 }) && !allowed({}, { type: "open-settings" }) && !allowed({}, { type: "constructor" }),
  "something that is not a known message is refused",
);

// A capability the manifest does not grant is refused, whatever the frame says about itself.
const needs = [
  [{ type: "storage-write", key: "k", value: new Uint8Array([118]) }, { storage: "own" }],
  [{ type: "notify", title: "t", body: "b", cardId: null }, { notify: true }],
  [{ type: "data-commit", ops: [{ kind: "create", type: "note", data: {} }] }, { data: { read: ["note"] } }],
  [{ type: "ai-ask", id: "ai-1", prompt: "hi" }, { ai: {} }],
  [{ type: "net-get", id: "net-1", url: "https://example.org/x" }, { net: { hosts: ["example.org"] } }],
  [
    { type: "net-request", id: "net-2", req: '{"method":"POST","url":"https://example.org/x","body":"{}"}' },
    { net: { hosts: ["example.org"] } },
  ],
  [{ type: "file-op", id: "f-1", op: "put", key: "a.txt", content: "x" }, { files: true }],
  [{ type: "file-pick", id: "f-2", files: [] }, { files: true }],
  [{ type: "bucket-op", id: "b-1", op: "get", key: "a" }, { bucket: { name: "x" } }],
  [{ type: "connector-op", id: "c-1", op: "{}" }, { connector: [{ name: "x" }] }],
  [{ type: "locate", id: "l-1" }, { location: {} }],
  [{ type: "frame", scene: "[]" }, { canvas: true }],
];
ok(
  needs.every(([m, caps]) => allowed(caps, m)),
  "each capability's message is accepted when the manifest grants it",
);
ok(
  needs.every(([m]) => !allowed({}, m)),
  "…and refused when it does not",
);
ok(
  !allowed({ storage: "shared" }, needs[0][0]) && !allowed({ notify: "yes" }, needs[1][0]),
  "a capability value that is not the granting one does not count",
);

// Sizes and shapes: the frame's own limits, checked again.
const big = (n) => "x".repeat(n);
ok(
  allowed({ storage: "own" }, { type: "storage-write", key: "k", value: new Uint8Array(65536) }) &&
    !allowed({ storage: "own" }, { type: "storage-write", key: "k", value: new Uint8Array(65537) }),
  "a stored value is bytes, as the frame sends it: 64 KB is accepted, more is refused",
);
ok(
  allowed({ storage: "own" }, { type: "storage-write", key: "k", value: null }) &&
    !allowed({ storage: "own" }, { type: "storage-write", key: "", value: new Uint8Array([118]) }),
  "a delete is accepted; an empty key is not",
);
ok(
  !allowed({ storage: "own" }, { type: "storage-write", key: "k", value: { not: "bytes" } }) &&
    !allowed({ storage: "own" }, { type: "storage-write", key: "k", value: "text" }),
  "a stored value that is not bytes is refused",
);
ok(!allowed({ notify: true }, { type: "notify", title: big(201), body: "b" }), "a notification title over its limit is refused");
ok(!allowed({}, { type: "render", tree: big(262145) }), "a view tree over 256 KB is refused");
ok(
  !allowed({ ai: {} }, { type: "ai-ask", id: "a", prompt: big(32769) }) &&
    !allowed({ net: {} }, { type: "net-get", id: "n", url: big(2049) }),
  "an oversized prompt or URL is refused",
);
ok(
  !allowed({}, { type: "net-request", id: "n", req: "{}" }) &&
    !allowed({ net: {} }, { type: "net-request", id: "n", req: big(300001) }) &&
    !allowed({ net: {} }, { type: "net-request", id: "n", req: { method: "POST" } }),
  "a network request without the grant, over its size, or not a string is refused",
);
ok(
  !allowed({ data: {} }, { type: "data-commit", ops: Array(501).fill({}) }) && !allowed({ data: {} }, { type: "data-commit", ops: "x" }),
  "too many data operations, or none at all, are refused",
);
ok(
  !allowed({ files: true }, { type: "file-op", id: "f", op: "exec", key: "a" }) &&
    !allowed({ files: true }, { type: "file-pick", id: "f", files: Array(51).fill({}) }),
  "an unknown file operation or too many picked files are refused",
);
ok(!allowed({}, { type: "copy", text: big(100001) }) && allowed({}, { type: "copy", text: "hello" }), "the clipboard limit holds");
ok(
  allowed({}, { type: "pointer-down" }) &&
    allowed({}, { type: "open-app", item: "item-7" }) &&
    allowed({}, { type: "open-app", item: "" }) &&
    !allowed({}, { type: "open-app", item: big(2001) }) &&
    !allowed({}, { type: "open-app", item: 7 }),
  "a tile may ask for its own app at an item of at most 2,000 characters",
);
ok(
  !allowed({ ai: {} }, { type: "ai-ask", id: { toString: () => "x" }, prompt: "hi" }) &&
    !allowed({ ai: {} }, { type: "ai-ask", id: big(200), prompt: "hi" }),
  "a malformed request id is refused",
);
ok(
  !allowed({}, { type: "export-doc", etype: null, format: "pdf", fname: null, html: big(8192 * 1024 + 1) }) &&
    allowed({}, { type: "export-doc", etype: "note", format: "pdf", fname: null }),
  "an export within its limit is accepted, one over it refused",
);
console.log(`${pass}/${pass + fail} checks passed`);
process.exit(fail ? 1 : 0);
