// Owner-signed operations on apps: deleting an app (to the trash, with its widgets, flagging data left orphaned),
// bringing one back from the trash, deleting one in the trash for good, and the development reset that wipes apps,
// data and blobs.
// Moved out of server.mjs verbatim (AUDIT.md Phase 3).
import type { createAppData } from "../data/app-data.ts";
import type { createNotifications } from "../notify/notifications.ts";
import type { createShellLayout } from "../shell/layout.ts";
import type { CoreDeps } from "../types/os.ts";
import { isPaired, verifyDevice } from "../security/devices.ts";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { paths } from "../config/paths.ts";
import { setOsLang } from "../i18n/i18n.mjs";
import { verifyWith } from "../security/keys.mjs";
import { deleteApp, isTrashEntry, listTrash, purgeTrashed, restoreApp } from "../build/pipeline.mjs";
import { purgeAll } from "../storage/purge.mjs";

// What this module is given. The core dependencies are typed (types/os.ts); the rest are still `any`.
type Deps = Pick<CoreDeps, "db" | "entities" | "broadcast" | "logActivity" | "sayDone" | "tx"> & {
  storedLang: any;
  orphanedTypes: ReturnType<typeof createAppData>["orphanedTypes"];
  patchShell: ReturnType<typeof createShellLayout>["patchShell"];
  removeWidgetsForApp: ReturnType<typeof createShellLayout>["removeWidgetsForApp"];
  restoreWidgetsForApp: ReturnType<typeof createShellLayout>["restoreWidgetsForApp"];
  /** Told the storage name of an app deleted for good: what is kept elsewhere under it (its context pack). */
  forget: (name: string) => void;
  /** The approval cards (ctx.pending). */
  pending: any;
  /** The ledger of running builds (build/build-control.mjs). */
  builds: { cancel: (id: string, kind: string) => { ok: boolean } };
  settleNotifs: ReturnType<typeof createNotifications>["settleNotifs"];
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
  restoreWidgetsForApp,
  forget,
  pending,
  builds,
  settleNotifs,
  sayDone,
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
    // A build of it ends here: there is nothing left to change. What was deleted may also be the preview of an app that
    // is still being built: then stopping the build is the whole of it, and the build takes its preview back.
    const stopped = builds.cancel(body.app_id, "app").ok;
    if (!r.ok && stopped) return { ok: true, id: body.app_id, stopped };
    if (!r.ok) {
      logActivity("delete", tx("delete.missed", { id: body.app_id }));
      return r; // wrong/hallucinated id — fail loudly, don't fake success or nuke
    }
    // What the app kept (its private files, its storage) stays while it is in the trash, so a restore finds it;
    // it goes when the trash entry's time is up (pruneTrash, apps/lifecycle.ts).
    // A change to it that waits for approval goes too.
    for (const [requestId, p] of [...pending.entries()]) {
      if (p.spec?.id !== body.app_id) continue;
      pending.delete(requestId);
      db.setStatus(requestId, "cancelled");
    }
    settleNotifs("approval-" + body.app_id);
    const removedW = removeWidgetsForApp(body.app_id); // no dangling "không thấy app" tile
    logActivity(
      "delete",
      tx("delete.done", {
        id: body.app_id,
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
    // The approval cards of apps go too: what they would install is part of what is wiped, and a card that stays keeps
    // a new app of its name from being built.
    for (const [requestId, p] of [...pending.entries()]) {
      if (!p.spec?.id) continue;
      pending.delete(requestId);
      rmSync(paths.registry(p.spec.id), { recursive: true, force: true });
      settleNotifs("approval-" + p.spec.id);
    }
    const r = await purgeAll({ db, entities });
    // A reset keeps the owner's language: the re-seed follows the OS language (entities.seedDefaultShell);
    // should it ever come back in another one, put the setting back (patchShell renames the seed workspaces too).
    if (storedLang() !== prevLang) patchShell({ lang: prevLang });
    else setOsLang(prevLang);
    logActivity("delete", tx("purge.done", { apps: r.apps }));
    if (r.error) sayDone(tx("purge.filesLeft", { error: r.error }));
    broadcast({ type: "registry" });
    broadcast({ type: "shell-change" });
    broadcast({ type: "data-change" });
    return r;
  };

  /** POST /trash: the apps in the trash, newest first, each with its entry (`<id>@<time>`), for Settings → Trash. */
  const handleTrashList = () => ({
    ok: true,
    apps: listTrash().map(({ dir, id, name, deletedAt }) => ({ entry: dir, id, name, deletedAt })),
  });

  /**
   * POST /trash/restore: bring one deleted app back from the trash (its entry, `<id>@<time>`: of two deleted apps
   * of one id, the one the owner chose), with what it kept and its permissions. Signed by a paired device over
   * `restore:<entry>`: the assistant only proposes it (master/dispatch.ts `restore_app`), so text that steers it
   * cannot bring a deleted app back by itself.
   */
  const handleRestore = (body: any) => {
    if (!isPaired()) return { ok: false, error: "no paired device" };
    const entry = String(body?.entry || "");
    if (!isTrashEntry(entry)) return { ok: false, error: tx("trash.notFound", { id: entry }) };
    if (!verifyDevice(`restore:${entry}`, body?.signature)) return { ok: false, error: "bad device signature" };
    const id = entry.slice(0, entry.lastIndexOf("@"));
    const r = restoreApp(db, id, pending, entry);
    if (!r.ok) return r;
    const back = restoreWidgetsForApp(id);
    logActivity("restore", tx("app.restored", { name: r.name, widgets: back ? tx("app.restored.widgets", { n: back }) : "" }));
    broadcast({ type: "registry" });
    broadcast({ type: "trash" });
    return r;
  };

  /**
   * POST /trash/purge: delete one deleted app in the trash (its entry, `<id>@<time>`) for good, now: the entry, its
   * private files, its key/value storage and its context pack (apps/lifecycle.ts purgeTrashed). Signed by a paired
   * device over `delete-for-good:<entry>`, a message of its own. When the file store does not let the files go, it
   * says so and the entry stays, for another try. Records of data types are not touched: Settings shows those.
   */
  const handlePurgeApp = async (body: any) => {
    if (!isPaired()) return { ok: false, error: "no paired device" };
    const entry = String(body?.entry || "");
    if (!isTrashEntry(entry)) return { ok: false, error: tx("trash.notFound", { id: entry }) };
    if (!verifyDevice(`delete-for-good:${entry}`, body?.signature)) return { ok: false, error: "bad device signature" };
    const id = entry.slice(0, entry.lastIndexOf("@"));
    const r: Record<string, any> = await purgeTrashed(db, entry, { forget });
    if (r.missing) return { ok: false, id, error: r.error };
    if (r.ok) {
      // No storage name: what it kept is shared with another app of its id (from before install codes) and stays.
      logActivity("delete", tx(r.name ? "trash.purged" : "trash.purgedShared", { id, files: r.files }));
      // The devices' own copies of its storage (IndexedDB) go too, on those connected now (sandbox.js keeps them).
      if (r.name) broadcast({ type: "storage-gone", name: r.name });
    } else logActivity("delete", tx("trash.purgeFailed", { id, error: String(r.error).slice(0, 160) }));
    broadcast({ type: "trash" });
    return r.ok
      ? { ok: true, id, files: r.files }
      : { ok: false, id, error: tx("trash.purgeFailed", { id, error: String(r.error).slice(0, 160) }) };
  };

  return { handleDelete, handlePurge, handleTrashList, handleRestore, handlePurgeApp };
};
