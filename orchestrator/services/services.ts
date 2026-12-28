// The service tier: launching an approved service with exactly its envelope, its real state, the secrets it
// waits for (names only — values never leave the vault), building and modifying a custom service, its
// configuration, and the curated backing stores. Also the owner-facing side of the vault (list, set, delete).
// Moved out of server.mjs verbatim (AUDIT.md Phase 3).
import type { createBucketAccess } from "../integrations/bucket.ts";
import type { createConnectors } from "../integrations/connectors.ts";
import type { createServiceSockets } from "./sockets.ts";
import type { CoreDeps } from "../types/os.ts";
import { updateVault } from "../security/vault.ts";
import { modelKeyNames } from "../llm/provider-setting.ts";
import { isPaired, verifyDevice } from "../security/devices.ts";
import { createHash, randomBytes } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { getBucketReg, loadBuckets, resolveBucketCfg } from "../integrations/bucket-registry.mjs";
import { isCancelled, throwIfCancelled } from "../build/build-control.mjs";
import { slugify } from "../build/builder.mjs";
import { paths } from "../config/paths.ts";
import { loadConnectors } from "../integrations/connector-registry.mjs";
import { readVaultSecret } from "../security/vault.ts";
import { getMcpReg, loadMcps, missingSecrets as mcpMissingSecrets, secretNames as mcpSecretNames } from "../integrations/mcps.mjs";
import { MESSAGES } from "../i18n/messages/server.mjs";
import { authSecretNames, missingProviderKeys, providerKeyName } from "../integrations/net.mjs";
import { covered as bucketCovered } from "../runtime/service-bucket.mjs";
import { addedPackages } from "../runtime/service-packages.ts";
import { buildServiceApp, serviceReadiness } from "../build/service-build.mjs";
import {
  SERVICE_CATALOG,
  catalogEntry,
  ensureServiceSource,
  getService,
  listServices,
  nextVersion,
  podmanReady,
  startService,
  statusService,
  updateService,
} from "../runtime/services.mjs";
import { R2_FIELDS, newNameProblem, vaultCatalog } from "../security/vault-catalog.mjs";

// What this module is given. The core dependencies are typed (types/os.ts); the rest are still `any`.
type Deps = Pick<CoreDeps, "db" | "entities" | "broadcast" | "logActivity" | "tx"> & {
  ctx: any;
  builds: any;
  BUCKETS_REGISTRY: ReturnType<typeof createBucketAccess>["BUCKETS_REGISTRY"];
  MCP_REGISTRY: ReturnType<typeof createConnectors>["MCP_REGISTRY"];
  CONNECTORS_REGISTRY: ReturnType<typeof createConnectors>["CONNECTORS_REGISTRY"];
  reportConnector: ReturnType<typeof createConnectors>["reportConnector"];
  openDataSocket: ReturnType<typeof createServiceSockets>["openDataSocket"];
  closeDataSocket: ReturnType<typeof createServiceSockets>["closeDataSocket"];
  openNetSocket: ReturnType<typeof createServiceSockets>["openNetSocket"];
  closeNetSocket: ReturnType<typeof createServiceSockets>["closeNetSocket"];
  openBucketSocket: ReturnType<typeof createServiceSockets>["openBucketSocket"];
  closeBucketSocket: ReturnType<typeof createServiceSockets>["closeBucketSocket"];
};

/** The paired device's public key: owner-only routes are signed by it. */
const DEVICE_PUB = paths.state("PAI_DEVICE_PUB", "device.pub");

// Does `next` reach anything `prev` did not? (new secret / host / data type / connector name / package) →
// only then does a MODIFY need the owner's signature again; a pure code change relaunches as-is.
export const envelopeBroadened = (prev: any = {}, next: any = {}) => {
  const covered = (h: any) => (prev.net || []).some((p: any) => h === p || h.endsWith("." + p));
  if ((next.secrets || []).some((n: any) => !(prev.secrets || []).includes(n))) return true;
  if ((next.net || []).some((h: any) => !covered(h))) return true;
  if ((next.ws || []).some((h: any) => !(prev.ws || []).some((p: any) => h === p || h.endsWith("." + p)))) return true;
  for (const k of ["read", "write", "subscribe"])
    if (((next.data || {})[k] || []).some((t: any) => !((prev.data || {})[k] || []).includes(t))) return true;
  // A package the approved version did not have: code from others that would run with the grants already given.
  if (addedPackages(prev.packages, next.packages).length) return true;
  if (next.connector && next.connector !== (prev.connector || null)) return true;
  if (next.bucket) {
    if (!prev.bucket || prev.bucket.name !== next.bucket.name) return true;
    for (const k of ["read", "write"]) if ((next.bucket[k] || []).some((p: any) => !bucketCovered(prev.bucket[k], p))) return true;
  }
  return false;
};

/**
 * Does a change to this approved service replace an image setup of its own? True for a service from before the OS
 * wrote the Dockerfile (its envelope is not marked `built: "os"`), unless its Dockerfile was the starter's.
 */
export const imageSetupReplaced = (approved: any, seedDockerfile: unknown): boolean =>
  !!approved && approved.built !== "os" && seedDockerfile !== "plain";

/**
 * The requests of this service that wait for the owner, by id. A build that comes after them holds what they
 * held (it started from the source they left), so their cards are taken back: answering an old one later would
 * put the service back on an older image.
 */
export const waitingRequestsOf = (pending: Iterable<[string, any]>, id: string): string[] =>
  [...pending].filter(([, p]) => p?.kind === "service" && p.svc?.id === id && /^localhost\//.test(p.svc.image || "")).map(([key]) => key);

export const createServices = ({
  db,
  entities,
  ctx,
  broadcast,
  logActivity,
  builds,
  BUCKETS_REGISTRY,
  MCP_REGISTRY,
  CONNECTORS_REGISTRY,
  reportConnector,
  openDataSocket,
  closeDataSocket,
  openNetSocket,
  closeNetSocket,
  openBucketSocket,
  closeBucketSocket,
  tx,
}: Deps) => {
  const VAULT_DIR = paths.keyDir();
  const VAULT_FILE = join(VAULT_DIR, "secrets.json");
  // Read one secret value from the VM vault by name (never leaves this process; never logged).
  const loadVaultSecret = (name: any) => readVaultSecret(name);
  // Ensure a secret exists — generate a strong random one and persist it if missing (used to give a
  // backing store, e.g. Postgres, a password without the owner typing one; the consuming service
  // shares the same value via its [capabilities.secrets]). Value never logged.
  const ensureVaultSecret = (name: any) => {
    if (loadVaultSecret(name) != null) return false;
    // updateVault refuses (throws) when the vault exists but cannot be read: better no new secret than none at all.
    updateVault((cur) => {
      cur[name] = randomBytes(24).toString("base64url");
    });
    return true;
  };

  // Launch an APPROVED service with exactly its envelope: data socket (approved types), net socket
  // (approved hosts), and secrets (approved names resolved from the vault, injected as env). The
  // envelope is persisted so boot-resume re-applies the same grants. Nothing here is attached before
  // the owner's device-signature (handleServiceApproval).
  const launchApprovedService = async (id: any, image: any, port: any, envelope: any = {}, dataPath = "/data") => {
    // Settings: the service's declared [config] defaults, overridden by what the owner set later
    // (set_service_config → row.config). Plain env, not secrets.
    const env = { ...(envelope.baseEnv || {}), ...(envelope.config || {}), ...(getService(id)?.config || {}) },
      mounts = [];
    const data = envelope.data || null;
    if (data) {
      const sock = openDataSocket(id, data);
      mounts.push(`${sock}:/run/pai/data.sock`);
      env.PAI_DATA_SOCK = "/run/pai/data.sock";
      env.PAI_SERVICE_ID = id;
    } else closeDataSocket(id);
    const hosts = Array.isArray(envelope.net) ? envelope.net : [];
    const wsHosts = Array.isArray(envelope.ws) ? envelope.ws : [];
    if (hosts.length || wsHosts.length) {
      const nsock = openNetSocket(id, hosts, wsHosts);
      mounts.push(`${nsock}:/run/pai/net.sock`);
      env.PAI_NET_SOCK = "/run/pai/net.sock";
    } else closeNetSocket(id);
    if (envelope.bucket) {
      const bsock = openBucketSocket(id, envelope.bucket);
      mounts.push(`${bsock}:/run/pai/bucket.sock`);
      env.PAI_BUCKET_SOCK = "/run/pai/bucket.sock";
    } else closeBucketSocket(id);
    const names = Array.isArray(envelope.secrets) ? envelope.secrets : [];
    const grantedSecrets = [],
      missingSecrets = [];
    for (const nm of names) {
      const v = loadVaultSecret(nm);
      if (v != null) {
        env[nm] = v;
        grantedSecrets.push(nm);
      } else missingSecrets.push(nm);
    }
    const s = await (startService as any)({
      id,
      image,
      port,
      env,
      mounts,
      dataGrants: data,
      envelope,
      dataPath,
      meta: { connector: envelope.connector || null },
    });
    if (s.ok)
      logActivity(
        "service",
        tx("svc.running.log", {
          id,
          port: s.hostPort,
          missing: missingSecrets.length ? tx("svc.running.missing", { names: missingSecrets.join(",") }) : "",
        }),
      );
    return { ...s, grantedSecrets, missingSecrets };
  };

  // What a service can actually do RIGHT NOW — "container is up" is not "works". Combines the
  // container state, the service's own GET /readyz, and what the vault is missing (NAMES only).
  const serviceState = async (id: any) => {
    const row = getService(id);
    if (!row) return null;
    const env = row.envelope || {};
    const st = await statusService(id);
    const missingSecrets = (env.secrets || []).filter((n: any) => loadVaultSecret(n) == null);
    const missingKeys = missingProviderKeys(env.net || []).map((k) => k.secret);
    const rd = st.running ? await serviceReadiness(row.hostPort) : { known: true, ready: false, missing: [], detail: "" };
    const custom = /^localhost\//.test(row.image || "");
    const bucketProblem = env.bucket
      ? !getBucketReg(BUCKETS_REGISTRY, env.bucket.name)
        ? tx("err.bucket.unregistered", { name: env.bucket.name })
        : resolveBucketCfg(getBucketReg(BUCKETS_REGISTRY, env.bucket.name)).ok
          ? null
          : tx("err.bucket.noKeys", { name: env.bucket.name })
      : null;
    const notReady = [
      ...(bucketProblem ? [bucketProblem] : []),
      ...(missingSecrets.length ? [tx("svc.notReady.secrets", { names: missingSecrets.join(", ") })] : []),
      ...(missingKeys.length ? [tx("svc.notReady.keys", { names: missingKeys.join(", ") })] : []),
      ...((rd.missing || []).filter((m) => !missingSecrets.includes(m)).length
        ? [tx("svc.notReady.config", { names: rd.missing.filter((m) => !missingSecrets.includes(m)).join(", ") })]
        : []),
      ...(st.running && rd.known && !rd.ready && !(rd.missing || []).length
        ? [tx("svc.notReady.readyz", { detail: rd.detail ? ` (${rd.detail})` : "" })]
        : []),
    ];
    return {
      id,
      custom,
      running: !!st.running,
      enabled: !!row.enabled,
      missingSecrets,
      missingKeys,
      ready: !!st.running && (custom ? rd.known && rd.ready : true) && !missingSecrets.length && !missingKeys.length && !bucketProblem,
      bucket: env.bucket || null,
      readyKnown: custom ? rd.known : true,
      notReady,
      secrets: env.secrets || [],
      net: env.net || [],
      ws: env.ws || [],
      connector: row.connector || env.connector || null,
      config: { ...(env.config || {}), ...(row.config || {}) },
      configKeys: Object.keys(env.config || {}),
      version: (String(row.image || "").match(/:(\d+)$/) || [])[1] || null,
    };
  };
  // Vault names a service is entitled to have set by the owner: its approved secret names + the
  // key of any known key-requiring provider among its approved hosts. Nothing else is writable
  // through /secret/set, so the form can never overwrite an unrelated vault entry (OAuth tokens…).
  const serviceSecretNames = (id: any) => {
    const env = getService(id)?.envelope || {};
    return [...new Set([...(env.secrets || []), ...(env.net || []).filter(providerKeyName).flatMap(authSecretNames)])];
  };
  const writeVaultSecret = (name: any, value: any) => {
    updateVault((cur) => {
      // "r2.<field>" rotates one credential INSIDE the structured file-store entry; everything else is a flat name.
      const r2f = name.startsWith("r2.") ? name.slice(3) : null;
      if (r2f && R2_FIELDS.includes(r2f) && cur.r2 && typeof cur.r2 === "object") cur.r2[r2f] = value;
      else cur[name] = value;
    });
  };
  // The vault as the owner's Settings page shows it (names + status + users, never a value). The same list is
  // the allowlist for /secret/set and /secret/delete.
  const vaultItems = () => {
    const present = new Map();
    try {
      if (existsSync(VAULT_FILE))
        for (const [k, v] of Object.entries<any>(JSON.parse(readFileSync(VAULT_FILE, "utf8")))) {
          present.set(k, typeof v === "string" ? "string" : "other");
          if (k === "r2" && v && typeof v === "object")
            for (const f of R2_FIELDS) if (typeof v[f] === "string" && v[f]) present.set(`r2.${f}`, "string");
        }
    } catch {
      /* not there or not valid JSON: keep the default */
    }
    const apps = db.allApps().map((a: any) => {
      let caps: Record<string, any> = {};
      try {
        caps = JSON.parse(a.caps || "{}");
      } catch {
        /* not there or not valid JSON: keep the default */
      }
      return { id: a.app_id, name: a.name || a.app_id, hosts: caps.net?.hosts || [] };
    });
    return vaultCatalog({
      present,
      apps,
      services: listServices().map((x) => ({ id: x.id, envelope: getService(x.id)?.envelope || {} })),
      mcps: Object.values(loadMcps(MCP_REGISTRY)),
      connectors: Object.values(loadConnectors(CONNECTORS_REGISTRY)),
      buckets: Object.values(loadBuckets(BUCKETS_REGISTRY)),
      models: modelKeyNames(),
    });
  };
  // Why a vault entry cannot be edited (keyed by vault-catalog's `locked` value); undefined for an unknown one.
  const lockWhy = (locked: any) => ((MESSAGES as Record<string, unknown>)[`vault.lock.${locked}`] ? tx(`vault.lock.${locked}`) : undefined);
  /** Show the owner a form for the secrets a service still lacks (values go device → vault, never chat). */
  const offerSecrets = (id: any, st: any) => {
    const names = [...new Set([...(st?.missingSecrets || []), ...(st?.missingKeys || [])])];
    if (names.length) broadcast({ type: "job-result", result: { status: "need_secrets", service: id, names } });
    return names;
  };
  const askSecrets = async (id: any) => {
    const st = await serviceState(id);
    if (!st) return { tool: "ask_secrets", status: "failed", id, error: tx("err.service.notFound") };
    const names = offerSecrets(id, st);
    if (!names.length) broadcast({ type: "reply", text: tx("svc.secrets.none", { id }) });
    return { tool: "ask_secrets", status: names.length ? "asked" : "none_missing", id, names };
  };
  // Owner types a secret on their paired device → signed → stored in the VM vault → the services
  // that use it restart. The value is never logged, broadcast, or returned.
  const handleSecretSet = async (body: any) => {
    if (!isPaired()) return { ok: false, error: "no paired device" };
    const name = String(body.name || ""),
      value = typeof body.value === "string" ? body.value : "";
    if (!value || value.length > 8192) return { ok: false, error: tx("err.secret.value") };
    // Writable = a name something declares (service, connector, bucket, an app's net host) and that is not
    // machine-managed; or, asked for as a new key and signed as one, a name nothing has.
    const items = vaultItems();
    const fresh = body.new === true;
    if (fresh) {
      const generated = Object.values(SERVICE_CATALOG).flatMap((c) => c.secrets);
      const why = newNameProblem(name, items, generated);
      if (why) return { ok: false, error: tx(`err.secret.new.${why}`) };
    } else {
      const item = items.find((x) => x.name === name);
      if (!item) return { ok: false, error: tx("err.secret.unused") };
      if (item.locked) return { ok: false, error: lockWhy(item.locked) };
    }
    const users = listServices().filter((x) => serviceSecretNames(x.id).includes(name));
    const connectors = (Object.values(loadMcps(MCP_REGISTRY)) as any[])
      .filter((rec) => mcpSecretNames(rec).includes(name))
      .map((rec) => rec.id);
    const hash = createHash("sha256").update(value).digest("hex");
    if (!verifyDevice(`${fresh ? "secret-new" : "secret-set"}:${name}:${hash}`, body.signature))
      return { ok: false, error: "bad device signature" };
    try {
      writeVaultSecret(name, value);
    } catch {
      return { ok: false, error: tx("err.vault.unreadable") }; // the vault is damaged: nothing was written over it
    }
    logActivity("service", tx("secret.saved", { name }));
    for (const cid of connectors) if (!mcpMissingSecrets(getMcpReg(MCP_REGISTRY, cid)).length) reportConnector(cid).catch(() => {});
    return { ok: true, name, services: users.filter((x) => x.enabled).map((x) => x.id), connectors };
  };
  // Owner removes a key (signed). Same allowlist as setting one; whatever used it reports the key missing.
  const handleSecretDelete = async (body: any) => {
    if (!isPaired()) return { ok: false, error: "no paired device" };
    const name = String(body.name || "");
    const item = vaultItems().find((x) => x.name === name);
    if (!item || !item.set) return { ok: false, error: tx("err.secret.absent") };
    // A leftover nothing reads may be deleted (that is all one can do with it); the file store's credentials
    // may be rotated but not removed.
    if (item.locked && item.locked !== "unused") return { ok: false, error: lockWhy(item.locked) };
    if (name.startsWith("r2.")) return { ok: false, error: tx("err.secret.r2") };
    if (!verifyDevice(`secret-delete:${name}`, body.signature)) return { ok: false, error: "bad device signature" };
    try {
      updateVault((cur) => {
        delete cur[name];
      });
    } catch {
      return { ok: false, error: tx("err.vault.unreadable") };
    }
    logActivity("service", tx("secret.deleted", { name }));
    return { ok: true, name, users: item.users };
  };
  /** One honest owner-facing line about a service (in the OS language). */
  const serviceReport = (st: any) => {
    if (!st) return tx("err.service.notFound");
    if (!st.running) return tx("svc.report.stopped", { id: st.id });
    if (st.notReady.length) return tx("svc.report.notReady", { id: st.id, why: st.notReady.join("; ") });
    if (!st.readyKnown) return tx("svc.report.unknown", { id: st.id });
    return tx("svc.report.ready", { id: st.id, connector: st.connector ? tx("svc.report.connector", { name: st.connector }) : "" });
  };
  // Boot supervisor: re-start each enabled service, re-applying its persisted envelope (data/net
  // sockets + secrets from the vault). Legacy rows (dataGrants, no envelope) map to a data-only envelope.
  const resumeAllServices = async () => {
    for (const s of listServices()) {
      if (!s.enabled) continue;
      const envelope = s.envelope || (s.dataGrants ? { data: s.dataGrants, net: [], secrets: [] } : {});
      const r: any = await launchApprovedService(s.id, s.image, s.port, envelope, s.dataPath || "/data").catch((e) => ({
        ok: false,
        error: String(e),
      }));
      logActivity(
        "service",
        r.ok ? tx("svc.resumed", { id: s.id, port: r.hostPort }) : tx("svc.error", { id: s.id, error: String(r.error).slice(0, 80) }),
      );
    }
  };

  // Build a custom backend SERVICE (Level 2): agent writes the server → rootless build →
  // run + health-check (service-build.mjs). Background; reports over SSE. Left RUNNING on success.
  const svcBuilding = new Set(); // service ids with a build in flight
  /** Take back the cards of this service's earlier builds (waitingRequestsOf), on every device. */
  const dropWaiting = (id: string) => {
    const gone = waitingRequestsOf(ctx.pending.entries(), id);
    for (const key of gone) ctx.pending.delete(key);
    if (gone.length) broadcast({ type: "approval-gone", request_ids: gone });
  };
  const runServiceBuild = ({ id, name, text, modify }: any) => {
    const label = name || id;
    if (svcBuilding.has(id))
      return { tool: modify ? "modify_service" : "create_service", status: "failed", error: tx("err.service.building") };
    svcBuilding.add(id);
    const build = builds.begin({ id, kind: "service", name: label, text, watched: true }); // the owner asked for it
    logActivity("service", tx(modify ? "svc.modify.start.log" : "svc.build.start.log", { name: label }));
    broadcast({ type: "reply", text: tx(modify ? "svc.modify.start" : "svc.build.start", { name: label }) });
    builds
      .run(build, async () => {
        if (!(await podmanReady())) {
          broadcast({ type: "reply", text: tx("svc.noRuntime") });
          return;
        }
        const seedDir = modify ? await ensureServiceSource(id) : null;
        if (modify && !seedDir) {
          broadcast({ type: "reply", text: tx("svc.noSource", { id }) });
          return;
        }
        // Build + grantless health check in a probe container; the running version is not touched.
        const r = await (buildServiceApp as any)({
          id,
          text,
          seedDir,
          // After the running image and after every build of this service that still waits for an answer.
          version: nextVersion(
            id,
            [...ctx.pending.values()].filter((p: any) => p.kind === "service" && p.svc?.id === id).map((p: any) => p.svc.image),
          ),
          onProgress: (p: any) => broadcast({ type: "progress", phase: p.phase }),
        });
        if (!r.ok) {
          logActivity("service", tx("svc.error", { id, error: String(r.error).slice(0, 100) }));
          broadcast({
            type: "reply",
            text: tx(modify ? "svc.modify.failed" : "svc.build.failed", { name: label, error: String(r.error).slice(0, 160) }),
          });
          return;
        }
        throwIfCancelled(); // stopped by the owner: no swap, no approval card — the running version stays
        const envelope = r.envelope || { data: null, net: [], secrets: [] };
        const prev = getService(id);
        // A service from before the OS wrote the Dockerfile, whose own one was not the starter's (or is gone):
        // what it installed or started may be missing from the new image, and the trial run would not notice.
        const imageReplaced = modify && imageSetupReplaced(prev?.envelope, r.seedDockerfile);
        if (modify && prev?.envelope && !imageReplaced && !envelopeBroadened(prev.envelope, envelope)) {
          // Same reach as the owner already approved → swap the code in, keep grants + settings.
          const l = await launchApprovedService(id, r.image, r.port, envelope, prev.dataPath || "/data");
          if (!l.ok) {
            broadcast({ type: "reply", text: tx("svc.newVersion.failed", { id, error: String(l.error).slice(0, 140) }) });
            return;
          }
          dropWaiting(id);
          broadcast({ type: "service-change", id });
          await new Promise<any>((res) => setTimeout(res, 2500));
          logActivity("service", tx("svc.updated.log", { id }));
          broadcast({ type: "reply", text: tx("svc.updated", { report: serviceReport(await serviceState(id)) }) });
          return;
        }
        const reqId = "svc_" + entities.ulid();
        // The image too: the owner signs for THIS build (its tag is no other build's: nextVersion above).
        const bundleHash = createHash("sha256")
          .update(JSON.stringify({ id, envelope, image: r.image }))
          .digest("hex");
        // For the card of a change: which packages the running version does not have (the list itself is signed).
        const newPackages = modify && prev?.envelope ? addedPackages(prev.envelope.packages, envelope.packages) : [];
        dropWaiting(id);
        ctx.pending.set(reqId, {
          kind: "service",
          bundleHash,
          svc: { id, image: r.image, port: r.port, envelope, dataPath: prev?.dataPath, newPackages, imageReplaced },
        });
        logActivity("service", tx("svc.awaiting", { id }));
        broadcast({
          type: "job-result",
          result: {
            status: "awaiting_approval",
            kind: "service",
            request_id: reqId,
            bundleHash,
            name: label,
            envelope,
            newPackages,
            imageReplaced,
          },
        });
      })
      .catch((e: any) => {
        if (isCancelled(e)) logActivity("service", tx("svc.build.cancelled", { id }));
        else broadcast({ type: "reply", text: tx("svc.error", { id, error: String((e && e.message) || e).slice(0, 120) }) });
      })
      .finally(() => {
        svcBuilding.delete(id);
        builds.end(build);
      });
    return { tool: modify ? "modify_service" : "create_service", status: "building", id };
  };
  // Build a custom backend SERVICE (Level 2): agent writes the server → rootless build →
  // probe-run + health-check (service-build.mjs). Background; reports over SSE. Owner approves to run.
  const startServiceBuild = (text: any, name: any) => {
    const id = slugify(name || String(text).slice(0, 30));
    if (!id) return { tool: "create_service", status: "failed", error: tx("err.name.invalid") };
    return runServiceBuild({ id, name, text, modify: false });
  };
  // Change an EXISTING custom service's code from its stored source.
  const startServiceModify = (id: any, text: any) => {
    const row = getService(id);
    if (!row || !/^localhost\//.test(row.image || ""))
      return { tool: "modify_service", status: "failed", error: tx("err.service.notCustom") };
    return runServiceBuild({ id, text, modify: true });
  };
  // (Re)start an already-approved service with its stored envelope + settings.
  const restartService = async (id: any) => {
    const row = getService(id);
    if (!row || !row.envelope) return { tool: "start_service", status: "failed", id, error: tx("err.service.neverApproved") };
    const l = await launchApprovedService(id, row.image, row.port, row.envelope, row.dataPath || "/data");
    if (!l.ok) return { tool: "start_service", status: "failed", id, error: String(l.error).slice(0, 140) };
    broadcast({ type: "service-change", id });
    await new Promise<any>((res) => setTimeout(res, 2500));
    const st = await serviceState(id);
    const text = serviceReport(st);
    broadcast({ type: "reply", text });
    offerSecrets(id, st);
    return { tool: "start_service", status: "started", id, report: text };
  };
  // Owner-set SETTINGS (non-secret env) for a service, limited to the keys it declared in [config].
  // Stored on the registry row and injected at launch — no rebuild. Secrets never go through here.
  const setServiceConfig = async (id: any, envIn: any) => {
    const row = getService(id);
    const fail = (error: any) => {
      broadcast({ type: "reply", text: tx("svc.config.failed", { id, error }) });
      return { tool: "set_service_config", status: "failed", id, error };
    };
    if (!row || !row.envelope) return fail(tx("err.service.notApproved"));
    const declared = Object.keys(row.envelope.config || {});
    if (!declared.length) return fail(tx("err.service.noSettings"));
    const next = { ...(row.config || {}) };
    for (const [k, v] of Object.entries(envIn || {})) {
      if (!declared.includes(k)) return fail(tx("err.service.notSetting", { key: k, list: declared.join(", ") }));
      if ((row.envelope.secrets || []).includes(k)) return fail(tx("err.service.isSecret", { key: k }));
      next[k] = String(v).slice(0, 2000);
    }
    updateService(id, { config: next });
    logActivity("service", tx("svc.config.changed", { id, keys: Object.keys(envIn || {}).join(", ") }));
    if (!row.enabled) {
      broadcast({ type: "reply", text: tx("svc.config.saved", { id }) });
      return { tool: "set_service_config", status: "saved", id };
    }
    const r = await restartService(id);
    return { ...r, tool: "set_service_config", status: r.status === "started" ? "applied" : "failed" };
  };

  // Level 1: stand up a CURATED backing store (Redis/Postgres…) from the catalog. No build/agent —
  // just run a trusted image on the internal net, reachable by other services at `pai-svc-<id>`.
  // Still owner-approved (consistency + any auto-generated secret). No data/net sockets (backing
  // stores don't touch the OS entity layer or the internet).
  const startCatalogService = (kind: any, name: any) => {
    const entry = catalogEntry(kind);
    if (!entry)
      return {
        tool: "add_backing_service",
        status: "failed",
        error: tx("err.catalog.unknown", { kind, list: Object.keys(SERVICE_CATALOG).join(", ") }),
      };
    const id = slugify(name || kind);
    for (const s of entry.secrets) ensureVaultSecret(s); // generate a strong password if none yet
    const envelope = {
      data: null,
      net: [],
      secrets: entry.secrets,
      baseEnv: entry.env,
      catalog: String(kind).toLowerCase(),
      image: entry.image,
    };
    const reqId = "svc_" + entities.ulid();
    const bundleHash = createHash("sha256").update(JSON.stringify({ id, envelope })).digest("hex");
    ctx.pending.set(reqId, {
      kind: "service",
      bundleHash,
      svc: { id, image: entry.image, port: entry.port, dataPath: entry.dataPath, envelope },
    });
    logActivity("service", tx("svc.catalog.awaiting", { kind, id }));
    return {
      tool: "add_backing_service",
      status: "awaiting_approval",
      kind: "service",
      request_id: reqId,
      bundleHash,
      name: name || id,
      envelope,
    };
  };
  return {
    launchApprovedService,
    serviceState,
    vaultItems,
    offerSecrets,
    askSecrets,
    handleSecretSet,
    handleSecretDelete,
    serviceReport,
    resumeAllServices,
    startServiceBuild,
    startServiceModify,
    restartService,
    setServiceConfig,
    startCatalogService,
  };
};
