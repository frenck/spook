import assert from "node:assert/strict";
import { once } from "node:events";
import { setTimeout as delay } from "node:timers/promises";

import WebSocket from "ws";

async function registry({ url, token }, run) {
  const socket = new WebSocket(url.replace("http:", "ws:") + "/api/websocket");
  const signal = AbortSignal.timeout(15000);
  const receive = async () =>
    JSON.parse((await once(socket, "message", { signal }))[0]);
  let id = 0;
  try {
    assert.equal((await receive()).type, "auth_required");
    socket.send(JSON.stringify({ type: "auth", access_token: token }));
    assert.equal((await receive()).type, "auth_ok");
    return await run(async (type, fields) => {
      socket.send(JSON.stringify({ id: ++id, type, ...fields }));
      const reply = await receive();
      assert.equal(reply.id, id);
      assert.equal(reply.success, true, "Home Assistant rejected " + type);
      return reply.result;
    });
  } finally {
    socket.close();
  }
}

export async function createCategory(home, scope, name) {
  return registry(home, async (request) => {
    const entry = await request("config/category_registry/create", {
      scope,
      name,
    });
    assert.equal(entry.name, name);
    assert.ok(entry.category_id);
    return entry.category_id;
  });
}

export async function labelAutomation(home, name) {
  await registry(home, async (request) => {
    const label = await request("config/label_registry/create", { name });
    assert.ok(label.label_id);
    const { entity_entry } = await request("config/entity_registry/update", {
      entity_id: "automation.browser_smoke",
      labels: [label.label_id],
    });
    assert.ok(entity_entry.labels.includes(label.label_id));
  });
}

export async function verifyCategory(home, scope, alias, id) {
  // Read the registry directly while the first save and assignment settle.
  await registry(home, async (request) => {
    const deadline = Date.now() + 10000;
    do {
      const entries = await request("config/entity_registry/list");
      if (
        entries.some(
          (entry) =>
            entry.entity_id.startsWith(scope + ".") &&
            entry.original_name === alias &&
            entry.categories[scope] === id,
        )
      )
        return;
      await delay(200);
    } while (Date.now() < deadline);
    assert.fail(`Expected ${scope} "${alias}" in category ${id}`);
  });
}

export async function renameEntity(home, entityId, newEntityId) {
  await registry(home, async (request) => {
    const { entity_entry } = await request("config/entity_registry/update", {
      entity_id: entityId,
      new_entity_id: newEntityId,
    });
    assert.equal(entity_entry.entity_id, newEntityId);
  });
}

// Act as the user in the disposable home, independently of the extension.
export async function setSpookEnabled(home, enabled) {
  await registry(home, async (request) => {
    const entries = () => request("config_entries/get", { domain: "spook" });
    const before = await entries();
    assert.equal(before.length, 1);
    const entry = before[0];
    assert.equal(entry.domain, "spook");
    assert.equal(entry.disabled_by, enabled ? "user" : null);
    const disabled_by = enabled ? null : "user";
    await request("config_entries/disable", {
      entry_id: entry.entry_id,
      disabled_by,
    });
    const deadline = Date.now() + 10000;
    do {
      const [current] = await entries();
      assert.equal(current.entry_id, entry.entry_id);
      if (
        current.disabled_by === disabled_by &&
        current.state === (enabled ? "loaded" : "not_loaded")
      )
        return;
      await delay(100);
    } while (Date.now() < deadline);
    assert.fail("Spook did not reach the requested setup state");
  });
}
