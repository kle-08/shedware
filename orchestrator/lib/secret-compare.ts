// Comparing a secret token with a caller's guess, and keeping a private folder private.
import { timingSafeEqual } from "node:crypto";
import { chmodSync, lstatSync, mkdirSync } from "node:fs";

/** True when the two strings are equal. Takes the same time wherever they differ (`===` stops at the first difference). */
export const sameToken = (given: unknown, expected: string): boolean => {
  if (typeof given !== "string" || given.length !== expected.length) return false;
  return timingSafeEqual(Buffer.from(given), Buffer.from(expected));
};

/**
 * A folder only this user can enter, at a path others could have created first (under /tmp). Creates it with
 * mode 0700; if something is already there it must be a real folder (not a link) owned by this user, and its
 * mode is tightened. Throws otherwise: using a folder someone else controls is worse than not starting.
 */
export const privateDir = (path: string): string => {
  mkdirSync(path, { recursive: true, mode: 0o700 });
  const st = lstatSync(path);
  if (!st.isDirectory()) throw new Error(`${path} is not a folder`);
  if (typeof process.getuid === "function" && st.uid !== process.getuid()) throw new Error(`${path} belongs to another user`);
  if (st.mode & 0o077) chmodSync(path, 0o700);
  return path;
};
