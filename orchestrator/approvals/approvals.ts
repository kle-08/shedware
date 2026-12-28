// Approvals: a build that gained a sensitive capability, a service envelope or a customization waits here until the owner's device signs it; only then is it installed or launched.
// Moved out of server.mjs verbatim (AUDIT.md Phase 3).
import type { createBuildFlow } from "../build/flow.ts";
import type { createNotifications } from "../notify/notifications.ts";
import type { createServices } from "../services/services.ts";
import type { createShellLayout } from "../shell/layout.ts";
import type { CoreDeps } from "../types/os.ts";
import { isPaired, verifyDevice, deviceKeyFor, pairedDevices } from "../security/devices.ts";
import { log } from "../lib/log.ts";
import { existsSync, readFileSync } from "node:fs";
import { paths } from "../config/paths.ts";
import { verifyWith } from "../security/keys.mjs";
import { capsAdded, finalizeApproval } from "../build/pipeline.mjs";
import { badSignature } from "../lib/fail.ts";

// What this module is given. The core dependencies are typed (types/os.ts); the rest are still `any`.
type Deps = Pick<CoreDeps, "db" | "broadcast" | "logActivity" | "tx"> & {
  ctx: any;
  verifyAndReport: ReturnType<typeof createBuildFlow>["verifyAndReport"];
  pinAppWidget: ReturnType<typeof createShellLayout>["pinAppWidget"];
  launchApprovedService: ReturnType<typeof createServices>["launchApprovedService"];
  serviceState: ReturnType<typeof createServices>["serviceState"];
  offerSecrets: ReturnType<typeof createServices>["offerSecrets"];
  serviceReport: ReturnType<typeof createServices>["serviceReport"];
  settleNotifs: ReturnType<typeof createNotifications>["settleNotifs"];
};

/**
 * What waits for the owner's signature, as the shell draws it again after a reload or a reconnect. An app's
 * card names the capabilities the build GAINS over the installed version — the same list the card had when the
 * build ended. (It used to name every key of the capability table, so a card drawn again listed
 * "notifications" for an app that had asked for none, and everything an app already held.)
 */
export const pendingList = (pending: Map<any, any>) => {
  const out: any[] = [];
  for (const [request_id, p] of pending.entries()) {
    if (p.kind === "service")
      out.push({
        request_id,
        kind: "service",
        bundleHash: p.bundleHash,
        name: p.svc?.id,
        envelope: p.svc?.envelope,
        newPackages: p.svc?.newPackages || [],
        imageReplaced: p.svc?.imageReplaced === true,
      });
    else {
      const caps = p.spec?.capabilities || {};
      out.push({
        request_id,
        kind: "app",
        bundleHash: p.bundleHash,
        spec: { id: p.spec?.id, name: p.spec?.name, tier: p.spec?.tier }, // the tier: the card says what a graphics app is
        caps,
        capsAdded: capsAdded(p.prevCaps || null, caps),
      });
    }
  }
  return out;
};

/** The paired device's public key: owner-only routes are signed by it. */
const DEVICE_PUB = paths.state("PAI_DEVICE_PUB", "device.pub");

export const createApprovals = ({
  db,
  ctx,
  broadcast,
  logActivity,
  verifyAndReport,
  pinAppWidget,
  launchApprovedService,
  serviceState,
  offerSecrets,
  serviceReport,
  settleNotifs,
  tx,
}: Deps) => {
  const handleApproval = async (body: any) => {
    const pending = ctx.pending.get(body.request_id);
    if (!pending) {
      log.info("approval", `req=${body.request_id} — NO pending (expired/wrong id)`);
      return { ok: false, error: "no pending request" };
    }
    if (!isPaired()) return { ok: false, error: "no paired device" };

    // Service approval: the owner device-signed the capability envelope hash. Only now do we launch
    // the AI-built service WITH its grants (data/net sockets + secrets). Nothing ran before this.
    if (pending.kind === "service") {
      const msg = `${body.request_id}:${pending.bundleHash}:${body.decision}`;
      if (!verifyDevice(msg, body.signature)) return badSignature();
      ctx.pending.delete(body.request_id);
      if (body.decision !== "approve") {
        logActivity("service", tx("svc.rejected", { id: pending.svc.id }));
        return { ok: false, error: "rejected by owner" };
      }
      const { id, image, port, envelope, dataPath } = pending.svc;
      const r = await launchApprovedService(id, image, port, envelope, dataPath || "/data");
      if (r.ok) {
        broadcast({ type: "service-change", id });
        // Report what it can DO, not just that the container started (give it a moment to boot).
        await new Promise<any>((res) => setTimeout(res, 2500));
        const st = await serviceState(id);
        broadcast({ type: "reply", text: tx("svc.approved", { report: serviceReport(st) }) });
        offerSecrets(id, st);
      } else broadcast({ type: "reply", text: tx("svc.approved.failed", { id, error: String(r.error).slice(0, 140) }) });
      return r.ok ? { ok: true, id, hostPort: r.hostPort } : { ok: false, error: r.error };
    }
    // Diagnostics: tell a hash mismatch apart from a key mismatch.
    const expectMsg = `${body.request_id}:${pending.bundleHash}:${body.decision}`;
    const hashMatch = body.bundle_hash === undefined || body.bundle_hash === pending.bundleHash;
    const sigOk = deviceKeyFor(expectMsg, body.signature) !== null; // for the log line only: does not use the signature up
    log.info(
      "approval",
      `req=${body.request_id} kind=${pending.kind || "-"} decision=${body.decision} ` +
        `hashMatch=${hashMatch} (pending=${String(pending.bundleHash).slice(0, 8)} client=${String(body.bundle_hash).slice(0, 8)}) sigOk=${sigOk}`,
    );

    // The pipeline re-checks the signature against ONE key: hand it the paired device that signed.
    const r = finalizeApproval(ctx, body.request_id, body, deviceKeyFor(expectMsg, body.signature) || pairedDevices()[0].pub);
    // Approved or refused, the request is over: the "approval needed" notice for this app is settled with it.
    // (A bad signature leaves the request waiting, and the notice with it.)
    if (!ctx.pending.has(body.request_id) && pending.spec?.id) settleNotifs("approval-" + pending.spec.id);
    if (r.ok) {
      db.setStatus(body.request_id, "published", r);
      logActivity("build", tx("build.approved", { name: r.spec.nameVi || r.spec.id })); // feed was stuck on "chờ duyệt"
      pinAppWidget(r.spec); // auto-pin a widget app
      broadcast({ type: "version", app: r.spec.id, version: r.spec.version });
      // Close the loop after approval too: verify fit (widget) + report back (background).
      verifyAndReport(r.spec, r.spec.id, r.spec.nameVi || r.spec.id).catch(() => {});
    }
    return r;
  };
  return { handleApproval };
};
