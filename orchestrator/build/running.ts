// The apps being built right now, whoever started the build: the owner, a repair after a check or an error report,
// the nightly pass. All of them go through process_ or heal (build/pipeline.mjs), which are on the list from their
// first line, before anything is read or waited for; the build ledger and the flow's `inflight` each miss some. A build writes in the app's folders (registry/<id>, and its preview where the shell serves apps
// from), so the trash gives nothing back under that id meanwhile (apps/lifecycle.ts restoreApp).
const running = new Map<string, number>();

export const isBuilding = (id: string): boolean => running.has(id);

export const whileBuilding = async <T>(id: string, build: () => Promise<T>): Promise<T> => {
  running.set(id, (running.get(id) || 0) + 1);
  try {
    return await build();
  } finally {
    const left = (running.get(id) || 1) - 1;
    if (left) running.set(id, left);
    else running.delete(id);
  }
};
