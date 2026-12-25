// What a chat turn answered, kept for a few minutes under the id the shell gave the turn (docs/shell.md, "The
// chat panel"). A turn is one request held open until the assistant has answered, and a phone cuts a held
// request the moment the browser leaves the screen: the turn went on here, the shell showed "could not reach
// the assistant", and the answer was lost to that screen. With the answer kept here, a shell whose request
// was cut asks for it again by id instead of sending the message a second time.
//
// In memory only, a few minutes, a bounded number: the answer is the same text the chat history holds.

/** What the shell is told about a turn: still running, answered (with the answer), or not known here. */
export type SayResult = { status: "pending" } | { status: "done"; result: unknown } | { status: "unknown" };

const ID = /^[A-Za-z0-9_-]{8,64}$/;

/**
 * @param ttlMs how long an answer is kept after the turn ended
 * @param max the most turns remembered; the oldest go first
 * @param now replaceable for a test
 */
export const createSayResults = ({ ttlMs = 10 * 60 * 1000, max = 64, now = () => Date.now() } = {}) => {
  const turns = new Map<string, { done: boolean; result?: unknown; at: number }>();
  const tidy = () => {
    const t = now();
    for (const [id, v] of turns) if (v.done && t - v.at > ttlMs) turns.delete(id);
    while (turns.size > max) turns.delete(turns.keys().next().value as string);
  };
  return {
    /** A turn starts. Returns its id, or "" when the shell gave none (or one that is not an id). */
    begin: (rid: unknown): string => {
      if (typeof rid !== "string" || !ID.test(rid)) return "";
      tidy();
      turns.set(rid, { done: false, at: now() });
      return rid;
    },
    /** The turn ended with this answer (also when it ended in an error the shell is to be shown). */
    finish: (rid: string, result: unknown): void => {
      if (!rid || !turns.has(rid)) return;
      turns.set(rid, { done: true, result, at: now() });
    },
    /** The turn threw: nothing to hand back, and the shell must not wait for it. */
    drop: (rid: string): void => {
      if (rid) turns.delete(rid);
    },
    get: (rid: unknown): SayResult => {
      tidy();
      const v = typeof rid === "string" ? turns.get(rid) : undefined;
      if (!v) return { status: "unknown" };
      return v.done ? { status: "done", result: v.result } : { status: "pending" };
    },
  };
};

/**
 * A turn whose answer is kept: runs `run` on the request's body and remembers what it answered under the
 * body's `rid`. What `run` throws is thrown on, and nothing is kept for that turn.
 * @param results the store
 * @param run the turn itself
 */
export const keepingAnswer =
  <T>(results: ReturnType<typeof createSayResults>, run: (body: any) => Promise<T>) =>
  async (body: any): Promise<T> => {
    const rid = results.begin(body?.rid);
    let answer: T;
    try {
      answer = await run(body);
    } catch (e) {
      results.drop(rid);
      throw e;
    }
    results.finish(rid, answer);
    return answer;
  };
