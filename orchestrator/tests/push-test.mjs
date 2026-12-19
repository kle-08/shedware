// Tests for notifications to the owner's devices (push.mjs): the encryption against the worked example in
// RFC 8291 (so a real browser can read what we send), the request signature, the device list, and sending.
// Run: node orchestrator/tests/push-test.mjs   (needs node 22)
import "./test-env.mjs"; // FIRST: throwaway folders + the write guard
import { encryptPush, vapidHeader, endpointAllowed, createPush } from "../notify/push.mjs";
import { createPublicKey, verify, createECDH } from "node:crypto";
import { mkdtempSync, rmSync, readdirSync, statSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

let pass = 0,
  fail = 0;
const ok = (c, m) => {
  console.log((c ? "ok    " : "FAIL  ") + m);
  c ? pass++ : fail++;
};
const u = (s) => Buffer.from(s, "base64url");

// ── RFC 8291 §5 + Appendix A: same keys, salt and plaintext must give the same bytes ──
// (The key material below is the PUBLISHED example from the RFC, not a secret — hence the scanner allow marks.)
{
  const keys = {
    p256dh: "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4",
    auth: "BTBZMqHH6r4Tts7J_aSIgg",
  }; // gitleaks:allow
  const body = encryptPush(keys, u("V2hlbiBJIGdyb3cgdXAsIEkgd2FudCB0byBiZSBhIHdhdGVybWVsb24"), {
    salt: u("DGv6ra1nlYgDCS1FRnbzlw"),
    privateKey: u("yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw"),
  }); // gitleaks:allow
  // the RFC prints the header and the ciphertext as two base64url strings: compare bytes, not text
  const want = Buffer.concat([
    u("DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8"),
    u("8pfeW0KbunFT06SuDKoJH9Ql87S1QUrdirN6GcG7sFz1y1sqLgVi1VhjVkHsUoEsbI_0LpXMuGvnzQ"),
  ]);
  ok(body.equals(want), "the encrypted message matches the RFC 8291 example byte for byte");
  let threw = false;
  try {
    encryptPush({ p256dh: "AAAA", auth: keys.auth }, Buffer.from("x"));
  } catch {
    threw = true;
  }
  ok(threw, "malformed device keys are refused");
}

// ── which endpoints the orchestrator will POST to ──
ok(
  endpointAllowed("https://fcm.googleapis.com/fcm/send/abc") &&
    endpointAllowed("https://updates.push.services.mozilla.com/wpush/v2/x") &&
    endpointAllowed("https://web.push.apple.com/Q"),
  "the browsers' push services are accepted",
);
ok(
  !endpointAllowed("https://127.0.0.1:8790/keys") &&
    !endpointAllowed("http://fcm.googleapis.com/x") &&
    !endpointAllowed("https://evil.example/fcm.googleapis.com") &&
    !endpointAllowed("https://googleapis.com.evil.example/x"),
  "anything else is refused (never an arbitrary host)",
);

const dir = mkdtempSync(join(tmpdir(), "pai-push-"));
try {
  const calls = [];
  let status = 201;
  const push = createPush({
    dir,
    fetchImpl: async (url, init) => {
      calls.push({ url, init });
      return { status };
    },
  });
  const pub = push.publicKey();
  ok(u(pub).length === 65 && u(pub)[0] === 4 && push.publicKey() === pub, "one key pair is made and kept");
  ok(
    readdirSync(dir).every((f) => (statSync(join(dir, f)).mode & 0o077) === 0),
    "key file is private to the owner (0600)",
  );

  // a real device key pair, as a browser would make
  const dev = createECDH("prime256v1");
  dev.generateKeys();
  const sub = (endpoint) => ({
    endpoint,
    keys: { p256dh: dev.getPublicKey().toString("base64url"), auth: Buffer.alloc(16, 7).toString("base64url") },
  });
  ok(push.subscribe(sub("https://evil.example/x")).ok === false, "a device pointing at an unknown host is not registered");
  ok(
    push.subscribe(sub("https://fcm.googleapis.com/fcm/send/one"), "Máy bàn").ok &&
      push.subscribe(sub("https://fcm.googleapis.com/fcm/send/one"), "Máy bàn").devices === 1,
    "registering the same device twice keeps one entry",
  );
  push.subscribe(sub("https://updates.push.services.mozilla.com/wpush/v2/two"), "Điện thoại");
  const shown = JSON.stringify(push.devices());
  ok(
    push.devices().length === 2 && !shown.includes("send/one") && !shown.includes(dev.getPublicKey().toString("base64url")),
    "the device list shown to the page carries no endpoint and no key",
  );

  let r = await push.send({ title: "Nhắc việc", body: "Uống nước", app: "nhac-viec" });
  ok(r.sent === 2 && calls.length === 2, "one notification goes to every device");
  const c = calls[0];
  ok(
    c.init.headers["content-encoding"] === "aes128gcm" &&
      Buffer.isBuffer(c.init.body) &&
      !c.init.body.toString("latin1").includes("Uống") &&
      !c.init.body.includes(Buffer.from("nhac-viec")),
    "the body is encrypted (the text is not in it)",
  );
  const m = c.init.headers.authorization.match(/^vapid t=([^.]+)\.([^.]+)\.([^,]+), k=(.+)$/);
  const claims = JSON.parse(u(m[2]).toString());
  const jwk = { kty: "EC", crv: "P-256", x: u(pub).subarray(1, 33).toString("base64url"), y: u(pub).subarray(33).toString("base64url") };
  ok(
    m[4] === pub &&
      verify(
        "sha256",
        Buffer.from(`${m[1]}.${m[2]}`),
        { key: createPublicKey({ key: jwk, format: "jwk" }), dsaEncoding: "ieee-p1363" },
        u(m[3]),
      ),
    "the request is signed with this OS's key",
  );
  ok(
    claims.aud === "https://fcm.googleapis.com" &&
      claims.exp > Date.now() / 1000 &&
      claims.exp - Date.now() / 1000 <= 24 * 3600 &&
      /^mailto:.+@pai-os\.invalid$/.test(claims.sub),
    "the signature names the push service, expires within a day, and carries no personal contact",
  );

  status = 410;
  r = await push.send({ title: "x" });
  ok(r.sent === 0 && push.devices().length === 0, "a device its push service no longer knows is forgotten");
  r = await push.send({ title: "x" });
  ok(r.ok === false && r.devices === 0, "with no device registered nothing is sent");
  ok(!readFileSync(join(dir, "push-vapid.json"), "utf8").includes("Nhắc việc"), "no message is written to disk");
} finally {
  rmSync(dir, { recursive: true, force: true });
}

console.log(`\n${pass}/${pass + fail} checks passed`);
process.exit(fail ? 1 : 0);
