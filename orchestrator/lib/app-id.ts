/** An app id as the pipeline makes them: lowercase letters, digits and dashes, at most 64. */
export const okAppId = (id: unknown): id is string => typeof id === "string" && /^[a-z0-9-]{1,64}$/.test(id);
