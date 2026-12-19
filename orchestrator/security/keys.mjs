// ed25519 keys and signing. Keys live OUTSIDE the repo (~/.config/pai-os),
// beyond Claude Code's read access (deny rule in .claude/settings.json). The
// orchestrator process — not the app-builder agent — holds them and signs.
import { paths } from "../config/paths.ts";
import { createHash, generateKeyPairSync, sign as edSign, verify as edVerify, createPrivateKey, createPublicKey } from "node:crypto";
import { readFileSync, writeFileSync, mkdirSync, existsSync, chmodSync } from "node:fs";
import { join } from "node:path";
import { homedir } from "node:os";

const KEY_DIR = paths.keyDir();

const keyPaths = (name) => ({
  priv: join(KEY_DIR, `${name}.key`),
  pub: join(KEY_DIR, `${name}.pub`),
});

const genKeypair = (name) => {
  const { priv, pub } = keyPaths(name);
  const { publicKey, privateKey } = generateKeyPairSync("ed25519", {
    publicKeyEncoding: { type: "spki", format: "pem" },
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
  });
  writeFileSync(priv, privateKey, { mode: 0o600 });
  writeFileSync(pub, publicKey, { mode: 0o644 });
  chmodSync(priv, 0o600);
};

/** Create owner + agent keys if absent. Returns their public-key PEMs. */
export const ensureKeys = () => {
  mkdirSync(KEY_DIR, { recursive: true, mode: 0o700 });
  for (const name of ["owner", "agent"]) {
    if (!existsSync(keyPaths(name).priv)) genKeypair(name);
  }
  return {
    owner: readFileSync(keyPaths("owner").pub, "utf8"),
    agent: readFileSync(keyPaths("agent").pub, "utf8"),
  };
};

/** @param {"owner"|"agent"} name @param {Buffer|string} data @returns {string} base64 sig */
export const signAs = (name, data) => {
  const priv = createPrivateKey(readFileSync(keyPaths(name).priv, "utf8"));
  return edSign(null, Buffer.from(data), priv).toString("base64");
};

/** @param {string} pubPem @param {Buffer|string} data @param {string} sigB64 */
export const verifyWith = (pubPem, data, sigB64) => {
  try {
    const pub = createPublicKey(pubPem);
    return edVerify(null, Buffer.from(data), pub, Buffer.from(sigB64, "base64"));
  } catch {
    return false;
  }
};

/** SHA256SUMS text over named byte blobs: "<hex>  <name>\n". */
export const sha256sums = (files) =>
  files.map(({ name, bytes }) => `${createHash("sha256").update(bytes).digest("hex")}  ${name}`).join("\n") + "\n";

export const sha256hex = (bytes) => createHash("sha256").update(bytes).digest("hex");

export const publicKeyDir = KEY_DIR;
