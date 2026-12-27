// What the assistant's browser may reach (docs/browser.md): the public web, not this machine or the networks it
// sits on. The browser agent drives it, and a script of the agent's drives it through a socket, so a page on
// 127.0.0.1 (the orchestrator, a service container, a printer, a router's admin page) would otherwise be one
// click away, and so would sending what it shows to any site.
//
// The assistant's browser is started with this proxy for every request (--proxy-server, and <-loopback> so that
// localhost goes through it too). The proxy resolves each host itself and connects only to a public address
// (integrations/net.mjs safeLookup: a name whose addresses are not all public is refused), to the address it
// checked: a name that answers "public" once and "private" the next (DNS rebinding) gains nothing. QUIC and
// WebRTC's own UDP, which would go around a proxy, are turned off in the browser (browser.ts).
//
// It listens on 127.0.0.1 at a port the system picks, only while the browser runs. Another program on this
// machine could use it too; it reaches nothing that program could not reach itself.
import { createServer, request as httpRequest, type IncomingMessage, type ServerResponse } from "node:http";
import { BlockList, connect, isIP, type Socket } from "node:net";
import { networkInterfaces } from "node:os";
import { isPublicAddress, isPublicHost, safeLookup } from "../integrations/net.mjs";

const REFUSED = "This address is on this machine or a private network: the assistant's browser does not open it.";

/**
 * This machine's own addresses and the IPv6 networks it is on, read for each connection (they change). A home
 * connection gives every device a global IPv6 address, and a server has a public IPv4: public by their range, yet
 * this machine and its neighbours.
 */
export const isOwnAddress = (ip: string, interfaces = networkInterfaces()): boolean => {
  const own = new BlockList();
  for (const a of Object.values(interfaces).flat()) {
    if (!a) continue;
    const v6 = isIP(a.address) === 6;
    own.addAddress(a.address, v6 ? "ipv6" : "ipv4");
    const prefix = Number(a.cidr?.split("/")[1]);
    if (v6 && prefix >= 32 && prefix < 128) own.addSubnet(a.address, prefix, "ipv6");
  }
  const kind = isIP(ip);
  return !!kind && own.check(ip, kind === 6 ? "ipv6" : "ipv4");
};
/** May the proxy go to this host at all, before it is resolved? A literal address must be public and not our own, a name not local. */
const hostAllowed = (host: string) => isPublicHost(host) && !isOwnAddress(host.replace(/^\[|\]$/g, ""));
/** safeLookup, which also refuses a name that leads to this machine or its networks. */
const publicLookup = (hostname: string, options: any, cb: any) => {
  const done = typeof options === "function" ? options : cb;
  safeLookup()(hostname, options, (err: any, addrs: any, family: any) => {
    const list = Array.isArray(addrs) ? addrs.map((a) => a.address) : [addrs];
    if (!err && list.some((a) => isOwnAddress(String(a))))
      return done(Object.assign(new Error(`host not allowed: ${hostname} is this machine or its network`), { code: "EPRIVATE" }));
    done(err, addrs, family);
  });
};
/** Headers about one connection only, never passed on. */
const HOP = [
  "connection",
  "keep-alive",
  "proxy-connection",
  "proxy-authenticate",
  "proxy-authorization",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
];
const passedOn = (headers: Record<string, any>) => Object.fromEntries(Object.entries(headers).filter(([k]) => !HOP.includes(k)));

/** Start the proxy. `allowPrivate` is for tests that serve their pages on 127.0.0.1. */
export const startEgressProxy = async ({ allowPrivate = false }: { allowPrivate?: boolean } = {}) => {
  const lookup = allowPrivate ? undefined : (publicLookup as any);
  const sockets = new Set<Socket>();
  const track = (s: Socket) => {
    sockets.add(s);
    s.on("close", () => sockets.delete(s));
  };
  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    // A plain http:// request, sent to the proxy with the whole address.
    let url: URL;
    try {
      url = new URL(String(req.url || ""));
    } catch {
      res.writeHead(400, { "content-type": "text/plain" });
      return res.end("bad request");
    }
    if (url.protocol !== "http:" || (!allowPrivate && !hostAllowed(url.hostname))) {
      res.writeHead(403, { "content-type": "text/plain; charset=utf-8" });
      return res.end(REFUSED);
    }
    const headers = passedOn(req.headers);
    const up = httpRequest(
      { host: url.hostname, port: url.port || 80, path: url.pathname + url.search, method: req.method, headers, lookup },
      (r) => {
        // A site may answer what Node will not write (status 099): said as a bad answer, not thrown.
        try {
          res.writeHead(r.statusCode || 502, passedOn(r.headers));
          r.pipe(res);
          r.on("error", () => res.destroy());
        } catch {
          r.destroy();
          if (!res.headersSent) res.writeHead(502, { "content-type": "text/plain; charset=utf-8" });
          res.end("the site's answer is not valid");
        }
      },
    );
    up.on("error", (e: any) => {
      if (res.headersSent) return res.destroy();
      res.writeHead(e?.code === "EPRIVATE" ? 403 : 502, { "content-type": "text/plain; charset=utf-8" });
      res.end(e?.code === "EPRIVATE" ? REFUSED : "the site could not be reached");
    });
    res.on("close", () => up.destroy());
    req.pipe(up);
  });
  // https:// (and WebSockets): a tunnel to host:port, to a checked public address only.
  server.on("connect", (req: IncomingMessage, client: Socket, head: Buffer) => {
    track(client);
    const m = /^\[?([^\]]+?)\]?:(\d{1,5})$/.exec(String(req.url || ""));
    const host = m?.[1] || "";
    const port = Number(m?.[2] || 0);
    const refuse = (code: number) => {
      client.end(`HTTP/1.1 ${code} ${code === 403 ? "Forbidden" : "Bad Gateway"}\r\ncontent-length: 0\r\n\r\n`);
    };
    if (!host || !port || port > 65535) return refuse(400);
    if (!allowPrivate && !hostAllowed(host)) return refuse(403);
    if (!allowPrivate && /^[\d.]+$|:/.test(host) && !isPublicAddress(host)) return refuse(403);
    const up = connect({ host, port, lookup });
    track(up);
    up.once("connect", () => {
      client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      if (head?.length) up.write(head);
      up.pipe(client);
      client.pipe(up);
    });
    up.on("error", (e: any) => {
      if (!client.writableEnded) refuse(e?.code === "EPRIVATE" ? 403 : 502);
    });
    client.on("error", () => up.destroy());
  });
  server.on("connection", track);
  await new Promise<void>((ok, fail) => {
    server.once("error", fail);
    server.listen(0, "127.0.0.1", () => ok());
  });
  return {
    port: (server.address() as any).port as number,
    close: () => {
      for (const s of sockets) s.destroy();
      server.close();
    },
  };
};
