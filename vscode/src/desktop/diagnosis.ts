import { randomBytes } from "node:crypto";
import http from "node:http";
import https from "node:https";

import type { ConnectionProbe } from "../connection/diagnosis.ts";
import { endpoint } from "../connection/home.ts";

// WebSocket hides DNS, TLS and HTTP upgrade failures. Repeat just the
// upgrade on explicit connect, without authenticating or following redirects.
export const probeWebSocket: ConnectionProbe = async (address, signal) => {
  const url = new URL(endpoint(address));
  url.protocol = url.protocol === "wss:" ? "https:" : "http:";
  const transport = url.protocol === "https:" ? https : http;
  // Looking up a .local name alone can take five seconds.
  const timeout = AbortSignal.timeout(10_000);
  return new Promise((resolve, reject) => {
    const request = transport.get(url, {
      agent: false,
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      headers: {
        Connection: "Upgrade",
        Upgrade: "websocket",
        "Sec-WebSocket-Version": "13",
        "Sec-WebSocket-Key": randomBytes(16).toString("base64"),
      },
    });
    request.once("error", (error) =>
      reject(timeout.aborted ? timeout.reason : error),
    );
    request.once("upgrade", (response, socket) => {
      socket.destroy();
      resolve(response.statusCode === 101 ? "upgraded" : "refused");
    });
    request.once("response", (response) => {
      response.destroy();
      resolve((response.statusCode ?? 0) >= 500 ? "unavailable" : "refused");
    });
  });
};
