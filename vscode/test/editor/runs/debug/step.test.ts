import assert from "node:assert/strict";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import test, { type TestContext } from "node:test";

import {
  WebSocket as NodeSocket,
  type WebSocket as WS,
  WebSocketServer,
} from "ws";

import type { Address } from "../../../../src/connection/home.ts";
import { connectSocket } from "../../../../src/connection/session.ts";
import { attach } from "../../../../src/editor/runs/debug/session.ts";
import { waitFor } from "../../../wait-for.ts";

const contract = {
  protocol_min: 1,
  protocol_max: 1,
  homeassistant_min: "2026.12.1",
};
const item = { domain: "automation", item_id: "porch" };

// Mirrors homeassistant/components/trace/websocket_api.py: debug_step answers
// the request, then the resumed script reports its next stop.
async function stepOnce(
  t: TestContext,
  socketFor: (url: string) => WebSocket,
  mode: "cork" | "apart",
) {
  const server = new WebSocketServer({ host: "127.0.0.1", port: 0 });
  t.after(() => {
    server.close();
    for (const client of server.clients) client.terminate();
  });
  await once(server, "listening");
  const list: object[] = [];
  let subscription = 0;
  let peer!: WS;
  const send = (message: object) => peer.send(JSON.stringify(message));
  const hit = (node: string) =>
    send({
      type: "event",
      id: subscription,
      event: { ...item, run_id: "run1", node },
    });
  server.on("connection", (ws) => {
    peer = ws;
    send({ type: "auth_required" });
    ws.on("message", (raw) => {
      const m = JSON.parse(String(raw));
      const ok = (result: unknown = null) =>
        send({ type: "result", id: m.id, success: true, result });
      switch (m.type) {
        case "auth":
          return send({ type: "auth_ok", ha_version: "2026.12.1" });
        case "spook/editor/compatibility":
          return ok({
            ...contract,
            protocol: 1,
            version: "1.2.3",
            reason: null,
            capabilities: [],
          });
        case "get_config":
          return ok({ location_name: "Home", components: [] });
        case "trace/debug/breakpoint/list":
          return ok(list);
        case "trace/debug/breakpoint/subscribe":
          subscription = m.id;
          return ok();
        case "trace/debug/breakpoint/set":
          list.push({ ...item, node: m.node, run_id: "*" });
          return ok(true);
        case "trace/debug/step": {
          list.push({ ...item, node: "*", run_id: "run1" });
          const tcp = (ws as unknown as { _socket: import("node:net").Socket })
            ._socket;
          if (mode === "cork") tcp.cork();
          ok();
          if (mode === "apart") return;
          hit("action/1");
          return tcp.uncork();
        }
        case "trace/debug/breakpoint/clear":
        case "trace/debug/continue": {
          const at = list.findIndex(
            (row) => (row as { run_id: string }).run_id === (m.run_id ?? "*"),
          );
          if (at >= 0) list.splice(at, 1);
          return ok();
        }
        default:
          return ok();
      }
    });
  });
  const url = `ws://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const remote = await connectSocket(
    { home: "http://localhost/", address: "http://localhost/" as Address },
    socketFor(url),
    "t",
    { version: "1.2.3", contract, closed() {} },
  );
  t.after(() => remote.client.close());
  const hits: string[] = [];
  const warnings: string[] = [];
  const session = await attach(
    remote,
    { domain: "automation", key: "porch" },
    () => true,
    (e) => hits.push(e.path),
    (m) => warnings.push(m),
  );
  await session.set(["action/0"]);
  hit("action/0");
  await waitFor("the first stop", () => hits.length);
  const error = await session.resume("run1", "step").then(
    () => undefined,
    (e: Error) => e.message,
  );
  if (mode === "apart") hit("action/1");
  await waitFor("the next stop", () => hits.length > 1);
  // Everything that is still on its way is here before the answer to this.
  await remote.client.request("trace/debug/breakpoint/list");
  await session.close();
  return { error, hits, warnings };
}

const sockets = {
  "ws package (VS Code with Node 20)": (url: string) =>
    new NodeSocket(url, { perMessageDeflate: false }) as unknown as WebSocket,
  "built-in WebSocket": (url: string) => new WebSocket(url),
};
for (const [name, make] of Object.entries(sockets)) {
  test(`${name}: control, next stop arrives later`, async (t) => {
    const r = await stepOnce(t, make, "apart");
    assert.deepEqual(r, {
      error: undefined,
      hits: ["action/0", "action/1"],
      warnings: [],
    });
  });
  test(`${name}: Step survives reply and next stop in one TCP segment`, async (t) => {
    const r = await stepOnce(t, make, "cork");
    assert.deepEqual(r, {
      error: undefined,
      hits: ["action/0", "action/1"],
      warnings: [],
    });
  });
}
