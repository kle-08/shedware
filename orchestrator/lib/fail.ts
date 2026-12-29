// Errors a caller must tell apart carry a stable machine `code` beside their message (issue #140). The message is for
// people: it may be reworded and is translated. Code decides on `code` only, never by matching the message, which
// broke whenever a message was reworded or translated. The codes are listed here and in docs/error-codes.md.

/** Every code, with what it means. */
export const ERROR_CODES = {
  /** A request that needs a paired device's signature did not carry a valid one: the shell pairs again and retries. */
  bad_signature: "the device signature is missing, wrong or already used",
  /** A capability's daily limit for the app was reached: the call is refused until it resets (not a bug to repair). */
  over_quota: "the app's daily limit for this capability is reached",
  /** A model call ran past its time limit. */
  timed_out: "the model call ran past its time limit",
  /** A model's answer reached the longest it may write, or its provider stopped it (llm/llm.mjs). */
  cut_off: "the model's answer was cut off before its end",
  /** A model call was stopped because it printed nothing for too long (llm/claude-once.ts). */
  went_silent: "the model call printed nothing for too long and was stopped",
  /** A graphics app's worker answered nothing and was ended. */
  app_hung: "the app answered nothing and was stopped",
  /** A skin's page has no widget board the OS can find. */
  no_board: "the page has no widget board",
} as const;

export type ErrorCode = keyof typeof ERROR_CODES;

/** A refusal with its code and the message people read. */
export const fail = <T extends Record<string, unknown>>(code: ErrorCode, error: string, extra?: T) => ({
  ok: false as const,
  code,
  error,
  ...(extra || ({} as T)),
});

/**
 * The words a refused signature has always been answered with. A shell from before codes re-pairs on them (it
 * matched /device signature/), so they stay beside the code until no such shell is left; then they can be
 * translated like any other message.
 */
export const BAD_SIGNATURE_TEXT = "bad device signature";

/** The answer to a request whose device signature is not valid. */
export const badSignature = () => fail("bad_signature", BAD_SIGNATURE_TEXT);
