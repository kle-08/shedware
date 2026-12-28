// The vault as the owner's Settings page sees it: names + status only, a write allowlist of declared names,
// machine-managed entries locked, and every change device-signed. Runs against a temp vault + temp DB.
import "./test-env.mjs"; // FIRST: throwaway folders + the write guard
import { spawnSync } from "node:child_process";
import { generateKeyPairSync, sign, createHash } from "node:crypto";
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { newNameProblem, vaultCatalog, vaultWritable } from "../security/vault-catalog.mjs";
import { createOrchestrator } from "../server.mjs";

// The vault / device-key paths are read when the modules load (before any line here runs), so the checks run
// in a child process STARTED with them pointed at a temp folder — never the owner's ~/.config/pai-os. The
// parent only spawns that child; it builds no orchestrator and touches no vault.
if (!process.env.PAI_VAULT_TEST_DIR) {
  const dir = mkdtempSync(join(tmpdir(), "pai-vault-test-"));
  const r = spawnSync(process.execPath, [fileURLToPath(import.meta.url)], {
    stdio: "inherit",
    env: {
      ...process.env,
      PAI_VAULT_TEST_DIR: dir,
      PAI_KEY_DIR: dir,
      PAI_DB: join(dir, "t.db"),
      PAI_DEVICE_PUB: join(dir, "device.pub"),
      PAI_NO_SERVICES: "1",
      PAI_SKIN_STATE: dir,
    },
  });
  rmSync(dir, { recursive: true, force: true });
  process.exit(r.status ?? 1);
}

const DIR = process.env.PAI_VAULT_TEST_DIR;
const VAULT = join(DIR, "secrets.json");
const results = [];
const check = (n, c, e = "") => {
  results.push(!!c);
  console.log(`${c ? "ok  " : "FAIL"}  ${n}${e ? "  — " + e : ""}`);
};

// ---- the catalog (pure) ----
const present = new Map([
  ["GNEWS_API_KEY", "string"],
  ["PG_PASS", "string"],
  ["GH_ACCESS", "string"],
  ["r2", "other"],
  ["LEFTOVER", "string"],
]);
const items = vaultCatalog({
  present,
  services: [
    { id: "pg", envelope: { catalog: "postgres", secrets: ["PG_PASS"] } },
    { id: "api", envelope: { secrets: ["PG_PASS", "STRIPE_KEY"], net: ["api.elevenlabs.io", "example.org"] } },
  ],
  mcps: [{ id: "notion", transport: "http", url: "https://mcp.notion.com", auth: { secret: "NOTION_TOKEN" } }],
  connectors: [
    {
      id: "github",
      auth: { secret_refs: { access_token: "GH_ACCESS", refresh_token: "GH_REFRESH", client_id: "GH_ID", client_secret: "GH_SECRET" } },
    },
  ],
  buckets: [{ id: "media", secretRefs: { accessKey: "R2_AK", secretKey: "R2_SK" } }],
  apps: [{ id: "tin-tuc", name: "Tin tức", hosts: ["gnews.io", "api.open-meteo.com"] }],
});
const by = (n) => items.find((x) => x.name === n);
check(
  "a service secret is listed with its user",
  by("STRIPE_KEY")?.users[0]?.id === "api" && by("STRIPE_KEY").required && !by("STRIPE_KEY").set,
);
check(
  "a backing store's generated password is locked, also for the service sharing it",
  by("PG_PASS")?.locked === "generated" && by("PG_PASS").users.length === 2,
);
check("a known provider host of a service names its key", !!by("net:api.elevenlabs.io") && by("net:api.elevenlabs.io").required);
check("an unknown host of a service declares no key", !by("net:example.org"));
check("an MCP connector's secret is writable", vaultWritable(items, "NOTION_TOKEN"));
check(
  "OAuth tokens are marked as machine-refreshed but stay enterable, like the client credentials",
  by("GH_ACCESS")?.refreshed &&
    by("GH_REFRESH")?.refreshed &&
    vaultWritable(items, "GH_ACCESS") &&
    vaultWritable(items, "GH_REFRESH") &&
    vaultWritable(items, "GH_ID") &&
    !by("GH_ID").refreshed,
);
check("bucket credentials are writable", vaultWritable(items, "R2_AK") && vaultWritable(items, "R2_SK"));
check(
  "an app's provider key is required and set",
  by("GNEWS_API_KEY")?.set && by("GNEWS_API_KEY").required && by("GNEWS_API_KEY").users[0].kind === "app",
);
check(
  "an app's plain host gets an optional net:<host> key",
  by("net:api.open-meteo.com") && !by("net:api.open-meteo.com").required && vaultWritable(items, "net:api.open-meteo.com"),
);
check(
  "a leftover nothing reads is 'unused' (delete only); the file store entry itself is not a row",
  by("LEFTOVER")?.locked === "unused" && !by("r2"),
);
check(
  "the file store's two credentials can be rotated",
  !by("r2.access_key_id")?.locked && by("r2.access_key_id").users[0].kind === "os" && !!by("r2.secret_access_key") && !by("r2.endpoint"),
);
check(
  "the OS's own keys are declared (model providers, web search)",
  vaultWritable(items, "OPENAI") && vaultWritable(items, "ANTHROPIC") && vaultWritable(items, "TAVILY") && !by("OPENAI").required,
);
check("a name nothing declares is not writable", !vaultWritable(items, "ANYTHING_ELSE") && !vaultWritable(items, "LEFTOVER"));
check(
  "a key may be added under a name nothing has",
  ["STRIPE_API_KEY", "my-key.2", "Some_Key"].every((n) => newNameProblem(n, items, ["POSTGRES_PASSWORD"]) === null),
);
check(
  "…not under one that is on the list, declared or left over",
  ["NOTION_TOKEN", "GH_ACCESS", "PG_PASS", "LEFTOVER"].every((n) => newNameProblem(n, items) === "taken"),
);
check(
  "…nor under another spelling of a key that is (both are read, and it could win)",
  ["OPENAI", "openai", "ANTHROPIC_API_KEY", "gemini", "GROQ_API_KEY", "tavily"].every(
    (n) => newNameProblem(n, vaultCatalog({ present: new Map([["OPENAI_API_KEY", "string"]]) })) === "taken",
  ),
);
check(
  "…nor the key of a host: an app that may reach it would send it at once",
  ["net:api.example.com", "net:API.Example.com", "NET:x.org"].every((n) => newNameProblem(n, []) === "net"),
);
check(
  "…nor under one the OS manages, before it is there",
  ["r2", "R2", "r2.endpoint", "POSTGRES_PASSWORD"].every((n) => newNameProblem(n, [], ["POSTGRES_PASSWORD"]) === "system"),
);
check(
  "…nor under what is no name",
  ["", " A", "1KEY", "__proto__", "a b", "khoá", "x".repeat(101), "a/b", "A\nB"].every((n) => newNameProblem(n, []) === "format"),
);
{
  // Stored ahead of the service under the provider's other name: it is the service's key, not a leftover.
  const early = vaultCatalog({
    present: new Map([["ELEVENLABS_API_KEY", "string"]]),
    services: [{ id: "tts", envelope: { net: ["api.elevenlabs.io"] } }],
  });
  const row = early.find((x) => x.name === "ELEVENLABS_API_KEY");
  check(
    "a service's key stored under the provider's other name is listed as in use, and none as missing",
    row?.set && row.locked === null && row.users[0]?.id === "tts" && !early.some((x) => x.name === "net:api.elevenlabs.io"),
    JSON.stringify(row),
  );
}
check("missing required keys sort first", items[0].required && !items[0].set, items[0].name);

// ---- the endpoints ----
const { publicKey, privateKey } = generateKeyPairSync("ed25519");
writeFileSync(process.env.PAI_DEVICE_PUB, publicKey.export({ type: "spki", format: "pem" }));
const sig = (msg) => {
  const ts = Date.now();
  return `${ts}.${sign(null, Buffer.from(`${msg}\n${ts}`), privateKey).toString("base64")}`;
};
const sha = (v) => createHash("sha256").update(v).digest("hex");
writeFileSync(
  VAULT,
  JSON.stringify({
    EXISTING_SYSTEM: "sys-value-AAA",
    OPENAI_API_KEY: "oa-old-EEE",
    r2: { endpoint: "https://e.example", bucket: "b", access_key_id: "ak-old-FFF", secret_access_key: "nested-BBB" },
  }),
);
const { server, db } = createOrchestrator({ useAgent: false });
await new Promise((r) => server.listen(0, r));
const base = `http://localhost:${server.address().port}`;
const post = async (p, b) =>
  (await fetch(base + p, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(b) })).json();
const vault = () => JSON.parse(readFileSync(VAULT, "utf8"));
try {
  db.addVersion({
    appId: "vault-test-app",
    version: "1.0.0",
    caps: { net: { hosts: ["vault-test.example.com"] } },
    signedBy: "agent",
    bundleDir: DIR,
    name: "Vault test",
  });
  const KEY = "net:vault-test.example.com";
  const list1 = await (await fetch(base + "/vault")).json();
  const raw1 = JSON.stringify(list1);
  check(
    "GET /vault lists the app's key as not set",
    list1.ok && list1.items.some((x) => x.name === KEY && !x.set && !x.locked),
    raw1.slice(0, 120),
  );
  check("GET /vault never carries a value", !raw1.includes("sys-value-AAA") && !raw1.includes("nested-BBB"));
  check(
    "GET /vault shows a leftover as unused, and the file store only as its two credentials",
    list1.items.some((x) => x.name === "EXISTING_SYSTEM" && x.locked === "unused") &&
      !list1.items.some((x) => x.name === "r2") &&
      list1.items.filter((x) => x.name.startsWith("r2.")).length === 2,
  );
  check(
    "GET /vault shows the OS key under the spelling already in the vault",
    list1.items.some((x) => x.name === "OPENAI_API_KEY" && x.set && !x.locked) && !list1.items.some((x) => x.name === "OPENAI"),
  );

  const v1 = "first-secret-CCC";
  const bad = await post("/secret/set", { name: KEY, value: v1, signature: sig(`secret-set:${KEY}:${sha("other")}`) });
  check(
    "set with a signature over another value is refused",
    !bad.ok && /signature/.test(bad.error || "") && vault()[KEY] === undefined,
    JSON.stringify(bad),
  );
  const ok1 = await post("/secret/set", { name: KEY, value: v1, signature: sig(`secret-set:${KEY}:${sha(v1)}`) });
  check("signed set stores the key", ok1.ok && vault()[KEY] === v1, JSON.stringify(ok1));
  check("the set reply carries no value", !JSON.stringify(ok1).includes(v1));
  const v2 = "second-secret-DDD";
  const ok2 = await post("/secret/set", { name: KEY, value: v2, signature: sig(`secret-set:${KEY}:${sha(v2)}`) });
  check("signed set replaces the key", ok2.ok && vault()[KEY] === v2);
  const list2 = await (await fetch(base + "/vault")).json();
  check(
    "GET /vault now shows it set, still no value",
    list2.items.some((x) => x.name === KEY && x.set) && !JSON.stringify(list2).includes(v2),
  );

  const rogue = await post("/secret/set", { name: "ROGUE_NAME", value: "x", signature: sig(`secret-set:ROGUE_NAME:${sha("x")}`) });
  check("a name nothing declares cannot be set, even signed", !rogue.ok && vault().ROGUE_NAME === undefined, JSON.stringify(rogue));
  // ---- a new name (issue #59) ----
  const add = (name, value, message = `secret-new:${name}:${sha(value)}`) =>
    post("/secret/set", { name, value, new: true, signature: sig(message) });
  const add1 = await add("BROUGHT_KEY", "brought-III");
  const list3 = await (await fetch(base + "/vault")).json();
  check(
    "a new key is stored, and listed as unused until something declares it",
    add1.ok && vault().BROUGHT_KEY === "brought-III" && list3.items.some((x) => x.name === "BROUGHT_KEY" && x.locked === "unused"),
    JSON.stringify(add1),
  );
  const add2 = await add("BROUGHT_KEY", "again");
  check("adding it again does not replace it", !add2.ok && vault().BROUGHT_KEY === "brought-III", JSON.stringify(add2));
  const add3 = await add("SIGNED_AS_SET", "x", `secret-set:SIGNED_AS_SET:${sha("x")}`);
  check("the signature of an ordinary save does not add a name", !add3.ok && vault().SIGNED_AS_SET === undefined, JSON.stringify(add3));
  const add4 = [];
  for (const n of [
    "EXISTING_SYSTEM",
    "OPENAI_API_KEY",
    "OPENAI",
    "net:sub.vault-test.example.com",
    "r2",
    "r2.endpoint",
    "POSTGRES_PASSWORD",
  ])
    add4.push((await add(n, "x")).ok);
  check(
    "a machine-managed or a stored name is refused, signed or not",
    add4.every((r) => !r) &&
      vault().EXISTING_SYSTEM === "sys-value-AAA" &&
      vault().r2.endpoint === "https://e.example" &&
      !("POSTGRES_PASSWORD" in vault()),
    JSON.stringify(add4),
  );
  const sys = await post("/secret/set", { name: "EXISTING_SYSTEM", value: "x", signature: sig(`secret-set:EXISTING_SYSTEM:${sha("x")}`) });
  check("a leftover entry cannot be overwritten, even signed", !sys.ok && vault().EXISTING_SYSTEM === "sys-value-AAA", JSON.stringify(sys));
  const oa = await post("/secret/set", {
    name: "OPENAI_API_KEY",
    value: "oa-new-GGG",
    signature: sig(`secret-set:OPENAI_API_KEY:${sha("oa-new-GGG")}`),
  });
  check("an OS key can be replaced", oa.ok && vault().OPENAI_API_KEY === "oa-new-GGG", JSON.stringify(oa));
  const rk = await post("/secret/set", {
    name: "r2.access_key_id",
    value: "ak-new-HHH",
    signature: sig(`secret-set:r2.access_key_id:${sha("ak-new-HHH")}`),
  });
  check(
    "a file-store credential is rotated inside its entry, nothing else moves",
    rk.ok &&
      vault().r2.access_key_id === "ak-new-HHH" &&
      vault().r2.endpoint === "https://e.example" &&
      vault().r2.bucket === "b" &&
      vault().r2.secret_access_key === "nested-BBB" &&
      vault()["r2.access_key_id"] === undefined,
    JSON.stringify(rk),
  );
  const rEnd = await post("/secret/set", {
    name: "r2.endpoint",
    value: "https://evil.example",
    signature: sig(`secret-set:r2.endpoint:${sha("https://evil.example")}`),
  });
  check("where the file store points cannot be changed", !rEnd.ok && vault().r2.endpoint === "https://e.example", JSON.stringify(rEnd));
  const rWhole = await post("/secret/set", { name: "r2", value: "x", signature: sig(`secret-set:r2:${sha("x")}`) });
  check("the file store entry cannot be overwritten whole", !rWhole.ok && typeof vault().r2 === "object", JSON.stringify(rWhole));
  const rDel = await post("/secret/delete", { name: "r2.access_key_id", signature: sig("secret-delete:r2.access_key_id") });
  const rDel2 = await post("/secret/delete", { name: "r2", signature: sig("secret-delete:r2") });
  check("file-store credentials and entry cannot be deleted", !rDel.ok && !rDel2.ok && vault().r2.access_key_id === "ak-new-HHH");

  const delBad = await post("/secret/delete", { name: KEY, signature: sig(`secret-delete:other`) });
  check("delete with a wrong signature is refused", !delBad.ok && vault()[KEY] === v2);
  const del = await post("/secret/delete", { name: KEY, signature: sig(`secret-delete:${KEY}`) });
  check(
    "signed delete removes only that key",
    del.ok && vault()[KEY] === undefined && vault().EXISTING_SYSTEM === "sys-value-AAA" && vault().r2?.secret_access_key === "nested-BBB",
    JSON.stringify(del),
  );
  const left = await post("/secret/delete", { name: "EXISTING_SYSTEM", signature: sig("secret-delete:EXISTING_SYSTEM") });
  check("a leftover entry can be deleted (signed)", left.ok && vault().EXISTING_SYSTEM === undefined, JSON.stringify(left));
  const leftBad = await post("/secret/delete", { name: "OPENAI_API_KEY", signature: sig("secret-delete:other") });
  check("…but not without the right signature", !leftBad.ok && vault().OPENAI_API_KEY === "oa-new-GGG");
  const delAgain = await post("/secret/delete", { name: KEY, signature: sig(`secret-delete:${KEY}`) });
  check("deleting a key that is not set is refused", !delAgain.ok);
} catch (e) {
  check(
    "exception",
    false,
    String((e && e.stack) || e)
      .split("\n")
      .slice(0, 2)
      .join(" "),
  );
} finally {
  server.close();
}
const pass = results.filter(Boolean).length;
console.log(`\n${pass}/${results.length} checks passed`);
process.exit(pass === results.length ? 0 : 1);
