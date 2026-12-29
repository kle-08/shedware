// The words for a request that failed, for whoever is shown them.

/** What went wrong with a request, in words that may be shown. `fetch` quotes a header it refuses, key and all: a key
 *  pasted with a line break in it was printed whole. */
export const failureOf = (e: any): string =>
  // error-text-ok: fetch's own words for a header it refuses
  /header/i.test(String(e?.message))
    ? "a key in the vault holds characters that no key has (a line break, perhaps): enter it again"
    : String(e);

/** The same for a place that showed the error's own message: that message, but for a refused header. */
export const messageOf = (e: any): string =>
  // error-text-ok: fetch's own words for a header it refuses
  /is an invalid header value/i.test(String(e?.message)) ? failureOf(e) : String(e?.message || e);
