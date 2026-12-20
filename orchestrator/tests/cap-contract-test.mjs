// Cap-contract test — the "a capability can't escape its grant" harness (docs/security-claims.md).
// This is the safety net that makes ADDING a capability contributable: it adversarially probes every
// framework-enforced invariant so a new/edited cap that leaks authority fails CI, not in production.
// Pure unit tests over the exported enforcement fns — no WASM/toolchain/network. Run with node 22.
import "./test-env.mjs"; // FIRST: throwaway folders + the write guard
import {
  allowedImports,
  gainedSensitive,
  parseManifestCaps,
  CAPABILITIES,
  RESERVED_DATA_TYPES,
  connectorGrants,
} from "../runtime/capabilities.mjs";
import { prefixAllowed } from "../integrations/bucket-registry.mjs";
import { methodAllowed, pathAllowed } from "../integrations/connector-registry.mjs";
import { toolAllowed } from "../integrations/mcps.mjs";
import { validateArgs } from "../integrations/connector-mcp.mjs";

let pass = 0,
  fail = 0;
const ok = (n, c, x = "") => {
  c ? pass++ : fail++;
  console.log(`${c ? "✓" : "✗ FAIL"}  ${n}${c ? "" : "  → " + x}`);
};

// ── A. IMPORT GATE: an app only gets the pai:os interfaces its caps grant ─────────────────────────
{
  const none = allowedImports({});
  ok(
    "A1 no-cap app gets the always-on imports only (ui/view/log)",
    none.has("pai:os/ui@0.1.0") && none.has("pai:os/view@0.1.0") && none.has("pai:os/log@0.1.0"),
  );
  ok(
    "A2 no-cap app CANNOT import net/files/bucket/connector",
    !none.has("pai:os/net@0.1.0") &&
      !none.has("pai:os/files@0.1.0") &&
      !none.has("pai:os/bucket@0.1.0") &&
      !none.has("pai:os/connector@0.1.0"),
  );
  const netOnly = allowedImports({ net: { hosts: [] } });
  ok("A3 net app gets net import", netOnly.has("pai:os/net@0.1.0"));
  ok(
    "A4 net app does NOT also get files/bucket (no cross-grant)",
    !netOnly.has("pai:os/files@0.1.0") && !netOnly.has("pai:os/bucket@0.1.0"),
  );
  ok(
    "A5 no cap maps to an undefined import (declaration-only caps add nothing)",
    ![...allowedImports({ schedule: { every: "1h" }, accepts: ["image"] })].includes(undefined),
  );
}

// ── B. SENSITIVE GATE: newly gaining a sensitive cap forces owner device-sign ───────────────────────
{
  ok("B1 gaining net is sensitive (→ device-sign)", gainedSensitive({}, { net: { hosts: [] } }) === true);
  {
    const { capsObject } = await import("../build/pipeline.mjs");
    const caps = { net: { hosts: ["api.open-meteo.com"] }, schedule: { every: "15m" } };
    ok("B1r a restored row's capabilities decode from stored text", capsObject(JSON.stringify(caps)).net.hosts[0] === "api.open-meteo.com");
    ok("B1s a row that was encoded twice is healed", capsObject(JSON.stringify(JSON.stringify(caps))).schedule.every === "15m");
    ok(
      "B1t an object passes through; junk becomes no capabilities",
      capsObject(caps) === caps && Object.keys(capsObject("not json")).length === 0 && Object.keys(capsObject(null)).length === 0,
    );
  }
  ok("B2 gaining connector is sensitive", gainedSensitive({}, { connector: { name: "x" } }) === true);
  const reads = parseManifestCaps('[capabilities.net]\nhosts = ["api.example.com"]\n'),
    writes = parseManifestCaps('[capabilities.net]\nhosts = ["api.example.com"]\nwrite = true\n');
  ok("B2 net: write = true is read from the manifest, and absent by default", writes.net.write === true && !("write" in reads.net));
  const bg = parseManifestCaps('[capabilities.net]\nhosts = ["api.example.com"]\nwrite = true\nbackground_write = true\n');
  const bgNoWrite = parseManifestCaps('[capabilities.net]\nhosts = ["api.example.com"]\nbackground_write = true\n');
  ok(
    "B2 net: background_write is read, and only counts together with write",
    bg.net.background_write === true && !("background_write" in bgNoWrite.net),
  );
  ok(
    "B2 net: going from sending while in use to sending in the background needs the owner again",
    gainedSensitive(writes, bg) === true && gainedSensitive(bg, bg) === false,
  );
  ok(
    "B2 net: going from reading a host to sending to it needs the owner again",
    gainedSensitive(reads, writes) === true && gainedSensitive(writes, writes) === false && gainedSensitive(writes, reads) === false,
  );
  {
    const one = parseManifestCaps('[capabilities.connector]\nname = "deepwiki"\ntools = ["ask_question"]\n');
    const three = parseManifestCaps(
      '[capabilities.connector]\nname = "deepwiki"\ntools = ["ask_question"]\n\n[capabilities.connector.gitmcp]\ntools = ["search_generic_code"]\n\n[capabilities.connector.context7]\n\n[capabilities.ai]\ntier = "fast"\n',
    );
    ok(
      "B2a one connector parses as before",
      one.connector.name === "deepwiki" && one.connector.also === undefined && connectorGrants(one).length === 1,
    );
    const g = connectorGrants(three);
    ok(
      "B2b extra connector tables are granted, each with its own tools",
      g.map((x) => x.name).join() === "deepwiki,gitmcp,context7" &&
        g[1].allow.tools.join() === "search_generic_code" &&
        g[2].allow.tools.length === 0 &&
        three.ai.tier === "fast",
    );
    ok(
      "B2c a second connector on an app that already had one needs the owner again",
      gainedSensitive(one, three) === true && gainedSensitive(three, three) === false && gainedSensitive(three, one) === false,
    );
    ok(
      "B2d swapping the one connector for another needs the owner again",
      gainedSensitive(one, { connector: { name: "gmail", allow: { tools: [] } } }) === true,
    );
    ok(
      "B2e only sub-tables: the first becomes the app's connector",
      connectorGrants(parseManifestCaps('[capabilities.connector.exa]\ntools = ["web_search_exa"]\n'))
        .map((x) => x.name)
        .join() === "exa",
    );
    ok(
      "B2f no connector → no grants; a repeated name counts once",
      connectorGrants({}).length === 0 && connectorGrants({ connector: { name: "a", also: [{ name: "a" }, { name: "b" }] } }).length === 2,
    );
  }
  ok("B3 gaining bucket is sensitive", gainedSensitive({}, { bucket: { name: "x" } }) === true);
  ok("B4 context is NOT sensitive (owner gates the pack content, not the cap)", gainedSensitive({}, { context: true }) === false);
  ok(
    "B4b location is sensitive, and so is widening it to the exact position",
    gainedSensitive({}, parseManifestCaps("[capabilities.location]\n")) === true &&
      gainedSensitive({ location: { precise: false } }, parseManifestCaps("[capabilities.location]\nprecise = true\n")) === true &&
      gainedSensitive({ location: { precise: true } }, { location: { precise: false } }) === false,
  );
  ok(
    "B5 player/scratch/data/accepts are NOT sensitive",
    gainedSensitive({}, { player: true, scratch: true, data: { read: ["x"] }, accepts: ["image"] }) === false,
  );
  ok(
    "B6 WIDENING: already had net, now also files → re-sign (new sensitive gained)",
    gainedSensitive({ net: { hosts: [] } }, { net: { hosts: [] }, files: { daily_cap: 1 } }) === true,
  );
  ok(
    "B7 the same capabilities, unchanged or narrower → no re-sign",
    gainedSensitive({ net: { hosts: ["a.com", "b.com"] } }, { net: { hosts: ["a.com", "b.com"] } }) === false &&
      gainedSensitive({ net: { hosts: ["a.com", "b.com"] } }, { net: { hosts: ["a.com"] } }) === false,
  );

  // AUDIT.md S27: a capability the app already holds, reaching MORE, is the owner's to approve as well.
  const wide = (p, n, o) => gainedSensitive(p, n, o) === true && gainedSensitive(n, n, o) === false && gainedSensitive(n, p, o) === false;
  ok("B8 net: a host the owner never approved", wide({ net: { hosts: ["a.com"] } }, { net: { hosts: ["a.com", "evil.example"] } }));
  ok(
    "B8 net: a name under an approved host is already covered, as the network guard reads it",
    gainedSensitive({ net: { hosts: ["a.com"] } }, { net: { hosts: ["api.a.com"] } }) === false &&
      gainedSensitive({ net: { hosts: ["api.a.com"] } }, { net: { hosts: ["a.com"] } }) === true &&
      gainedSensitive({ net: { hosts: ["a.com"] } }, { net: { hosts: ["nota.com"] } }) === true,
  );
  ok(
    "B8 net: an app that may reach any host gains nothing by listing one",
    gainedSensitive({ net: { hosts: [], open: true } }, { net: { hosts: ["x.com"], open: true } }) === false,
  );
  ok(
    "B8 a higher daily limit (net, ai, files), counted from the default when none was set",
    wide({ net: { hosts: [], daily_cap: 100 } }, { net: { hosts: [], daily_cap: 500 } }) &&
      gainedSensitive({ net: { hosts: [] } }, { net: { hosts: [], daily_cap: 500 } }) === false &&
      gainedSensitive({ net: { hosts: [] } }, { net: { hosts: [], daily_cap: 5000 } }) === true &&
      wide({ ai: { tier: "fast", daily_cap: 10 } }, { ai: { tier: "fast", daily_cap: 60 } }) &&
      wide({ files: { daily_cap: 10 } }, { files: { daily_cap: 2000 } }),
  );
  ok("B8 ai: the dearer model", wide({ ai: { tier: "fast" } }, { ai: { tier: "smart" } }));
  ok(
    "B8 files: another shared type, to read or to write",
    wide({ files: { shared: { read: ["photo"], write: [] } } }, { files: { shared: { read: ["photo", "invoice"], write: [] } } }) &&
      wide({ files: { shared: { read: ["photo"], write: [] } } }, { files: { shared: { read: ["photo"], write: ["photo"] } } }),
  );
  const bk = (read, write, name = "b") => ({ bucket: { name, read, write } });
  ok("B8 bucket: another bucket", gainedSensitive(bk([], []), bk([], [], "other")) === true);
  ok(
    "B8 bucket: from one folder to the whole bucket, or to another folder",
    wide(bk(["music/"], []), bk([], [])) &&
      gainedSensitive(bk(["music/"], []), bk(["music/", "docs/"], [])) === true &&
      gainedSensitive(bk(["music/"], []), bk(["music/rock/"], [])) === false &&
      gainedSensitive(bk([], []), bk(["music/"], [])) === false,
  );
  ok(
    "B8 bucket: writing where it could not write (an empty write list is no writing)",
    wide(bk([], []), bk([], ["out/"])) &&
      gainedSensitive(bk([], ["out/"]), bk([], ["out/a/"])) === false &&
      wide(bk([], ["out/a/"]), bk([], ["out/"])),
  );
  ok(
    "B8 schedule: running more often",
    wide({ schedule: { every: "1d" } }, { schedule: { every: "30s" } }) &&
      gainedSensitive({ schedule: { every: "1h" } }, { schedule: { every: "60m" } }) === false,
  );
  const conn = (tools) => ({ connector: { name: "gmail", allow: { tools } } });
  ok(
    "B8 connector: more tools, or every tool (an empty list), of a connector it already had",
    wide(conn(["list"]), conn(["list", "send"])) &&
      wide(conn(["list"]), conn([])) &&
      gainedSensitive(conn(["mail_*"]), conn(["mail_read"])) === false &&
      gainedSensitive(conn(["mail_read"]), conn(["mail_*"])) === true,
  );
  const foreign = { foreignTypes: ["invoice"] };
  ok(
    "B8 data: a type ANOTHER app declared; a type of its own stays free",
    wide({ data: { read: ["task"] } }, { data: { read: ["task", "invoice"] } }, foreign) &&
      gainedSensitive({ data: { read: ["task"] } }, { data: { read: ["task", "note2"], write: ["note2"] } }, foreign) === false &&
      gainedSensitive({ data: { read: ["invoice"] } }, { data: { read: ["invoice"], write: ["invoice"] } }, foreign) === true &&
      gainedSensitive({}, { data: { subscribe: ["invoice"] } }, foreign) === true,
  );
  {
    const { widenedScopes } = await import("../runtime/capabilities.mjs");
    const { capsAdded, requiredSigner, foreignTypesOf } = await import("../build/pipeline.mjs");
    const prev = { net: { hosts: ["a.com"] }, schedule: { every: "1d" } };
    const next = { net: { hosts: ["a.com", "b.com"] }, schedule: { every: "1d" } };
    ok("B9 the widened capability is named, once", widenedScopes(prev, next).join() === "net");
    ok("B9 the approval card names it, so the owner sees the new hosts", capsAdded(prev, next).join() === "net");
    ok(
      "B9 such a change is the owner's to sign, an unchanged one the agent's",
      requiredSigner(prev, next) === "owner" && requiredSigner(prev, prev) === "agent",
    );
    const spec = {
      id: "mine",
      dataStore: {
        declared: () => [
          { name: "invoice", owner: "billing" },
          { name: "task", owner: "mine" },
        ],
      },
    };
    ok(
      "B9 other apps' types are found from the store; none without one",
      foreignTypesOf(spec).join() === "invoice" && foreignTypesOf({ id: "x" }).length === 0,
    );
    ok(
      "B9 a modify that reaches another app's data needs the owner",
      requiredSigner({ data: { read: ["task"] } }, { data: { read: ["task", "invoice"] } }, { foreignTypes: foreignTypesOf(spec) }) ===
        "owner",
    );
  }
}

// ── C. DATA GRANT can never touch RESERVED (owner/OS) types ─────────────────────────────────────────
{
  const reserved = [...RESERVED_DATA_TYPES];
  const toml = `[capabilities.data]\nread = [${reserved.map((t) => `"${t}"`).join(", ")}, "myapp_item"]\nwrite = ["note", "myapp_item"]\n`;
  const caps = parseManifestCaps(toml);
  ok(
    "C1 RESERVED types stripped from data.read (only the app's own type survives)",
    JSON.stringify(caps.data.read) === JSON.stringify(["myapp_item"]),
  );
  ok(
    "C2 RESERVED stripped from data.write too (can't grab owner's `note`)",
    JSON.stringify(caps.data.write) === JSON.stringify(["myapp_item"]),
  );
  ok("C3 `note` (owner memory) + `file` are RESERVED", RESERVED_DATA_TYPES.has("note") && RESERVED_DATA_TYPES.has("file"));
  // ── the protocol's old name (khoa:os, until 2026-12-13): old apps keep running, old sources are migrated ──
  {
    const { NS, LEGACY_NS, canonImport, withLegacyNames, migrateLegacySource, allowedImports } =
      await import("../runtime/capabilities.mjs");
    ok("N1 the protocol is pai:os; the old name is kept only as LEGACY_NS", NS === "pai:os" && LEGACY_NS === "khoa:os");
    ok(
      "N2 an import under the old name is judged as the same import under the new one",
      canonImport("khoa:os/net@0.1.0") === "pai:os/net@0.1.0" &&
        canonImport("pai:os/net@0.1.0") === "pai:os/net@0.1.0" &&
        canonImport("wasi:io/x") === "wasi:io/x",
    );
    ok(
      "N2 …and is allowed exactly when the new one is",
      allowedImports({ net: {} }).has(canonImport("khoa:os/net@0.1.0")) && !allowedImports({}).has(canonImport("khoa:os/net@0.1.0")),
    );
    const table = withLegacyNames({ "pai:os/view": { present: 1 }, "pai:os/net": { get: 2 }, "wasi:io/streams": {} });
    ok(
      "N3 an import table offers every interface under both names, and only the protocol's",
      table["khoa:os/view"] === table["pai:os/view"] &&
        table["khoa:os/net"] === table["pai:os/net"] &&
        !("khoa:os/streams" in table) &&
        Object.keys(table).length === 5,
    );
    ok(
      "N4 a source written under the old name reads as the new one (Rust paths, the SDK crate, JS specifiers)",
      migrateLegacySource(
        "use bindings::khoa::os::{net, view}; use khoa_sdk::el; // khoa-sdk\nimport { get } from 'khoa:os/net@0.1.0';",
      ) === "use bindings::pai::os::{net, view}; use pai_sdk::el; // pai-sdk\nimport { get } from 'pai:os/net@0.1.0';",
    );
  }
  const { reservedDataTypesIn } = await import("../runtime/capabilities.mjs");
  ok(
    "C3 a manifest that asks a data grant on a reserved type is caught (it used to be dropped without a word)",
    JSON.stringify(reservedDataTypesIn('[capabilities.data]\nread = ["note", "recipe"]\nwrite = ["note"]\n')) === '["note"]' &&
      reservedDataTypesIn('[capabilities.data]\nread = ["recipe"]\n').length === 0 &&
      reservedDataTypesIn('[capabilities]\nstorage = "own"\n').length === 0,
  );
}

// ── D. BUCKET prefix: a narrowed grant can't be escaped (empty = unrestricted, owner's risk by design) ─
{
  const read = ["audio/", ".meta/youtube/"];
  ok("D1 key inside granted prefix allowed", prefixAllowed(read, "audio/youtube/x.m4a"));
  ok("D2 key OUTSIDE granted prefix DENIED", !prefixAllowed(read, "secret/creds.json"));
  ok("D3 sibling-prefix trick DENIED (audio-evil/ not under audio/)", !prefixAllowed(read, "audio-evil/x"));
  ok("D4 empty list = unrestricted (documented owner's-risk default)", prefixAllowed([], "anything/goes"));
}

// ── E. CONNECTOR method/path: narrowed registry allow can't be escaped ──────────────────────────────
{
  const allow = { methods: ["GET", "POST"], paths: ["gmail/v1/users/me/messages", "gmail/v1/users/me/profile"] };
  ok("E1 granted method allowed", methodAllowed(allow, "GET") && methodAllowed(allow, "POST"));
  ok("E2 ungranted method DENIED (DELETE/PUT can't slip through)", !methodAllowed(allow, "DELETE") && !methodAllowed(allow, "PUT"));
  ok(
    "E3 granted path (+ subpath) allowed",
    pathAllowed(allow, "gmail/v1/users/me/messages") && pathAllowed(allow, "gmail/v1/users/me/messages/send"),
  );
  ok("E4 ungranted path DENIED (settings/other endpoints blocked)", !pathAllowed(allow, "gmail/v1/users/me/settings/forwarding"));
  ok(
    "E5 empty allow = unrestricted (owner's-risk default)",
    methodAllowed({ methods: [] }, "DELETE") && pathAllowed({ paths: [] }, "anything"),
  );
}

// ── F. MCP tool allow: glob-narrowed tool set can't be escaped ──────────────────────────────────────
{
  const allow = { tools: ["search_*", "get_*", "list_*"] };
  ok("F1 glob-matching read tools allowed", toolAllowed(allow, "search_repositories") && toolAllowed(allow, "get_issue"));
  ok(
    "F2 write/mutating tool DENIED (create_repository not in read-only allow)",
    !toolAllowed(allow, "create_repository") && !toolAllowed(allow, "delete_repo"),
  );
  ok("F3 near-miss prefix DENIED (searchx_ not search_)", !toolAllowed(allow, "searchx_evil"));
}

// ── G. MCP arg validation: malformed args rejected against the tool's inputSchema ───────────────────
{
  const schema = { type: "object", properties: { query: { type: "string" } }, required: ["query"], additionalProperties: false };
  ok("G1 valid args pass", validateArgs(schema, { query: "rust wasm" }).ok === true);
  ok("G2 missing required field rejected", validateArgs(schema, {}).ok === false);
  ok("G3 wrong type rejected", validateArgs(schema, { query: 123 }).ok === false);
  ok("G4 unexpected extra field rejected (additionalProperties:false)", validateArgs(schema, { query: "x", cmd: "rm -rf" }).ok === false);
}

// ── H. DEFAULT-SENSITIVE REGRESSION: the sensitive set is pinned — adding a cap trips this test so the ─
//     author must consciously decide sensitivity (and justify a non-sensitive external/data cap).
{
  const EXPECTED_SENSITIVE = ["storage", "notify", "canvas", "ai", "net", "files", "bucket", "connector", "schedule", "location"].sort();
  const actual = CAPABILITIES.filter((c) => c.sensitive)
    .map((c) => c.name)
    .sort();
  ok(
    "H1 sensitive-cap set matches the pinned list (a new cap trips this → decide sensitivity)",
    JSON.stringify(actual) === JSON.stringify(EXPECTED_SENSITIVE),
    `got ${JSON.stringify(actual)}`,
  );
  // Every cap that grants an IMPORT the app calls AND isn't always-on should be a conscious choice:
  const importCaps = CAPABILITIES.filter((c) => c.import && !c.always).map((c) => c.name);
  const known = new Set([...EXPECTED_SENSITIVE, "scratch", "data", "player", "context"]);
  const unclassified = importCaps.filter((n) => !known.has(n));
  ok(
    "H2 no import-granting cap is unclassified (new cap must be added to the sensitivity decision)",
    unclassified.length === 0,
    `unclassified: ${JSON.stringify(unclassified)}`,
  );
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
