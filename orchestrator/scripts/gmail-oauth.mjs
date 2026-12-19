// One-time Gmail OAuth bootstrap for the `gmail` connector (docs/design/connector.md).
//
// Run ONCE by the owner to authorize the OS to read + send mail on their behalf:
//   GMAIL_CLIENT_SECRET=… node orchestrator/scripts/gmail-oauth.mjs <client_id>
// The client secret is read from the environment (or asked for), never from the command line: arguments are
// visible to every user of the machine (`ps`) and stay in the shell history.
//
// It runs the standard Desktop-app OAuth flow with PKCE:
//   1. starts a loopback server on 127.0.0.1:<random port>,
//   2. prints (and tries to open) the Google consent URL — you log in + click Allow,
//   3. captures the auth code at the loopback redirect, exchanges it for tokens,
//   4. writes refresh_token + access_token + client creds to the VAULT (never printed),
//   5. registers the `gmail` connector in registry/connectors.json (base_url + allow + secret refs).
//
// HEADLESS fallback (browser on another machine): the consent page will redirect to
// http://127.0.0.1:<port>/… which your other browser can't reach — just copy that failed
// URL from the address bar and PASTE it here at the prompt; the code is extracted from it.
//
// Least privilege: scopes are gmail.readonly (read) + gmail.send (send only — cannot delete/modify).
// Nothing here is printed to stdout except success + your email address; tokens stay in the vault.
import { updateVault } from "../security/vault.ts";
import { createServer } from "node:http";
import { createHash, randomBytes } from "node:crypto";
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { homedir } from "node:os";
import { readFileSync, writeFileSync, existsSync, mkdirSync } from "node:fs";
import { normalizeReg, saveConnectorReg } from "../integrations/connector-registry.mjs";
import { paths } from "../config/paths.ts";

const HERE = dirname(fileURLToPath(import.meta.url));
const CONNECTORS_REGISTRY = join(HERE, "..", "registry", "connectors.json");
const VAULT = paths.keyDir();
const SECRETS = join(VAULT, "secrets.json");

const SCOPES = ["https://www.googleapis.com/auth/gmail.readonly", "https://www.googleapis.com/auth/gmail.send"];
const AUTH_URI = "https://accounts.google.com/o/oauth2/v2/auth";
const TOKEN_URI = "https://oauth2.googleapis.com/token";

const b64url = (buf) => buf.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

const clientId = process.argv[2] || process.env.GMAIL_CLIENT_ID;
if (process.argv[3]) {
  console.error("The client secret is no longer taken as an argument (it would show in `ps` and the shell history).");
  console.error("Set GMAIL_CLIENT_SECRET in the environment, or run without it and type it when asked.");
  process.exit(2);
}
/** Ask for one line on the terminal. */
const ask = async (question) => {
  const { createInterface } = await import("node:readline/promises");
  const rl = createInterface({ input: process.stdin, output: process.stderr });
  try {
    return (await rl.question(question)).trim();
  } finally {
    rl.close();
  }
};
const clientSecret = process.env.GMAIL_CLIENT_SECRET || (clientId && process.stdin.isTTY ? await ask("Client secret: ") : "");
if (!clientId || !clientSecret) {
  console.error("Usage: GMAIL_CLIENT_SECRET=… node orchestrator/scripts/gmail-oauth.mjs <client_id>");
  console.error("  (GMAIL_CLIENT_ID may be set in the environment instead of the argument)");
  console.error("  Get these from Google Cloud Console → APIs & Services → Credentials → OAuth client (Desktop app).");
  process.exit(1);
}

const verifier = b64url(randomBytes(32));
const challenge = b64url(createHash("sha256").update(verifier).digest());
const state = b64url(randomBytes(16));

// Through the one safe writer: never over an unreadable vault, atomically, mode 0600.
const saveSecrets = (patch) => updateVault((all) => Object.assign(all, patch));

const exchangeCode = async (code, redirectUri) => {
  const form = new URLSearchParams({
    grant_type: "authorization_code",
    code,
    client_id: clientId,
    client_secret: clientSecret,
    redirect_uri: redirectUri,
    code_verifier: verifier,
  });
  const r = await fetch(TOKEN_URI, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: form.toString(),
  });
  const text = await r.text();
  if (!r.ok) throw new Error(`token exchange failed (${r.status}): ${text.slice(0, 300)}`);
  const j = JSON.parse(text);
  if (!j.refresh_token)
    throw new Error(
      "no refresh_token returned — revoke the app's access at myaccount.google.com/permissions and re-run (prompt=consent forces a fresh one).",
    );
  return j;
};

// Confirm the grant by reading the profile with the fresh access token — proves read works + names the account.
const whoami = async (accessToken) => {
  try {
    const r = await fetch("https://gmail.googleapis.com/gmail/v1/users/me/profile", {
      headers: { authorization: "Bearer " + accessToken },
    });
    if (r.ok) return JSON.parse(await r.text()).emailAddress || "(unknown)";
  } catch {
    /* not there or not valid JSON: keep the default */
  }
  return "(could not read profile — check the gmail.readonly scope)";
};

const finish = async (code, redirectUri) => {
  const tok = await exchangeCode(code, redirectUri);
  saveSecrets({
    GMAIL_CLIENT_ID: clientId,
    GMAIL_CLIENT_SECRET: clientSecret,
    GMAIL_REFRESH_TOKEN: tok.refresh_token,
    GMAIL_ACCESS_TOKEN: tok.access_token || "",
  });
  const norm = normalizeReg({
    id: "gmail",
    service: "gmail",
    base_url: "https://gmail.googleapis.com/",
    auth: {
      type: "oauth2",
      token_uri: TOKEN_URI,
      secret_refs: {
        access_token: "GMAIL_ACCESS_TOKEN",
        refresh_token: "GMAIL_REFRESH_TOKEN",
        client_id: "GMAIL_CLIENT_ID",
        client_secret: "GMAIL_CLIENT_SECRET",
      },
    },
    allow: {
      methods: ["GET", "POST"],
      // Scope is the hard gate (readonly+send); these paths are defense-in-depth (startsWith match).
      paths: ["gmail/v1/users/me/messages", "gmail/v1/users/me/threads", "gmail/v1/users/me/profile"],
    },
  });
  if (!norm.ok) throw new Error("registry build failed: " + norm.error);
  saveConnectorReg(CONNECTORS_REGISTRY, norm.rec);
  const who = await whoami(tok.access_token);
  console.log(`\n✓ Gmail connector authorized for: ${who}`);
  console.log(`✓ Tokens stored in vault (${SECRETS}) — not printed here.`);
  console.log(`✓ Connector "gmail" registered (${CONNECTORS_REGISTRY}).`);
  console.log(`  Scopes: gmail.readonly + gmail.send. The OS can now read + send on your behalf.`);
  console.log(`  No orchestrator restart needed — the registry is read live.\n`);
};

const codeFromUrl = (s) => {
  try {
    const u = new URL(s.trim());
    return { code: u.searchParams.get("code"), state: u.searchParams.get("state"), err: u.searchParams.get("error") };
  } catch {
    return { code: s.trim() || null };
  }
};

const main = async () => {
  const server = createServer(async (req, res) => {
    const u = new URL(req.url, "http://127.0.0.1");
    if (u.pathname !== "/") {
      res.writeHead(404).end();
      return;
    }
    const code = u.searchParams.get("code"),
      st = u.searchParams.get("state"),
      err = u.searchParams.get("error");
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    if (err) {
      res.end(`<h2>OAuth error: ${err}</h2><p>You can close this tab and re-run the script.</p>`);
      return;
    }
    if (st !== state) {
      res.end("<h2>State mismatch — aborting.</h2>");
      return;
    }
    res.end("<h2>✓ Authorized. You can close this tab and return to the terminal.</h2>");
    try {
      await finish(code, redirectUri);
      process.exit(0);
    } catch (e) {
      console.error("\n✗ " + (e.message || e));
      process.exit(1);
    }
  });

  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const port = server.address().port;
  const redirectUri = `http://127.0.0.1:${port}`;
  const authUrl =
    AUTH_URI +
    "?" +
    new URLSearchParams({
      client_id: clientId,
      redirect_uri: redirectUri,
      response_type: "code",
      scope: SCOPES.join(" "),
      access_type: "offline",
      prompt: "consent",
      code_challenge: challenge,
      code_challenge_method: "S256",
      state,
    }).toString();

  console.log("\nOpen this URL in a browser, log in, and click Allow:\n");
  console.log("  " + authUrl + "\n");
  // Best-effort auto-open on a machine with a desktop.
  for (const opener of ["xdg-open", "open"]) {
    try {
      spawn(opener, [authUrl], { stdio: "ignore", detached: true }).unref();
      break;
    } catch {
      /* no browser opener on this machine: the address is printed below */
    }
  }
  console.log("Waiting for the redirect… (if your browser is on another machine and shows");
  console.log("'can't connect', copy the full address-bar URL and paste it here, then Enter)\n");

  // Headless fallback: accept a pasted redirect URL or bare code on stdin.
  const rl = createInterface({ input: process.stdin });
  rl.on("line", async (line) => {
    const { code, state: st, err } = codeFromUrl(line);
    if (err) {
      console.error("OAuth error in pasted URL: " + err);
      return;
    }
    if (!code) return;
    if (st && st !== state) {
      console.error("State mismatch in pasted URL — aborting.");
      process.exit(1);
    }
    try {
      await finish(code, redirectUri);
      process.exit(0);
    } catch (e) {
      console.error("\n✗ " + (e.message || e));
      process.exit(1);
    }
  });
};

main().catch((e) => {
  console.error("✗ " + (e.message || e));
  process.exit(1);
});
