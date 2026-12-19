// Reading the vault: the one file of secrets (provider keys, connector tokens, bucket credentials) in the key
// folder. Seven modules each had their own copy of this read. A value read here must never be logged,
// returned to a client, or put in a prompt.
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { paths } from "../config/paths.ts";

/** The vault's path (it may not exist yet). */
export const vaultFile = (): string => paths.keyDir("secrets.json");

/** The whole vault, or null when it is missing or unreadable. */
export const readVault = (): Record<string, unknown> | null => {
  try {
    const all = JSON.parse(readFileSync(vaultFile(), "utf8"));
    return all && typeof all === "object" ? all : null;
  } catch {
    return null;
  }
};

/** One secret by name; null when the vault or the name is absent. */
export const readVaultSecret = (name: string): any => {
  const all = readVault();
  return all ? (all[name] ?? null) : null;
};

/** Thrown when the vault exists but cannot be read as JSON. Nothing may be written over it in that state. */
export class VaultUnreadable extends Error {}

/**
 * Change the vault: `change` receives the current secrets and edits them in place.
 * - A vault that does not exist yet starts empty.
 * - A vault that EXISTS but cannot be read or parsed is left alone and VaultUnreadable is thrown. (Three
 *   writers used to treat that as "empty" and write the result back, which erased every secret: AUDIT.md B10.)
 * - The new content is written to a temporary file (mode 0600) and renamed over the old one, so a crash
 *   mid-write cannot leave half a file.
 */
export const updateVault = (change: (secrets: Record<string, any>) => void): void => {
  const file = vaultFile();
  let secrets: Record<string, any> = {};
  if (existsSync(file)) {
    try {
      const parsed = JSON.parse(readFileSync(file, "utf8"));
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("not an object");
      secrets = parsed;
    } catch (e) {
      throw new VaultUnreadable(
        `the vault exists but cannot be read (${String((e as Error).message).slice(0, 80)}); it was left untouched`,
      );
    }
  }
  change(secrets);
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(secrets, null, 2), { mode: 0o600 });
  chmodSync(tmp, 0o600);
  renameSync(tmp, file);
};
