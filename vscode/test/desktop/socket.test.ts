import assert from "node:assert/strict";
import { once } from "node:events";
import test, { type TestContext } from "node:test";

import { WebSocketServer } from "ws";

import { desktopSocket } from "../../src/desktop/socket.ts";

function withoutNativeSocket(t: TestContext) {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, "WebSocket");
  if (!descriptor) return;
  assert.ok(Reflect.deleteProperty(globalThis, "WebSocket"));
  t.after(() => {
    Object.defineProperty(globalThis, "WebSocket", descriptor);
  });
}

async function loopback(t: TestContext) {
  const server = new WebSocketServer({
    host: "127.0.0.1",
    port: 0,
    // Like Home Assistant, for who asks for it.
    perMessageDeflate: true,
  });
  t.after(async () => {
    for (const client of server.clients) client.terminate();
    const closed = once(server, "close");
    server.close();
    await closed;
  });
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address === "object");
  server.on("connection", (peer) => {
    peer.on("message", (data, binary) => peer.send(data, { binary }));
  });
  return "ws://127.0.0.1:" + address.port + "/api/websocket";
}

for (const native of [true, false]) {
  const mode = native
    ? "takes the native WebSocket over plain HTTP"
    : "falls back without a global WebSocket";
  test(
    "desktop " + mode + " and receives text through onmessage",
    { timeout: 5000 },
    async (t) => {
      const url = await loopback(t);
      if (!native) withoutNativeSocket(t);
      const socket = desktopSocket(url);
      if (native) assert.ok(socket instanceof WebSocket);
      socket.addEventListener("open", () =>
        // Everything about a home is a lot to send to somebody who is away.
        assert.match(socket.extensions, /^permessage-deflate/),
      );
      const closed = new Promise<void>((resolve) => {
        socket.onclose = () => resolve();
      });
      try {
        const result = await new Promise<unknown>((resolve, reject) => {
          socket.onerror = () => reject(new Error("Loopback WebSocket failed"));
          socket.onopen = () => socket.send("hello");
          socket.onmessage = ({ data }) => resolve(data);
        });
        assert.equal(result, "hello");
      } finally {
        socket.close();
        await closed;
      }
    },
  );
}

test(
  "closing the fallback during the handshake needs no error listener",
  { timeout: 5000 },
  async (t) => {
    const url = await loopback(t);
    withoutNativeSocket(t);
    const socket = desktopSocket(url);
    const closed = new Promise<void>((resolve) => {
      socket.onclose = () => resolve();
    });
    // The protocol clears its browser error handler before aborting a connection.
    socket.onerror = null;
    socket.close();
    await closed;
  },
);

test("a home over HTTPS never depends on the native WebSocket", async (t) => {
  // Before 1.112, VS Code did not give that one the certificates of the system.
  t.mock.method(globalThis, "WebSocket", () => assert.fail("native"));
  const socket = desktopSocket("wss://127.0.0.1:1/api/websocket");
  await new Promise<void>((resolve) => {
    socket.onclose = () => resolve();
  });
});
