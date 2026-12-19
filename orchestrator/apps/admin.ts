// Owner-signed destructive operations: deleting an app (to the trash, with its widgets, flagging data left orphaned) and the development reset that wipes apps, data and blobs.
// Moved out of server.mjs verbatim (AUDIT.md Phase 3).
import type { createAppData } from "../data/app-data.ts";
import type { createShellLayout } from "../shell/layout.ts";
import type { CoreDeps } from "../types/os.ts";
import { isPaired, verifyDevice } from "../security/devices.ts";
import { existsSync, readFileSync } from "node:fs";
import { paths } from "../config/paths.ts";
import { nukeApp } from "../storage/file.mjs";
import { setOsLang } from "../i18n/i18n.mjs";
import { verifyWith } from "../security/keys.mjs";
import { deleteApp } from "../build/pipeline.mjs";
import { purgeAll } from "../storage/purge.mjs";

// What this module is given. The core dependencies are typed (types/os.ts); the rest are still `any`.
type Deps = Pick<CoreDeps, "db" | "entities" | "broadcast" | "logActivity" | "tx"> & {
  storedLang: any;
  orphanedTypes: ReturnType<typeof createAppData>["orphanedTypes"];
  patchShell: ReturnType<typeof createShellLayout>["patchShell"];
  removeWidgetsForApp: ReturnType<typeof createShellLayout>["removeWidgetsForApp"];
};

/** The paired device's public key: owner-only routes are signed by it. */
const DEVICE_PUB = paths.state("PAI_DEVICE_PUB", "device.pub");

export const createAppAdmin = ({
  db,
  entities,
  storedLang,
  broadcast,
  logActivity,
  orphanedTypes,
  patchShell,
  removeWidgetsForApp,
  tx,
}: Deps) => {
  const handleDelete = async (body: any) => {
    if (!isPaired()) return { ok: false, error: "no paired device" };
    if (!verifyDevice(`delete:${body.app_id}`, body.signature)) return { ok: false, error: "bad device signature" };
    // Capture the app's data types BEFORE deletion so we can flag any that go orphaned after.
    let appTypes: any[] = [];
    try {
      const d = JSON.parse(db.latestVersion(body.app_id)?.caps || "{}").data || {};
      appTypes = [...new Set([...(d.read || []), ...(d.write || [])])];
    } catch {
      /* not there or not valid JSON: keep the default */
    }
    const r = deleteApp(db, body.app_id);
    if (!r.ok) {
      logActivity("delete", tx("delete.missed", { id: body.app_id }));
      return r; // wrong/hallucinated id — fail loudly, don't fake success or nuke
    }
    // Nuke the app's private file namespace (apps/<id>/) — it's disposable UI/blob
    // data no other lens can read. Shared namespaces (shared/<type>/) are untouched.
    const nuked = await nukeApp(body.app_id).catch((e) => ({ ok: false, error: String(e) }));
    const removedW = removeWidgetsForApp(body.app_id); // no dangling "không thấy app" tile
    logActivity(
      "delete",
      tx("delete.done", {
        id: body.app_id,
        files: (nuked as any).deleted ? tx("delete.files", { n: (nuked as any).deleted }) : "",
        widgets: removedW ? tx("delete.widgets", { n: removedW }) : "",
      }),
    );
    broadcast({ type: "registry" });
    // Flag any of the deleted app's data types that are now orphaned (data remains, no app reads it) and
    // offer cleanup — the OS proactively keeps "own your data" from rotting into soup.
    const orphans = orphanedTypes().filter((o: any) => appTypes.includes(o.type));
    if (orphans.length) {
      const list = orphans.map((o: any) => tx("delete.orphan.item", { count: o.count, type: o.type })).join(", ");
      broadcast({ type: "reply", text: tx("delete.orphans", { id: body.app_id, list }) });
    }
    return r;
  };

  // DEV reset: wipe all apps + user data + blobs, re-seed a fresh board. Owner-only
  // (device-signed, same as delete). Keeps R2 backups/.
  const handlePurge = async (body: any) => {
    if (!isPaired()) return { ok: false, error: "no paired device" };
    if (!verifyDevice("purge:all", body.signature)) return { ok: false, error: "bad device signature" };
    const prevLang = storedLang();
    const r = await purgeAll({ db, entities });
    // A reset keeps the owner's language: the re-seed follows the OS language (entities.seedDefaultShell);
    // should it ever come back in another one, put the setting back (patchShell renames the seed workspaces too).
    if (storedLang() !== prevLang) patchShell({ lang: prevLang });
    else setOsLang(prevLang);
    logActivity("delete", tx("purge.done", { apps: r.apps }));
    broadcast({ type: "registry" });
    broadcast({ type: "shell-change" });
    broadcast({ type: "data-change" });
    return r;
  };

  return { handleDelete, handlePurge };
};
