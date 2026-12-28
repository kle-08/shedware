// PAI service starter (Node, no deps). The builder agent replaces the request handling with the
// app's real server logic. Keep: listen on process.env.PORT, and a GET /healthz -> 200 so the
// orchestrator can tell the container is up. npm packages go in package.json; the host installs them.
const http = require("http");
const PORT = process.env.PORT || 8080;

http
  .createServer((req, res) => {
    if (req.url === "/healthz") { res.writeHead(200); res.end("ok"); return; }
    res.writeHead(200, { "content-type": "text/plain; charset=utf-8" });
    res.end("PAI service starter: put your server logic here.");
  })
  .listen(PORT, () => console.log("service listening on :" + PORT));
