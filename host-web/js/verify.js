// Device-side signature check (spec §7): before launching a bundle, verify its
// SIGNATURES against the trusted owner/agent public keys. A tampered or
// unsigned bundle is refused. The owner-vs-agent policy (what each key is
// allowed to sign) is enforced by the orchestrator; the device verifies
// provenance.

import { makeT } from "./lang.js";

const KEYS = new URL("../keys/", import.meta.url);
const t = makeT({
  missing: { vi: "thiếu {sums}/{sigs}", en: "missing {sums}/{sigs}" },
  badsig: { vi: "chữ ký không hợp lệ", en: "invalid signature" },
});

/** Convert an SPKI PEM to an Ed25519 verify key. */
const importPub = async (pem) => {
  const b64 = pem.replace(/-----[^-]+-----/g, "").replace(/\s+/g, "");
  const der = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
  return crypto.subtle.importKey("spki", der, { name: "Ed25519" }, false, ["verify"]);
};

let trustedPromise = null;
const trusted = () => {
  if (!trustedPromise) {
    trustedPromise = (async () => {
      const out = {};
      for (const name of ["owner", "agent"]) {
        try {
          const pem = await (await fetch(new URL(`${name}.pub`, KEYS))).text();
          out[name] = await importPub(pem);
        } catch {
          /* key absent */
        }
      }
      return out;
    })();
  }
  return trustedPromise;
};

/**
 * Verify a SHA256SUMS file against its SIGNATURES using the trusted keys.
 * @returns {Promise<{ok:boolean, by?:string, reason?:string}>}
 */
export const verifyFiles = async (baseUrl, sumsName, sigsName, bust = "") => {
  const q = bust ? `?b=${encodeURIComponent(bust)}` : "";
  let sums, sigs;
  try {
    sums = await (await fetch(new URL(sumsName + q, baseUrl))).text();
    sigs = await (await fetch(new URL(sigsName + q, baseUrl))).json();
  } catch {
    return { ok: false, reason: t("missing", { sums: sumsName, sigs: sigsName }) };
  }
  const keys = await trusted();
  const data = new TextEncoder().encode(sums);
  for (const name of ["owner", "agent"]) {
    const sig = sigs[name];
    if (!sig || !keys[name]) continue;
    const bytes = Uint8Array.from(atob(sig), (c) => c.charCodeAt(0));
    try {
      if (await crypto.subtle.verify({ name: "Ed25519" }, keys[name], bytes, data)) {
        return { ok: true, by: name };
      }
    } catch {
      /* try next */
    }
  }
  return { ok: false, reason: t("badsig") };
};

/** Verify an app bundle (SHA256SUMS/SIGNATURES). */
export const verifyBundle = (baseUrl, bust = "") => verifyFiles(baseUrl, "SHA256SUMS", "SIGNATURES", bust);
