// The owner's devices. Each browser that runs the shell has its own key pair; the private key never leaves
// it. The orchestrator keeps the PUBLIC keys of the devices that were paired, and a sensitive action (approve,
// delete, set a secret, upload, register a connector) counts only when one of them signed it.
//
// Pairing: the first device is accepted as it is (there is nothing to protect yet). Every later device must
// present the one-time code the orchestrator prints in its terminal (pairing.ts). Before this file there was
// ONE stored key and `POST /pair` replaced it for anyone who asked — and the shell asked on every load — so
// the signatures proved nothing (AUDIT.md S1).
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { paths } from "../config/paths.ts";
import { readJsonOr } from "../lib/json-file.ts";
import { createHash } from "node:crypto";
import { rmSync } from "node:fs";
import { verifyWith } from "./keys.mjs";
import { checkPairingCode } from "./pairing.ts";

export type Device = { pub: string; label: string; added: string };

/** The first device's key (also where tests put theirs). */
const firstKeyFile = (): string => paths.state("PAI_DEVICE_PUB", "device.pub");
/** Devices paired after the first. */
const listFile = (): string => paths.registry("devices.json");

const norm = (pem: unknown): string =>
  String(pem || "")
    .replace(/\r/g, "")
    .trim();
const looksLikeKey = (pem: string): boolean =>
  /^-----BEGIN PUBLIC KEY-----\n[A-Za-z0-9+/=\n]+\n-----END PUBLIC KEY-----$/.test(pem) && pem.length < 2000;

const later = (): Device[] => {
  const list = readJsonOr(listFile(), []);
  return Array.isArray(list) ? list.filter((d) => d && typeof d.pub === "string") : [];
};

/** Every paired device, the first one first. */
export const pairedDevices = (): Device[] => {
  const out: Device[] = [];
  try {
    if (existsSync(firstKeyFile())) out.push({ pub: norm(readFileSync(firstKeyFile(), "utf8")), label: "first device", added: "" });
  } catch {
    /* unreadable: treated as not paired */
  }
  for (const d of later()) if (!out.some((x) => x.pub === norm(d.pub))) out.push({ ...d, pub: norm(d.pub) });
  return out.filter((d) => d.pub);
};

export const isPaired = (): boolean => pairedDevices().length > 0;

/** A short public name for a device: the start of the hash of its key. */
export const deviceId = (pub: string): string => createHash("sha256").update(norm(pub)).digest("hex").slice(0, 12);

/** Forget a device. The last one cannot be removed: with none left the API would be open again. */
export const removeDevice = (id: string): { ok: boolean; pub?: string; error?: string } => {
  const all = pairedDevices();
  const target = all.find((d) => deviceId(d.pub) === id);
  if (!target) return { ok: false, error: "no such device" };
  if (all.length === 1) return { ok: false, error: "the last device cannot be removed" };
  const rest = all.filter((d) => d !== target);
  // The first key's file holds whichever device is now first; the others live in the list.
  writeFileSync(firstKeyFile(), rest[0].pub + "\n");
  if (rest.length > 1)
    writeFileSync(
      listFile(),
      JSON.stringify(
        rest.slice(1).map((d) => ({ pub: d.pub, label: d.label, added: d.added })),
        null,
        2,
      ),
    );
  else rmSync(listFile(), { force: true });
  return { ok: true, pub: target.pub };
};

// A device signature is "<time in ms>.<base64 signature>", made over "<message>\n<time>". The time makes it
// useless a few minutes later, and each signature is accepted once: a captured one cannot be replayed (before,
// a signature over a constant such as "purge:all" worked forever — AUDIT.md S4).
const FRESH_MS = 5 * 60 * 1000;
const used = new Map<string, number>(); // signature -> when it may be forgotten

const parts = (signature: unknown): { ts: number; sig: string } | null => {
  const m = typeof signature === "string" ? /^([1-9]\d{11,13})\.([A-Za-z0-9+/=_-]{40,200})$/.exec(signature) : null;
  return m ? { ts: Number(m[1]), sig: m[2] } : null;
};
/**
 * What "the same signature" means for accepting it once: its time and its BYTES. The text is not enough: the
 * same bytes can be written with or without padding, in either base64 alphabet, or with other unused bits
 * at the end, and each spelling was accepted again (found 2026-12-18).
 */
const sameSignatureKey = (p: { ts: number; sig: string }): string => `${p.ts}.${Buffer.from(p.sig, "base64").toString("hex")}`;

/** Did `pub` make this signature over `message`, recently? Pure: nothing is recorded. */
export const signedBy = (pub: string, message: string, signature: unknown, now: number = Date.now()): boolean => {
  const p = parts(signature);
  if (!p || Math.abs(now - p.ts) > FRESH_MS) return false;
  try {
    return verifyWith(pub, `${message}\n${p.ts}`, p.sig) === true;
  } catch {
    return false; // a stored key that cannot be parsed never verifies
  }
};

/** The key of the paired device that made this signature (recently), or null. Pure. */
export const deviceKeyFor = (message: string, signature: unknown, now: number = Date.now()): string | null => {
  for (const d of pairedDevices()) if (signedBy(d.pub, message, signature, now)) return d.pub;
  return null;
};

/** Did one of the owner's paired devices sign this message? Accepts a given signature ONCE. */
export const verifyDevice = (message: string, signature: unknown, now: number = Date.now()): boolean => {
  if (deviceKeyFor(message, signature, now) === null) return false;
  for (const [k, exp] of used) if (exp < now) used.delete(k);
  const key = sameSignatureKey(parts(signature)!);
  if (used.has(key)) return false;
  used.set(key, now + 2 * FRESH_MS);
  return true;
};

export type PairResult = { ok: boolean; already?: boolean; first?: boolean; needs_code?: boolean; locked?: boolean; error?: string };

/** Register a device's public key. See the header for the rule. */
export const pairDevice = ({ pub, code, label }: { pub?: unknown; code?: unknown; label?: unknown }): PairResult => {
  const key = norm(pub);
  if (!looksLikeKey(key)) return { ok: false, error: "not a public key" };
  const have = pairedDevices();
  if (have.some((d) => d.pub === key)) return { ok: true, already: true };
  if (!have.length) {
    mkdirSync(dirname(firstKeyFile()), { recursive: true });
    writeFileSync(firstKeyFile(), key + "\n");
    return { ok: true, first: true };
  }
  const c = checkPairingCode(code);
  if (!c.ok)
    return {
      ok: false,
      needs_code: true,
      locked: c.locked,
      error: c.locked ? "too many wrong codes; wait a few minutes" : code ? "wrong pairing code" : "pairing code required",
    };
  mkdirSync(dirname(listFile()), { recursive: true });
  writeFileSync(
    listFile(),
    JSON.stringify([...later(), { pub: key, label: String(label || "").slice(0, 60), added: new Date().toISOString() }], null, 2),
  );
  return { ok: true };
};
