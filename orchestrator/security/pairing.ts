// The one-time code that lets a NEW device be paired once a first device exists. It is printed in the
// orchestrator's terminal (whoever can read that already owns the machine), works once, and is replaced the
// moment it is used. Five wrong guesses lock pairing for ten minutes.
import { randomInt, timingSafeEqual } from "node:crypto";
import { log } from "../lib/log.ts";

const ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789"; // no 0/O, 1/I/L
const LOCK_MS = 10 * 60 * 1000,
  MAX_FAILS = 5;

let current: string | null = null;
let fails: number[] = [];

const fresh = (): string => Array.from({ length: 8 }, () => ALPHABET[randomInt(ALPHABET.length)]).join("");
const shown = (code: string): string => `${code.slice(0, 4)}-${code.slice(4)}`;
const clean = (given: unknown): string =>
  String(given || "")
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, "");

/** The code currently valid (made on first use), as shown to the owner. */
export const pairingCode = (): string => {
  if (!current) current = fresh();
  return shown(current);
};

let announcedAt = 0;
/** A device that is not paired asked to be. Returns true when the owner should be told now (at most once a
 *  minute, so a page that keeps asking cannot flood the terminal, the inbox or the owner's devices). */
export const announceOnRequest = (now: number = Date.now()): boolean => {
  if (now - announcedAt < 60 * 1000) return false;
  announcedAt = now;
  announcePairingCode();
  return true;
};

/** Print the current code. Called at boot when a device is already paired, and after each use. */
export const announcePairingCode = (): void =>
  log.info("pair", `to pair another device, enter this code on it: ${pairingCode()}  (one use)`);

export const checkPairingCode = (given: unknown, now: number = Date.now()): { ok: boolean; locked?: boolean } => {
  fails = fails.filter((t) => now - t < LOCK_MS);
  if (fails.length >= MAX_FAILS) return { ok: false, locked: true };
  const g = clean(given);
  if (!g) return { ok: false };
  if (!current) current = fresh();
  const a = Buffer.from(g.padEnd(16).slice(0, 16)),
    b = Buffer.from(current.padEnd(16).slice(0, 16));
  if (g.length === current.length && timingSafeEqual(a, b)) {
    current = fresh();
    fails = [];
    announcePairingCode();
    return { ok: true };
  }
  fails.push(now);
  return { ok: false, locked: fails.length >= MAX_FAILS };
};

/** For tests. */
export const resetPairing = (): void => {
  current = null;
  fails = [];
  announcedAt = 0;
};
