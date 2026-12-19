// Validates every contract example against its JSON Schema.
//
// Layout per schema <name>:
//   contracts/schema/<name>.schema.json
//   contracts/examples/<name>/valid/*       -> MUST validate
//   contracts/examples/<name>/invalid/*     -> MUST fail; the failure must
//     mention the substring given for that file in invalid/_expect.json
//     (matched against the serialized Ajv errors: message, instancePath,
//     schema keyword, and params).
//
// Examples may be .json, .toml, or .yaml/.yml; each is parsed to a plain
// object before validation so the schemas apply to the real on-disk format.
//
// Exit code is non-zero if any example is misclassified.

import { readFileSync, readdirSync, existsSync } from "node:fs";
import { join, dirname, extname, basename } from "node:path";
import { fileURLToPath } from "node:url";
import Ajv2020 from "ajv/dist/2020.js";
import addFormats from "ajv-formats";
import { parse as parseToml } from "smol-toml";
import { parse as parseYaml } from "yaml";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const SCHEMA_DIR = join(ROOT, "contracts", "schema");
const EXAMPLES_DIR = join(ROOT, "contracts", "examples");

const SCHEMAS = ["cards", "view", "manifest", "event", "tokens", "home", "rules", "canvas", "entity", "oplog", "type"];

// strictTypes is off because card/block type is enforced by the parent schema,
// so the oneOf branches intentionally omit a redundant `type: "object"`.
const ajv = new Ajv2020({ allErrors: true, strict: true, strictTypes: false, allowUnionTypes: true });
addFormats(ajv);

/** @param {string} file */
const parseFile = (file) => {
  const text = readFileSync(file, "utf8");
  const ext = extname(file).toLowerCase();
  if (ext === ".json") return JSON.parse(text);
  if (ext === ".toml") return parseToml(text);
  if (ext === ".yaml" || ext === ".yml") return parseYaml(text);
  throw new Error(`unsupported example extension: ${ext}`);
};

/** @param {string} dir */
const listExamples = (dir) =>
  existsSync(dir)
    ? readdirSync(dir)
        .filter((f) => !f.startsWith("_") && /\.(json|toml|ya?ml)$/i.test(f))
        .sort()
    : [];

let failures = 0;
let checked = 0;

for (const name of SCHEMAS) {
  const schemaPath = join(SCHEMA_DIR, `${name}.schema.json`);
  const validate = ajv.compile(JSON.parse(readFileSync(schemaPath, "utf8")));

  const validDir = join(EXAMPLES_DIR, name, "valid");
  const invalidDir = join(EXAMPLES_DIR, name, "invalid");

  for (const f of listExamples(validDir)) {
    checked++;
    const ok = validate(parseFile(join(validDir, f)));
    if (!ok) {
      failures++;
      console.error(`FAIL  ${name}/valid/${f}  should be valid but was rejected:`);
      console.error("      " + ajv.errorsText(validate.errors, { separator: "\n      " }));
    } else {
      console.log(`ok    ${name}/valid/${f}`);
    }
  }

  const expectPath = join(invalidDir, "_expect.json");
  const expect = existsSync(expectPath) ? JSON.parse(readFileSync(expectPath, "utf8")) : {};
  for (const f of listExamples(invalidDir)) {
    checked++;
    const ok = validate(parseFile(join(invalidDir, f)));
    if (ok) {
      failures++;
      console.error(`FAIL  ${name}/invalid/${f}  should be rejected but passed`);
      continue;
    }
    const want = expect[f];
    if (want === undefined) {
      failures++;
      console.error(`FAIL  ${name}/invalid/${f}  rejected, but no expected error in _expect.json`);
      continue;
    }
    const haystack = JSON.stringify(validate.errors);
    if (!haystack.includes(want)) {
      failures++;
      console.error(`FAIL  ${name}/invalid/${f}  rejected, but expected error "${want}" not found in:`);
      console.error("      " + ajv.errorsText(validate.errors, { separator: "\n      " }));
    } else {
      console.log(`ok    ${name}/invalid/${f}  (caught: ${want})`);
    }
  }
}

console.log(`\n${checked} examples checked, ${failures} failure(s).`);
process.exit(failures === 0 ? 0 : 1);
