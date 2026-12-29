// A throwaway orchestrator started by a browser script must not share state files with the owner's one.
// Before this helper the scripts set only a temp database, so the scheduler's state, the settings and the
// notification files in the real registry were shared (AUDIT.md B28): a script could mark the daily backup
// as done. Spread ISO_ENV FIRST into the orchestrator's env; a script's own PAI_* settings then override it.
//
// The folder the shell serves apps from is NOT redirected: these scripts look at the installed apps.
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export const ISO_DIR = mkdtempSync(join(tmpdir(), "pai-e2e-"));
mkdirSync(join(ISO_DIR, "data", "registry"), { recursive: true });
mkdirSync(join(ISO_DIR, "keys"), { recursive: true });

// PAI_WEB_DIR: the throwaway orchestrator's own keys must never be copied over the ones the real shell trusts
// (AUDIT.md B38). The apps folder itself stays the real one, read-only in practice for these scripts.
export const ISO_ENV = {
  PAI_DATA_DIR: join(ISO_DIR, "data"),
  PAI_KEY_DIR: join(ISO_DIR, "keys"),
  PAI_WEB_DIR: join(ISO_DIR, "web"),
  PAI_NO_SERVICES: "1",
  // A test box is always in English (the owner's rule): its screenshots and checks read English.
  PAI_FIRST_LANG: "en",
  // …and has no app nobody asked for: the apps that come with the code (apps/starter.ts) would be installed into
  // the apps folder, which these scripts share with the real shell. The script that tests them turns them on.
  PAI_STARTER_APPS: "off",
  // These scripts also call the API straight from Node, which is not a paired device. The script that tests
  // access itself (pairing.mjs) turns the check back on.
  PAI_AUTH: "off",
};

process.on("exit", () => {
  try {
    rmSync(ISO_DIR, { recursive: true, force: true });
  } catch {}
});
