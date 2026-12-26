import assert from "node:assert/strict";
import { once } from "node:events";

import WebSocket from "ws";

export async function watchScript({ url, token }) {
  assert.match(url, /^http:\/\/127\.0\.0\.1:\d+$/);
  const socket = new WebSocket(url.replace("http:", "ws:") + "/api/websocket");
  const calls = new Set();
  let id = 0;
  let disconnected = false;
  socket.on("error", () => {
    disconnected = true;
  });
  socket.on("close", () => {
    disconnected = true;
    socket.emit("reply", { type: "closed" });
  });
  socket.on("message", (data) => {
    const message = JSON.parse(data);
    if (message.type !== "event") {
      socket.emit("reply", message);
      return;
    }
    const { event_type, data: event } = message.event;
    if (
      event_type === "script_started" &&
      event.entity_id === "script.movie_night"
    )
      calls.add("script.movie_night");
    if (
      event_type === "call_service" &&
      event.domain === "light" &&
      (event.service === "turn_on" || event.service === "turn_off")
    )
      calls.add("light." + event.service);
  });

  async function reply(request) {
    assert.ok(!disconnected, "Script monitor disconnected");
    const pending = once(socket, "reply", {
      signal: AbortSignal.timeout(10000),
    });
    if (request) socket.send(JSON.stringify(request));
    const [message] = await pending;
    assert.ok(!disconnected, "Script monitor disconnected");
    if (request?.id) assert.equal(message.id, request.id);
    return message;
  }

  const close = () => socket.close();
  try {
    assert.equal((await reply()).type, "auth_required");
    const auth = await reply({ type: "auth", access_token: token });
    assert.equal(auth.type, "auth_ok");
    for (const event_type of ["script_started", "call_service"]) {
      const result = await reply({
        id: ++id,
        type: "subscribe_events",
        event_type,
      });
      assert.equal(result.success, true, "Could not monitor " + event_type);
    }
  } catch (error) {
    close();
    throw error;
  }

  return {
    close,
    async verify() {
      // Drain events already queued on this connection before checking.
      const response = await reply({ id: ++id, type: "ping" });
      assert.equal(response.type, "pong");
      assert.deepEqual([...calls], []);
    },
  };
}
