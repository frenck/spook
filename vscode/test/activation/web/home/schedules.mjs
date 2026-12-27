import assert from "node:assert/strict";
import { on } from "node:events";

import WebSocket from "ws";

import { observers } from "../../../../src/editor/live/observers.ts";

const clock = (ms) => new Date(ms).toISOString().slice(11, 19);

// The disposable home uses UTC at the equator. Bring its next solar event
// forward to the same second as both clock triggers, even across midnight.
function schedules({ next_rising, next_setting }) {
  const at = Math.ceil(Date.now() / 1000) * 1000 + 4000;
  const rise = Date.parse(next_rising);
  const set = Date.parse(next_setting);
  const event = rise < set ? "sunrise" : "sunset";
  const delta = Math.round((at - Math.min(rise, set)) / 1000) * 1000;
  const offset = (delta < 0 ? "-" : "") + clock(Math.abs(delta));
  const watches = observers(`
triggers:
  - trigger: time
    at: "${clock(at)}"
  - trigger: time_pattern
    seconds: ${new Date(at).getUTCSeconds()}
  - trigger: sun
    event: ${event}
    offset: "${offset}"
conditions:
  - condition: time
    after: "${clock(at)}"
    before: "${clock(at + 60000)}"
  - condition: sun
    after: sunrise
    before: sunset
`);
  assert.equal(watches.length, 5);
  return watches;
}

export async function checkSchedules({ url, token }) {
  const socket = new WebSocket(url.replace("http:", "ws:") + "/api/websocket");
  // A result and the first condition event can arrive in the same frame.
  const messages = on(socket, "message", {
    signal: AbortSignal.timeout(15000),
    close: ["close"],
  });
  async function receive() {
    const { value, done } = await messages.next();
    assert.ok(!done, "Schedule socket closed early");
    return JSON.parse(value[0]);
  }
  let id = 0;
  const send = (data) => socket.send(JSON.stringify(data));
  const subscriptions = new Map();
  let completed = false;
  try {
    assert.equal((await receive()).type, "auth_required");
    send({ type: "auth", access_token: token });
    assert.equal((await receive()).type, "auth_ok");
    send({ id: ++id, type: "get_states" });
    const states = await receive();
    assert.equal(states.success, true);
    const sun = states.result.find((state) => state.entity_id === "sun.sun");
    assert.ok(sun, "Expected sun.sun in the disposable home");
    for (const { type, fields } of schedules(sun.attributes)) {
      send({ id: ++id, type, ...fields });
      subscriptions.set(id, fields);
    }

    const pending = new Set(subscriptions.keys());
    const waiting = new Set(subscriptions.keys());
    const times = [];
    while (pending.size || waiting.size) {
      const message = await receive();
      const { trigger, condition } = subscriptions.get(message.id);
      if (message.type === "result") {
        assert.equal(
          message.success,
          true,
          JSON.stringify(trigger ?? condition),
        );
        pending.delete(message.id);
        continue;
      }
      assert.equal(message.type, "event");
      const { event } = message;
      if (trigger) {
        const fired = event.variables.trigger;
        assert.equal(fired.platform, trigger.trigger);
        if (trigger.trigger === "sun") assert.equal(fired.event, trigger.event);
      } else {
        assert.equal(typeof event.result, "boolean");
        if (condition.condition === "time") {
          times.push(event.result);
          if (times.length === 1) continue;
          assert.deepEqual(times, [false, true]);
        }
      }
      waiting.delete(message.id);
    }
    completed = true;
  } finally {
    try {
      if (socket.readyState === WebSocket.OPEN) {
        const pending = new Set();
        for (const subscription of subscriptions.keys()) {
          send({ id: ++id, type: "unsubscribe_events", subscription });
          pending.add(id);
        }
        // Preserve the original failure if a subscription was rejected or timed out.
        while (completed && pending.size) {
          const message = await receive();
          if (pending.delete(message.id)) assert.equal(message.success, true);
        }
      }
    } finally {
      if (socket.readyState === WebSocket.CONNECTING) {
        socket.once("error", () => {});
        socket.terminate();
      } else socket.close();
      await messages.return();
    }
  }
}
