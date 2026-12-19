// Persistent, Map-compatible store for the orchestrator's awaiting-approval `pending` entries. These were
// held in a plain in-RAM Map, so ANY restart lost them and an approval that followed failed with "no pending
// request" (hit repeatedly). This mirrors the Map API the server + pipeline already use (get/set/delete/
// entries/iteration) and writes to disk on every mutation, so a build the owner was about to approve
// survives a restart. Writes are SYNCHRONOUS (mutations are rare — a few per build — and durability is the
// whole point; a debounce could drop the last write on a crash). Best-effort: a write/parse failure never
// throws into the caller. Values must be JSON-serializable — they are (spec/bundleDir/bundleHash/prevCaps,
// or the service descriptor). This is the cheap "durable control state" slice; NOT park/wake or a resumable
// agent (that is the separate long-horizon milestone). See project-pai-os-durable-runs.
import { writeJsonAtomic } from "../lib/json-file.ts";
import { readFileSync, writeFileSync, existsSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";

export const createPendingStore = (file) => {
  const map = new Map();
  try {
    if (existsSync(file)) {
      for (const [k, v] of JSON.parse(readFileSync(file, "utf8"))) {
        if (v && v.bundleDir && !existsSync(v.bundleDir)) continue; // stale: the built bundle was cleaned → drop
        map.set(k, v);
      }
    }
  } catch {
    /* corrupt / absent → start empty */
  }

  const persist = () => {
    try {
      mkdirSync(dirname(file), { recursive: true });
      writeJsonAtomic(file, [...map.entries()]);
    } catch {
      /* never block the caller */
    }
  };

  return {
    get: (k) => map.get(k),
    has: (k) => map.has(k),
    set: (k, v) => {
      map.set(k, v);
      persist();
      return map;
    },
    delete: (k) => {
      const r = map.delete(k);
      persist();
      return r;
    },
    clear: () => {
      map.clear();
      persist();
    },
    entries: () => map.entries(),
    keys: () => map.keys(),
    values: () => map.values(),
    forEach: (fn, thisArg) => map.forEach(fn, thisArg),
    get size() {
      return map.size;
    },
    [Symbol.iterator]: () => map[Symbol.iterator](),
  };
};
