// Starts the orchestrator HTTP API. Bind to the Tailscale interface in
// production (pass HOST=<tailscale-ip>); defaults to 127.0.0.1.
import { createOrchestrator } from "./server.mjs";
import { cageProblem } from "./build/sandbox.mjs";

// A build step throwing must never take the whole OS down — log and keep serving.
process.on("unhandledRejection", (e) => console.error("unhandledRejection:", e));
process.on("uncaughtException", (e) => console.error("uncaughtException:", e));

const PORT = Number(process.env.PORT) || 8790;
const HOST = process.env.HOST || "127.0.0.1";
const useAgent = process.env.AGENT === "1";

const { server } = createOrchestrator({ useAgent });
server.listen(PORT, HOST, () => {
  console.log(`orchestrator on http://${HOST}:${PORT} (builder: ${useAgent ? "claude -p" : "mock"})`);
  // Say at once, and why, when nothing can run caged here: otherwise the first sign is a failed build.
  const problem = cageProblem();
  if (problem) console.error(`[cage] ${problem}`);
});
