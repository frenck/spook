import { randomBytes } from "node:crypto";
import http, { type IncomingMessage } from "node:http";
import https from "node:https";

import type { ConnectionProbe } from "../connection/diagnosis.ts";
import { endpoint } from "../connection/home.ts";
import { passOptions } from "./pass.ts";

// The same path on another host is where the home went to, and not a sign-in.
function toOtherPage(location: string, { href, hostname, pathname }: URL) {
  try {
    const next = new URL(location, href);
    return next.hostname !== hostname && next.pathname !== pathname;
  } catch {
    return false;
  }
}

// Home Assistant asks for no sign-in before the WebSocket is there. It does turn
// away an address that it banned, with a line of plain text.
function guarded(
  {
    statusCode = 0,
    headers: { location, "content-type": type },
  }: IncomingMessage,
  url: URL,
) {
  if (statusCode === 401) return true;
  if (statusCode === 403) return !type?.startsWith("text/plain");
  const moved = statusCode >= 300 && statusCode < 400;
  return moved && !!location && toOtherPage(location, url);
}

// nginx makes the connection first, and then says it on a page of its own.
async function certificatePage(response: IncomingMessage) {
  let page = "";
  for await (const part of response) {
    page += String(part);
    if (page.length > 1024) break;
  }
  if (page.includes("No required SSL certificate was sent"))
    return "certificate";
  return page.includes("The SSL certificate error")
    ? "other_certificate"
    : "refused";
}

// WebSocket hides DNS, TLS and HTTP upgrade failures. Repeat just the
// upgrade on explicit connect, without authenticating or following redirects.
export const probeWebSocket: ConnectionProbe = async (address, signal) => {
  const url = new URL(endpoint(address));
  url.protocol = url.protocol === "wss:" ? "https:" : "http:";
  const transport = url.protocol === "https:" ? https : http;
  // Looking up a .local name alone can take five seconds.
  const timeout = AbortSignal.timeout(10_000);
  const pass = passOptions(url);
  return new Promise((resolve, reject) => {
    const request = transport.get(url, {
      ...pass,
      agent: false,
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      headers: {
        ...pass?.headers,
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
      const { statusCode = 0 } = response;
      if (statusCode === 400 && transport === https) {
        certificatePage(response).then(resolve, () => resolve("refused"));
        return;
      }
      response.destroy();
      if (guarded(response, url)) resolve("guarded");
      else resolve(statusCode >= 500 ? "unavailable" : "refused");
    });
  });
};
