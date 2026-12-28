import { randomBytes } from "node:crypto";
import { once } from "node:events";
import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import { pipeline } from "node:stream/promises";

import type { Address } from "../connection/home.ts";
import { mcpAddress } from "../connection/mcp/endpoint.ts";
import type { Remote } from "../connection/session.ts";
import { homeFetch } from "./pass.ts";
import { desktopMcpGrant, mcpReady, onMcpReady } from "./session-watch.ts";

type Grant = {
  accessToken: string;
  address: Address;
  invalidate(): void;
  avoid(): void;
};

// How Spook itself gets to the MCP server of a home, and as who.
export type McpWay = {
  // Whether it is for this connection at all.
  takes(remote: Remote): boolean;
  ready(remote: Remote): boolean;
  onReady: typeof onMcpReady;
  // Where it goes, unless the grant knows a better address.
  first(remote: Remote): Address;
  grant(remote: Remote, signal: AbortSignal): Promise<Grant | undefined>;
};

// One private, stateless HTTP endpoint per connection. VS Code gets only a
// random local capability. The upstream URL is never selected by an incoming
// request, only by which address the grant is for.
async function startProxy(
  way: McpWay,
  remote: Remote,
  signal: AbortSignal,
  active: () => boolean,
) {
  const endpoint = (address: Address) =>
    mcpAddress(address, remote.client.homeassistant, true);
  if ("skipped" in endpoint(way.first(remote)) || signal.aborted || !active())
    return;
  const authorization = "Bearer " + randomBytes(32).toString("hex");
  let host: string;
  async function forward(req: IncomingMessage, res: ServerResponse) {
    if (
      req.headers.host !== host ||
      req.headers.origin !== undefined ||
      req.headers.authorization !== authorization ||
      req.url !== "/api/mcp" ||
      !active()
    ) {
      res.writeHead(403).end();
      return;
    }
    if (req.method !== "POST") {
      res.writeHead(405, { Allow: "POST" }).end();
      return;
    }
    if (
      req.headers["content-type"]?.split(";")[0].trim().toLowerCase() !==
      "application/json"
    ) {
      res.writeHead(415).end();
      return;
    }
    const chunks: Buffer[] = [];
    let size = 0;
    // Without an encoding, Node gives the body in buffers.
    const body: AsyncIterable<Buffer> = req;
    for await (const chunk of body) {
      size += chunk.length;
      if (size > 4 * 1024 * 1024) {
        res.writeHead(413).end();
        return;
      }
      chunks.push(chunk);
    }
    const cancelled = new AbortController();
    res.once("close", () => cancelled.abort());
    const requestSignal = AbortSignal.any([
      signal,
      cancelled.signal,
      AbortSignal.timeout(90000),
    ]);
    const grant = await way.grant(remote, signal);
    if (!grant || !active() || requestSignal.aborted || res.destroyed) {
      res.writeHead(503).end();
      return;
    }
    const upstream = endpoint(grant.address);
    if ("skipped" in upstream) {
      res.writeHead(503).end();
      return;
    }
    const headers: Record<string, string> = {
      Authorization: "Bearer " + grant.accessToken,
      Accept: "application/json, text/event-stream",
      "Content-Type": "application/json",
    };
    const version = req.headers["mcp-protocol-version"];
    if (typeof version === "string") headers["MCP-Protocol-Version"] = version;
    // Never replay a tool call, even on an ambiguous upstream failure.
    const response = await homeFetch(upstream.url, {
      method: "POST",
      headers,
      body: Buffer.concat(chunks),
      signal: requestSignal,
      redirect: "error",
    }).catch((error: unknown) => {
      if (!requestSignal.aborted) grant.avoid();
      throw error;
    });
    if (!response.ok) {
      if (response.status === 401) grant.invalidate();
      // Something on the way answered, and could not reach Home Assistant.
      if (response.status > 500) grant.avoid();
      await response.body?.cancel();
      res.writeHead(502).end();
      return;
    }
    // Home Assistant returns one JSON-RPC response or a 202 notification.
    if (!active() || requestSignal.aborted) {
      res.destroy();
      return;
    }
    res.writeHead(response.status, {
      "Content-Type": "application/json",
      "Cache-Control": "no-store",
    });
    if (!response.body) {
      res.end();
      return;
    }
    await pipeline(response.body, res, { signal: requestSignal });
  }
  const server = createServer(
    { requestTimeout: 30000, headersTimeout: 10000 },
    (req, res) => {
      void forward(req, res).catch(() => {
        if (res.headersSent) res.destroy();
        else res.writeHead(502).end();
      });
    },
  );
  const close = () => {
    server.close();
    server.closeAllConnections();
  };
  signal.throwIfAborted();
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string" || signal.aborted || !active()) {
    close();
    return;
  }
  host = "127.0.0.1:" + address.port;
  signal.addEventListener("abort", close, { once: true });
  return { url: "http://" + host + "/api/mcp", authorization };
}

export const mcpProxy = (way: McpWay) => ({
  start: (remote: Remote, signal: AbortSignal, active: () => boolean) =>
    startProxy(way, remote, signal, active),
  takes: way.takes,
  ready: way.ready,
  onReady: way.onReady,
  first: way.first,
});

// On a computer, with the sign-in that is saved for the home.
export const desktopMcp = mcpProxy({
  takes: () => true,
  ready: mcpReady,
  onReady: onMcpReady,
  first: (remote) => remote.address,
  grant: desktopMcpGrant,
});
