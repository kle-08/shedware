// Reads a manifest.toml and prints the fields the web host needs as JSON.
import { readFileSync } from "node:fs";
import { parse as parseToml } from "smol-toml";

const m = parseToml(readFileSync(process.argv[2], "utf8"));
const out = {
  id: m.id,
  name: m.name,
  version: m.version,
  tier: m.tier,
  capabilities: {
    storage: m.capabilities?.storage ?? false,
    notify: m.capabilities?.notify ?? false,
  },
};
process.stdout.write(JSON.stringify(out));
