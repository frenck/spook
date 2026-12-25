import assert from "node:assert/strict";
import { once } from "node:events";
import { setTimeout as delay } from "node:timers/promises";

import WebSocket from "ws";

const automation = { domain: "automation", item_id: "1234567890124" };

async function until(check, message) {
  const deadline = Date.now() + 15000;
  do {
    const result = await check();
    if (result) return result;
    await delay(100);
  } while (Date.now() < deadline);
  assert.fail(message);
}

export async function hallwayHome({ url, token }) {
  assert.match(url, /^http:\/\/127\.0\.0\.1:\d+$/);
  const socket = new WebSocket(url.replace("http:", "ws:") + "/api/websocket");
  const calls = [];
  let id = 0;
  // Service events can arrive before the reply to the motion command.
  socket.on("message", (data) => {
    const message = JSON.parse(data);
    if (message.type !== "event") {
      socket.emit("reply", message);
      return;
    }
    const { domain, service, service_data } = message.event.data;
    if (domain === "light" && service === "turn_on")
      calls.push({
        target: [service_data.entity_id].flat(),
        brightness: service_data.brightness_pct,
      });
  });
  const reply = async () =>
    (await once(socket, "reply", { signal: AbortSignal.timeout(10000) }))[0];
  async function request(type, fields) {
    socket.send(JSON.stringify({ type, id: ++id, ...fields }));
    const response = await reply();
    assert.equal(response.id, id);
    assert.equal(response.success, true, "Home Assistant rejected " + type);
    return response.result;
  }
  const close = () => socket.close();
  try {
    assert.equal((await reply()).type, "auth_required");
    socket.send(JSON.stringify({ type: "auth", access_token: token }));
    assert.equal((await reply()).type, "auth_ok");
    await request("subscribe_events", { event_type: "call_service" });
  } catch (error) {
    close();
    throw error;
  }

  const setMotion = (service) =>
    request("call_service", {
      domain: "input_boolean",
      service,
      target: { entity_id: "input_boolean.hallway_motion" },
    });

  async function state(entity) {
    const response = await get("states/" + entity);
    return response.state;
  }

  async function get(path) {
    const response = await fetch(url + "/api/" + path, {
      headers: { Authorization: "Bearer " + token },
      redirect: "error",
      signal: AbortSignal.timeout(10000),
    });
    assert.ok(response.ok, "Hallway request failed (" + response.status + ")");
    return response.json();
  }

  return {
    close,
    // What the light was asked for since the last time it was forgotten.
    asked: () => [...calls],
    forget: () => (calls.length = 0),
    async stored(expected) {
      const template = `{{ ${expected} if is_state('input_boolean.sleep_mode', 'on') else 80 }}`;
      await until(async () => {
        const config = await get(
          "config/automation/config/" + automation.item_id,
        );
        return config.actions[0].data.brightness_pct === template;
      }, "Hallway brightness template was not saved");
    },
    async motion(lux, expected) {
      await setMotion("turn_off");
      await request("call_service", {
        domain: "input_number",
        service: "set_value",
        target: { entity_id: "input_number.hallway_lux" },
        service_data: { value: lux },
      });
      assert.equal(Number(await state("input_number.hallway_lux")), lux);
      assert.equal(await state("input_boolean.sleep_mode"), "on");
      calls.length = 0;
      const { context } = await setMotion("turn_on");
      // The automation creates a child context of this exact state change.
      const trace = await until(async () => {
        for (const run of await request("trace/list", automation)) {
          if (run.state !== "stopped" || run.not_triggered) continue;
          const detail = await request("trace/get", {
            ...automation,
            run_id: run.run_id,
          });
          if (detail.context.parent_id === context.id) return detail;
        }
      }, "No completed hallway trace for the motion event");
      assert.equal(
        trace.script_execution,
        expected === null ? "failed_conditions" : "finished",
      );
      assert.deepEqual(
        calls,
        expected === null
          ? []
          : [{ target: ["light.hallway"], brightness: expected }],
      );
      if (expected !== null)
        assert.equal(
          Number(await state("input_number.hallway_output")),
          Math.round((expected * 255) / 100),
        );
    },
  };
}
