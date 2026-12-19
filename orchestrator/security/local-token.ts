// The local token: how a script run ON this machine proves it, without a paired device.
//
// A new random token is written at every start to the key folder (`local-token`, readable by the owner of the
// process only). Whoever can read that folder already holds the orchestrator's own signing keys, so the token
// gives nothing more than that access does; a page in a browser, another machine on the network and the build
// agent (the cage hides the key folder) cannot read it. It opens ONLY the routes that ask for it — today one:
// importing an app from a folder (POST /import, build/import.ts) — and never stands in for a session.
import { randomBytes, timingSafeEqual } from "node:crypto";
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { paths } from "../config/paths.ts";

let token = "";

export const localTokenFile = (): string => paths.keyDir("local-token");

/** Make this start's token and write it where a local script reads it. */
export const issueLocalToken = (): void => {
  token = randomBytes(32).toString("base64url");
  mkdirSync(paths.keyDir(), { recursive: true, mode: 0o700 });
  writeFileSync(localTokenFile(), token, { mode: 0o600 });
  chmodSync(localTokenFile(), 0o600);
};

/** Is this the token of the running orchestrator? False until one was issued. */
export const localTokenValid = (given: string | null | undefined): boolean => {
  if (!token || !given) return false;
  const a = Buffer.from(given),
    b = Buffer.from(token);
  return a.length === b.length && timingSafeEqual(a, b);
};
