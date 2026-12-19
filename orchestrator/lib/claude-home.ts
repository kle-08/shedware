// A private, writable copy of the model CLI's sign-in for one caged run.
//
// In the cage the real file system is read-only and the CLI cannot write its own folder; and where the sign-in
// belongs to another user id (the Docker path: a login copied or mounted in), root inside the cage cannot even
// READ it — bwrap drops the capability that lets root read another user's 0600 file — so the CLI answers
// "Not logged in". So a caged CLI gets a temp folder holding only its sign-in and settings, bound over
// ~/.claude. The real home is never exposed.
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";

const FILES = [".credentials.json", "settings.json", "settings.local.json"];

/** @returns the temp folder to bind over ~/.claude, or null when it could not be made */
export const seedClaudeHome = (): string | null => {
  try {
    const dir = mkdtempSync(join(tmpdir(), "pai-claude-"));
    const src = join(homedir(), ".claude");
    for (const f of FILES) {
      const sp = join(src, f);
      // Read + write, never copyFile: copyFile keeps the SOURCE's owner (see above).
      if (existsSync(sp)) writeFileSync(join(dir, f), readFileSync(sp), { mode: 0o600 });
    }
    return dir;
  } catch {
    return null;
  }
};

export const dropClaudeHome = (dir: string | null): void => {
  if (!dir) return;
  try {
    rmSync(dir, { recursive: true, force: true });
  } catch {
    /* a leftover temp folder is harmless */
  }
};
