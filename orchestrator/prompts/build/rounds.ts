// Short messages to a build agent that is already at work: a failed game round, a request added mid-run.
/** What to tell the agent when a game round did not pass `roundBuild` (compile, imports, transpile or fuzz). */
export const roundFixPrompt = (error: string) =>
  `The build did not pass this step:\n${error}\nFix what it names: src/lib.rs so it compiles and passes (keep the no_std scaffolding, import only canvas/storage/log), or manifest.toml when the step names the manifest.`;

/** The wording the agent sees for an amendment that arrives mid-run. */
export const amendmentPrompt = (text: string) =>
  [
    `ADDITIONAL REQUEST from the user, received while you are working on this task:`,
    `"${String(text).trim()}"`,
    `Do this TOO, as part of the same change and under the same constraints as before. It adds to the`,
    `original request; it does not replace it. Then continue and finish as instructed.`,
  ].join("\n");
