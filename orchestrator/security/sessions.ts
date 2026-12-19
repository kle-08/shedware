// Sessions: how the shell proves, on every request, that it runs on one of the owner's paired devices.
//
//   1. POST /session/challenge        → a random nonce (valid one minute, single use)
//   2. the device signs "session:<nonce>" with its private key (which never leaves the browser)
//   3. POST /session/open {nonce, signature} → a random token, valid twelve hours
//   4. every other request carries the token: `Authorization: Bearer …`, or the `pai_session` cookie for what
//      a page loads without script (images, the event stream, a beacon)
//
// There is no password: possession of a paired device's key IS the login. Sessions live in memory, so a
// restart ends them and the shell signs a new challenge by itself. Sensitive actions are still signed one by
// one (security/devices.ts); a stolen token alone cannot approve, delete or change a secret.
//
// A session belongs to the page that opened it. The token also travels as a cookie, and a cookie is sent by
// EVERY page of the same host whatever its port: a page on localhost:5173 (another project's dev server, a
// local tool's web screen) could call the API with the owner's session, because every loopback origin passes
// the origin check (AUDIT.md S29). So the Origin a session was opened from is kept, and a request that names
// another Origin is refused. A request with no Origin header (a script, an image the page loads) is not
// judged here: a page cannot read what such a request returns.
//
// Until a first device is paired there is nothing to protect and no key to check against: the API is open,
// exactly as long as it takes the owner to open the shell once. `PAI_AUTH=off` keeps it open (tests, a
// throwaway instance) — never for an orchestrator that holds real data.
import { randomBytes } from "node:crypto";
import { settings } from "../config/settings.ts";
import { deviceKeyFor, isPaired } from "./devices.ts";

const NONCE_MS = 60 * 1000,
  SESSION_MS = 12 * 60 * 60 * 1000;
const nonces = new Map<string, number>(); // nonce -> expiry
const sessions = new Map<string, { device: string; expires: number; origin: string | null }>();
const originKey = (origin: unknown): string | null => (typeof origin === "string" && origin.trim() ? origin.trim().toLowerCase() : null);
const rand = (): string => randomBytes(32).toString("base64url");

/** A token for the browser probes this orchestrator starts itself (build gates). Never leaves the process
 *  except in the environment of those probe scripts; NOT given to the build agent. */
const probe = rand();
export const probeToken = (): string => probe;

export const authRequired = (): boolean => settings.raw("PAI_AUTH") !== "off" && isPaired();

export const newChallenge = (now: number = Date.now()): { nonce: string } => {
  for (const [n, exp] of nonces) if (exp < now) nonces.delete(n);
  if (nonces.size > 500) nonces.clear(); // a flood of challenges costs nothing but memory: drop them
  const nonce = rand();
  nonces.set(nonce, now + NONCE_MS);
  return { nonce };
};

export type OpenResult = { ok: true; token: string; expires_in: number } | { ok: false; error: string; not_paired?: boolean };

/**
 * @param origin the Origin header of the request that opens the session (none for a script): the session is
 *               then good only for requests from that page
 */
export const openSession = (
  { nonce, signature }: { nonce?: unknown; signature?: unknown },
  now: number = Date.now(),
  origin?: unknown,
): OpenResult => {
  if (!isPaired()) return { ok: false, error: "no device is paired yet", not_paired: true };
  const n = String(nonce || ""),
    exp = nonces.get(n);
  nonces.delete(n); // single use, whatever happens next
  if (!exp || exp < now) return { ok: false, error: "the challenge has expired; ask for a new one" };
  const device = deviceKeyFor(`session:${n}`, signature);
  if (!device) return { ok: false, error: "this device is not paired", not_paired: true };
  for (const [t, s] of sessions) if (s.expires < now) sessions.delete(t);
  const token = rand();
  sessions.set(token, { device, expires: now + SESSION_MS, origin: originKey(origin) });
  return { ok: true, token, expires_in: Math.round(SESSION_MS / 1000) };
};

export const sessionValid = (token: string | null | undefined, now: number = Date.now()): boolean => {
  if (!token) return false;
  if (token === probe) return true;
  const s = sessions.get(token);
  if (!s) return false;
  if (s.expires < now) {
    sessions.delete(token);
    return false;
  }
  return true;
};

/**
 * May a request that names this Origin use this session? Yes for the page that opened it, for a request with
 * no Origin header, for a session a script opened (no page to tie it to), and for the orchestrator's own probe.
 */
export const sessionFromOrigin = (token: string | null | undefined, origin: unknown): boolean => {
  if (!token || token === probe) return true;
  const s = sessions.get(token);
  const asked = originKey(origin);
  return !s || s.origin === null || asked === null || s.origin === asked;
};

/** The token a request carries: the Authorization header, else the session cookie. */
export const tokenOf = (headers: { authorization?: string; cookie?: string }): string | null => {
  const a = headers.authorization;
  if (a && a.startsWith("Bearer ")) return a.slice(7).trim() || null;
  const m = /(?:^|;\s*)pai_session=([A-Za-z0-9_-]+)/.exec(headers.cookie || "");
  return m ? m[1] : null;
};

/** The key of the device behind a session token (null for none, or for a probe). */
export const sessionDevice = (token: string | null | undefined): string | null => (token && sessions.get(token)?.device) || null;

/** End every session of one device (it was removed). */
export const dropSessionsOf = (pub: string): void => {
  for (const [t, s] of sessions) if (s.device === pub) sessions.delete(t);
};

/** For tests. */
export const resetSessions = (): void => {
  nonces.clear();
  sessions.clear();
};
