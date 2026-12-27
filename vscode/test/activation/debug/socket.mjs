import assert from "node:assert/strict";
import { once } from "node:events";

import WebSocket from "ws";

// Breakpoint events can precede command replies, and two branches can pause
// before the test reads either event. Keep both in arrival order.
export async function connect({ url, token }) {
  assert.match(url, /^http:\/\/127\.0\.0\.1:\d+$/);
  const socket = new WebSocket(url.replace("http:", "ws:") + "/api/websocket");
  const hits = [];
  let id = 0;
  let subscription;
  socket.on("message", (data) => {
    const message = JSON.parse(data);
    if (message.type === "event" && message.id === subscription) {
      hits.push(message.event);
      socket.emit("hit");
    } else socket.emit("reply:" + (message.id ?? 0), message);
  });
  const wait = (event) =>
    once(socket, event, { signal: AbortSignal.timeout(15000) });
  try {
    assert.equal((await wait("reply:0"))[0].type, "auth_required");
    const authorized = wait("reply:0");
    socket.send(JSON.stringify({ type: "auth", access_token: token }));
    assert.equal((await authorized)[0].type, "auth_ok");
  } catch (error) {
    socket.terminate();
    throw error;
  }

  async function request(type, fields = {}) {
    const pending = wait("reply:" + ++id);
    socket.send(JSON.stringify({ id, type, ...fields }));
    const [reply] = await pending;
    assert.equal(reply.type, "result");
    assert.equal(reply.success, true, "Rejected " + type);
    return reply.result;
  }
  return {
    request,
    async subscribe() {
      subscription = id + 1;
      await request("trace/debug/breakpoint/subscribe");
    },
    async unsubscribe() {
      await request("unsubscribe_events", { subscription });
      subscription = undefined;
    },
    async hit() {
      if (!hits.length) await wait("hit");
      return hits.shift();
    },
    close() {
      socket.terminate();
    },
  };
}
