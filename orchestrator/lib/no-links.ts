// Reading what an agent wrote. The agent works in a cage, but the orchestrator reads its output from outside
// the cage: a link the agent left there ("out/report.txt" -> the vault) would be followed with the
// orchestrator's own access (AUDIT.md S14). So agent output is read only as plain files, never through a link.
import { lstatSync, readFileSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";

/** Thrown when agent output is a link or a special file where a plain file or folder was expected. */
export class NotPlain extends Error {
  constructor(path: string, what: string) {
    super(`refused to read ${path}: it is ${what}, not a plain file`);
    this.name = "NotPlain";
  }
}

const kind = (st: { isSymbolicLink(): boolean; isFile(): boolean; isDirectory(): boolean }) =>
  st.isSymbolicLink() ? "a link" : st.isFile() ? "a file" : st.isDirectory() ? "a folder" : "a special file";

/** True when `path` exists and is a regular file itself (not a link to one). */
export const isPlainFile = (path: string): boolean => {
  try {
    return lstatSync(path).isFile();
  } catch {
    return false;
  }
};

/** True when `path` exists and is a real folder (not a link to one). */
export const isPlainDir = (path: string): boolean => {
  try {
    return lstatSync(path).isDirectory();
  } catch {
    return false;
  }
};

/**
 * Read a file an agent wrote. Throws NotPlain when it is a link or anything but a regular file.
 * (The check and the read are two steps; the agent's process has ended by the time its output is read.)
 */
export function readPlainFile(path: string): Buffer;
export function readPlainFile(path: string, encoding: BufferEncoding): string;
export function readPlainFile(path: string, encoding?: BufferEncoding): Buffer | string {
  const st = lstatSync(path);
  if (!st.isFile()) throw new NotPlain(path, kind(st));
  return encoding ? readFileSync(path, encoding) : readFileSync(path);
}

/** The first entry under `dir` that is neither a regular file nor a real folder (relative path), or null. */
export const findNotPlain = (dir: string): string | null => {
  const walk = (d: string): string | null => {
    for (const name of readdirSync(d)) {
      const p = join(d, name);
      const st = lstatSync(p);
      if (st.isDirectory()) {
        const inner = walk(p);
        if (inner) return inner;
      } else if (!st.isFile()) return relative(dir, p);
    }
    return null;
  };
  return walk(dir);
};
