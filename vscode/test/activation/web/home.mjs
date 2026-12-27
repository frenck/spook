import { createHash, randomBytes } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";

import { WebSocketServer } from "ws";

const editor = "http://localhost:19397";
const client = editor + "/";
// The worker may run on its own localhost subdomain. Redirects always
// return to the editor itself.
const allowed = (origin) =>
  !origin ||
  origin === editor ||
  /^http:\/\/[a-z0-9-]+\.localhost:19397$/.test(origin);
const version = "2026.12.1";
const olderVersion = "2025.1.1";
const token = () => randomBytes(32).toString("base64url");

// Replies that deny an interactive connection. The client must refuse each one
// without accepting any operation on that socket.
function refusal(scenario, id, result) {
  if (scenario === "unauthorized")
    return {
      type: "result",
      id,
      success: false,
      error: { code: "unauthorized", message: "Administrator required" },
    };
  if (scenario === "malformed_protocol")
    return {
      type: "result",
      id,
      success: true,
      result: { ...result, protocol: "1" },
    };
  // The chosen protocol looks familiar, but the server's advertised range
  // excludes it. A success flag alone must not enable editor operations.
  if (scenario === "no_overlap")
    return {
      type: "result",
      id,
      success: true,
      result: { ...result, protocol_min: 2, protocol_max: 2 },
    };
  // home_assistant_too_old is denied by the auth_ok version, not by the reply.
  if (scenario === "home_assistant_too_old")
    return { type: "result", id, success: true, result };
  return {
    type: "result",
    id,
    success: true,
    result: { ...result, protocol: null, reason: scenario },
  };
}

// This fixture only handles one sign-in at a time. Nothing survives the test.
export async function testHome() {
  const counts = {
    authorize: 0,
    exchange: 0,
    handshake: 0,
    refresh: 0,
    revoke: 0,
  };
  let grant;
  let access;
  let refresh;
  // A denial applies to the next connection only, so later ones are normal.
  let plan;
  const refused = { handshakes: [], requests: 0 };
  const changedAccount = { closed: false, requests: [] };

  async function handle(request, response) {
    response.setHeader("Cache-Control", "no-store");

    response.setHeader("Access-Control-Allow-Methods", "POST, OPTIONS");
    response.setHeader(
      "Access-Control-Allow-Headers",
      "Content-Type, Cache-Control, Pragma",
    );
    const reject = () =>
      response
        .writeHead(400, { "Content-Type": "application/json" })
        .end('{"error":"invalid_grant"}');
    const { origin } = request.headers;
    if (!allowed(origin)) return reject();
    response.setHeader("Access-Control-Allow-Origin", origin || editor);
    const url = new URL(request.url, "http://127.0.0.1");
    if (request.method === "GET" && url.pathname === "/auth/authorize") {
      const params = url.searchParams;
      const redirect = params.get("redirect_uri");
      const callback = new URL(redirect);
      const state = params.get("state");
      const challenge = params.get("code_challenge");
      if (
        callback.origin !== editor ||
        callback.username ||
        callback.password ||
        callback.hash ||
        params.get("client_id") !== client ||
        params.get("response_type") !== "code" ||
        params.get("code_challenge_method") !== "S256" ||
        !state ||
        !/^[\w-]{43}$/.test(challenge ?? "")
      )
        return reject();
      grant = { code: token(), redirect, challenge };
      callback.searchParams.set("code", grant.code);
      callback.searchParams.set("state", state);
      counts.authorize++;
      return response.writeHead(302, { Location: callback.href }).end();
    }

    if (!["/auth/token", "/auth/revoke"].includes(url.pathname))
      return response.writeHead(404).end();
    if (request.method === "OPTIONS") return response.writeHead(204).end();
    if (request.method !== "POST") return reject();
    let body = "";
    for await (const chunk of request) {
      body += chunk;
      if (body.length > 8192) return reject();
    }
    const form = new URLSearchParams(body);
    if (url.pathname === "/auth/revoke") {
      if (!refresh || form.get("token") !== refresh) return reject();
      access = refresh = undefined;
      counts.revoke++;
      return response.writeHead(200).end();
    }
    if (form.get("client_id") !== client) return reject();
    const exchange = form.get("grant_type") === "authorization_code";
    if (exchange) {
      const verifier = form.get("code_verifier") ?? "";
      if (
        !grant ||
        form.get("code") !== grant.code ||
        form.get("redirect_uri") !== grant.redirect ||
        !/^[\w.~-]{43,128}$/.test(verifier) ||
        createHash("sha256").update(verifier).digest("base64url") !==
          grant.challenge
      )
        return reject();
      grant = undefined;
      refresh = token();
      counts.exchange++;
    } else {
      if (
        !refresh ||
        form.get("grant_type") !== "refresh_token" ||
        form.get("refresh_token") !== refresh
      )
        return reject();
      counts.refresh++;
    }
    access = token();
    response.writeHead(200, { "Content-Type": "application/json" }).end(
      JSON.stringify({
        access_token: access,
        refresh_token: exchange ? refresh : undefined,
        expires_in: 1800,
        token_type: "Bearer",
      }),
    );
  }

  const server = createServer((request, response) => {
    handle(request, response).catch(() => response.writeHead(400).end());
  });
  const sockets = new WebSocketServer({
    server,
    path: "/api/websocket",
    maxPayload: 65536,
    verifyClient: ({ origin }) => allowed(origin),
  });
  sockets.on("connection", (socket) => {
    const denial = plan;
    plan = undefined;
    if (denial === "different_account")
      socket.once("close", () => {
        changedAccount.closed = true;
      });
    let authenticated;
    let ready = false;
    let refusing = false;
    const send = (frame) => socket.send(JSON.stringify(frame));
    socket.on("error", () => socket.terminate());
    socket.on("message", (data) => {
      let message;
      try {
        message = JSON.parse(data.toString());
      } catch {
        return socket.close(1007);
      }
      const { id, type } = message ?? {};
      if (!authenticated) {
        if (!access || type !== "auth" || message.access_token !== access) {
          send({ type: "auth_invalid", message: "Invalid session" });
          return socket.close();
        }
        authenticated = refresh;
        const haVersion =
          denial === "home_assistant_too_old" ? olderVersion : version;
        return send({ type: "auth_ok", ha_version: haVersion });
      }
      if (refusing) {
        refused.requests++;
        return socket.close();
      }
      if (authenticated !== refresh || !Number.isSafeInteger(id))
        return socket.close();
      const success = (result) =>
        send({ type: "result", id, success: true, result });
      if (
        !ready &&
        type === "spook/editor/compatibility" &&
        id === 1 &&
        message.protocol_min === 1 &&
        message.protocol_max === 1 &&
        typeof message.version === "string" &&
        message.version
      ) {
        const result = {
          version: "4.0.0",
          homeassistant_min: version,
          protocol_min: 1,
          protocol_max: 1,
          protocol: 1,
          reason: null,
          capabilities: [
            "automation.open",
            "script.open",
            "dashboard.open",
            "editor.find",
          ],
        };
        // A changed account passes negotiation. Only the identity check can
        // distinguish it from the original administrator on the same home.
        if (denial && denial !== "different_account") {
          refusing = true;
          refused.handshakes.push(denial);
          return send(refusal(denial, id, result));
        }
        ready = true;
        counts.handshake++;
        return success(result);
      }
      if (ready && denial === "different_account")
        changedAccount.requests.push(type);
      if (ready && type === "get_states") return success([]);
      if (
        ready &&
        type === "spook/editor/find" &&
        message.query === "Empty hub"
      )
        return success({
          matches: [
            {
              kind: "device",
              id: "c".repeat(32),
              name: "Empty hub",
              partial: false,
            },
          ],
          more: false,
        });
      if (ready && type === "get_config")
        return success({
          location_name: "Test Home",
          version,
          components: ["spook"],
        });
      if (ready && type === "auth/current_user")
        return success({
          id: denial === "different_account" ? "b".repeat(32) : "a".repeat(32),
          name: "Test User",
          is_admin: true,
        });
      send({
        type: "result",
        id,
        success: false,
        error: { code: "unknown_command", message: "Unsupported test request" },
      });
    });
    send({ type: "auth_required", ha_version: version });
  });

  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return {
    url: "http://127.0.0.1:" + server.address().port,
    counts,
    connections: () => sockets.clients.size,
    expire() {
      access = refresh = undefined;
      for (const socket of sockets.clients) socket.close();
    },
    refused,
    changedAccount,
    // Arms a denial for the next connection. allow() clears one never used.
    deny(scenario) {
      plan = scenario;
    },
    allow() {
      plan = undefined;
    },
    async close() {
      const closed = once(server, "close");
      sockets.close();
      for (const socket of sockets.clients) socket.terminate();
      server.close();
      server.closeAllConnections();
      await closed;
    },
  };
}
