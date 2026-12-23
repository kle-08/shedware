// A build's manifest may hold a connector the agent was never shown. The agent is shown a connector's tools
// only when the request spells the connector's id (or the app already held it) and the OS has a list of its
// tools. An app made from a design that said "GitHub issues" for a connector whose list the OS did not have
// was written with HTTP requests to an MCP server, passed every check, and failed at its first call.
import { connectorGrants } from "../runtime/capabilities.mjs";

/**
 * The connectors the manifest holds that the agent has not been shown, and that have not been looked up yet.
 * @param caps the capabilities read from manifest.toml
 * @param shown spec.connectorTools: the connectors whose tools were in the agent's prompt
 * @param asked ids already looked up in this build (each is corrected at most once)
 */
export const connectorsNotShown = (caps: any, shown: any, asked: Set<string> = new Set()): string[] => {
  const seen = new Set((Array.isArray(shown) ? shown : []).map((c: any) => c && c.id));
  return connectorGrants(caps)
    .map((g: any) => g.name)
    .filter((name: string) => !seen.has(name) && !asked.has(name));
};
