// Builds that were running when the last process ended. Nothing in this process is building them: each one is
// closed in the queue and the owner is told — it used to stay "building" for ever, and the chat never said
// what became of it (seen in the regression playthrough: a restart in the middle of a build).
// Nothing was installed: an app is only installed at its commit point, and a preview that was on the shell is
// taken back at start-up (build/publish.ts rollbackOrphanPreviews).
import type { CoreDeps } from "../types/os.ts";
import { shortTitle } from "./builder.mjs";

type Deps = Pick<CoreDeps, "logActivity" | "sayDone" | "tx"> & {
  db: {
    buildingRequests: () => any[];
    setStatus: (id: number, status: string, result?: unknown) => void;
    appName: (id: string) => string | null;
  };
};

/** @returns the names of the builds that were closed */
export const closeInterruptedBuilds = ({ db, logActivity, sayDone, tx }: Deps): string[] => {
  const names: string[] = [];
  for (const r of db.buildingRequests()) {
    const name = (r.app_id && db.appName(r.app_id)) || r.app_id || shortTitle(String(r.text || "")) || `#${r.id}`;
    db.setStatus(r.id, "failed", { status: "failed", error: tx("build.interrupted.error") });
    logActivity("build", tx("build.interrupted", { name }));
    sayDone(tx("build.interrupted", { name }));
    names.push(name);
  }
  return names;
};
