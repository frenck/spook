import assert from "node:assert/strict";
import test from "node:test";
import { connect, endpoint } from "../src/connection.ts";

const contract = {
  protocol_min: 1,
  protocol_max: 1,
  homeassistant_min: "2026.12.1",
};

test("only send credentials over TLS or to loopback", () => {
  assert.equal(
    endpoint("https://example.org/home/"),
    "wss://example.org/home/api/websocket",
  );
  assert.equal(
    endpoint("http://127.0.0.1:8123"),
    "ws://127.0.0.1:8123/api/websocket",
  );
  for (const address of [
    "http://example.org",
    "https://a:b@example.org",
    "file:///tmp",
    "http://localhost.example.org",
  ]) {
    assert.throws(() => endpoint(address));
  }
});

function session() {
  const sent: unknown[] = [];
  let closed = false;
  const socket = {
    send(data: string) {
      sent.push(JSON.parse(data));
    },
    close() {
      closed = true;
    },
  } as unknown as WebSocket;
  const result = connect(socket, "secret", "1.2.3", contract);
  function receive(message: object) {
    socket.onmessage?.(
      new MessageEvent("message", { data: JSON.stringify(message) }),
    );
  }
  return { sent, receive, result, closed: () => closed };
}

test("authenticate, check only the requested result and disconnect", async () => {
  const { sent, receive, result, closed } = session();
  receive({ type: "auth_required" });
  receive({ type: "auth_ok", ha_version: "2026.12.1" });
  assert.deepEqual(sent, [
    { type: "auth", access_token: "secret" },
    {
      id: 1,
      type: "spook/editor/compatibility",
      version: "1.2.3",
      protocol_min: 1,
      protocol_max: 1,
    },
  ]);
  receive({
    type: "result",
    id: 1,
    success: true,
    result: {
      ...contract,
      version: "1.2.2",
      reason: null,
      protocol: 1,
      capabilities: [],
    },
  });
  assert.equal((await result).result.reason, null);
  assert.ok(closed());
});

test("reject out-of-order frames before sending credentials", async () => {
  const { sent, receive, result, closed } = session();
  receive({ type: "auth_ok", ha_version: "2026.12.1" });
  await assert.rejects(result);
  assert.deepEqual(sent, []);
  assert.ok(closed());
});

test("authentication failure ends the session without retrying", async () => {
  const { sent, receive, result, closed } = session();
  receive({ type: "auth_required" });
  receive({ type: "auth_invalid" });
  await assert.rejects(result, /rejected/);
  assert.equal(sent.length, 1);
  assert.ok(closed());
});
