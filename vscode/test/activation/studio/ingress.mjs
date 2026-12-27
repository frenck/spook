import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { createServer, request } from "node:http";

// Reproduce the ingress path boundary on loopback. Keep the browser's Host
// and Origin paired so code-server can perform its normal origin check.
export function ingressAddress(port) {
  return {
    port,
    prefix: "/api/hassio_ingress/" + randomBytes(24).toString("base64url"),
  };
}

export async function ingress(socketPath, { port: listenPort, prefix }) {
  const host = "127.0.0.1";
  const sockets = new Set();
  const origin = "http://" + host + ":" + listenPort;
  const session = randomBytes(32).toString("hex");
  function authorized(req) {
    return (
      req.headers.host === new URL(origin).host &&
      (!req.headers.origin || req.headers.origin === origin) &&
      req.headers.cookie === "studio_fixture=" + session
    );
  }
  let requests = 0;
  let upgrades = 0;

  function track(socket) {
    sockets.add(socket);
    socket.once("close", () => sockets.delete(socket));
    socket.on("error", () => socket.destroy());
  }

  function forward(req) {
    const headers = { ...req.headers };
    delete headers.cookie;
    const upstream = request({
      socketPath,
      method: req.method,
      path: req.url.slice(prefix.length),
      headers: {
        ...headers,
        "x-ingress-path": prefix,
        "x-forwarded-prefix": prefix,
        "x-forwarded-host": req.headers.host,
        "x-forwarded-proto": "http",
        "x-forwarded-for": req.socket.remoteAddress,
      },
      agent: false,
    });
    upstream.on("socket", track);
    return upstream;
  }

  const server = createServer((req, res) => {
    if (!req.url.startsWith(prefix + "/")) {
      res.writeHead(404).end();
      return;
    }
    if (!authorized(req)) {
      res.writeHead(401).end();
      return;
    }
    requests++;
    const upstream = forward(req);
    upstream.on("response", (response) => {
      res.writeHead(response.statusCode, response.headers);
      response.on("error", () => res.destroy());
      response.pipe(res);
    });
    upstream.on("error", () => {
      if (res.headersSent) res.destroy();
      else res.writeHead(502).end();
    });
    res.on("close", () => upstream.destroy());
    req.pipe(upstream);
  });
  server.on("connection", track);
  server.on("upgrade", (req, client, head) => {
    if (
      !authorized(req) ||
      !req.url.startsWith(prefix + "/") ||
      req.headers.upgrade?.toLowerCase() !== "websocket"
    ) {
      client.destroy();
      return;
    }
    const upstream = forward(req);
    client.once("close", () => upstream.destroy());
    upstream.on("error", () => client.destroy());
    upstream.on("response", (response) => {
      response.destroy();
      client.destroy();
    });
    upstream.on("upgrade", (response, socket, extra) => {
      if (client.destroyed) return socket.destroy();
      upgrades++;
      client.write("HTTP/1.1 101 Switching Protocols\r\n");
      const headers = response.rawHeaders;
      for (let i = 0; i < headers.length; i += 2)
        client.write(headers[i] + ": " + headers[i + 1] + "\r\n");
      client.write("\r\n");
      // Both parsers may have read the first frame along with the headers.
      if (head.length) socket.write(head);
      if (extra.length) client.write(extra);
      client.once("close", () => socket.destroy());
      socket.once("close", () => client.destroy());
      client.pipe(socket).pipe(client);
    });
    upstream.end();
  });
  server.listen(listenPort, host);
  await once(server, "listening");
  return {
    url: origin + prefix + "/",
    async signIn(context) {
      await context.addCookies([
        {
          name: "studio_fixture",
          value: session,
          domain: host,
          path: prefix + "/",
          httpOnly: true,
          sameSite: "Strict",
        },
      ]);
    },
    get requests() {
      return requests;
    },
    get upgrades() {
      return upgrades;
    },
    async close() {
      const closed = once(server, "close");
      server.close();
      for (const socket of sockets) socket.destroy();
      await closed;
    },
  };
}
