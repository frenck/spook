import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";

import { studioHome } from "../../src/connection/home.ts";
import { Reconnect } from "../../src/connection/reconnect.ts";
import { Session } from "../../src/connection/session.ts";
import { studioConnection } from "../../src/desktop/studio.ts";

const contract = {
  protocol_min: 1,
  protocol_max: 1,
  homeassistant_min: "2026.12.1",
};
const version = "2027.1.0.dev20261219";
const app = {
  HASS_SERVER: "http://supervisor/core",
  HASS_TOKEN: "app-session",
  SUPERVISOR_TOKEN: "app-session",
};

async function startup(
  t: TestContext,
  failure: "reloading" | "disabled" | "auth_invalid" | "unauthorized",
  time_zone?: string,
) {
  const sockets: Socket[] = [];
  class Socket {
    onmessage?: (message: { data: string }) => void;
    sent: Record<string, unknown>[] = [];
    closed = false;
    constructor(url: string) {
      assert.equal(url, "ws://supervisor/core/websocket");
      sockets.push(this);
      this.receive({ type: "auth_required", ha_version: version });
    }
    receive(frame: unknown) {
      queueMicrotask(() => this.onmessage?.({ data: JSON.stringify(frame) }));
    }
    send(data: string) {
      const frame = JSON.parse(data);
      this.sent.push(frame);
      if (frame.type === "auth") {
        this.receive(
          failure === "auth_invalid"
            ? { type: "auth_invalid", message: "Invalid access" }
            : { type: "auth_ok", ha_version: version },
        );
        return;
      }
      const reply = { type: "result", id: frame.id };
      if (frame.type === "spook/editor/compatibility" && sockets.length === 1) {
        this.receive({
          ...reply,
          success: false,
          error: { code: failure === "unauthorized" ? failure : "not_loaded" },
        });
        return;
      }
      const results: Record<string, unknown> = {
        "auth/current_user": { is_admin: true, is_owner: false },
        "manifest/get": { domain: "spook" },
        "config_entries/get": [
          {
            domain: "spook",
            state: failure === "disabled" ? "not_loaded" : "unload_in_progress",
            disabled_by: failure === "disabled" ? "user" : null,
          },
        ],
        "spook/editor/compatibility": {
          ...contract,
          protocol: 1,
          capabilities: ["editor.files"],
          version: "6.1.1",
          reason: null,
        },
        get_config: {
          location_name: "Kitchen",
          components: ["spook"],
          time_zone,
          internal_url: "http://10.0.0.8:8123",
          external_url: null,
        },
      };
      this.receive({ ...reply, success: true, result: results[frame.type] });
    }
    close() {
      this.closed = true;
    }
  }
  const original = globalThis.WebSocket;
  globalThis.WebSocket = Socket as unknown as typeof WebSocket;
  t.after(() => {
    globalThis.WebSocket = original;
  });
  const waits: number[] = [];
  const retry = new Reconnect(async (ms) => {
    waits.push(ms);
  });
  const session = new Session(() => {});
  t.after(() => session.disconnect());
  const studio = studioConnection(app, () => true)!;
  const remote = await retry.run(true, (signal) =>
    session.switchTo(
      (closed) => studio({ version: "1.2.3", contract, closed }),
      signal,
    ),
  );
  return { remote, waits, sockets };
}

test("Studio Code Server auto-connect retries an unloaded Spook during reload", async (t) => {
  const { remote, waits, sockets } = await startup(t, "reloading");
  assert.equal(remote?.home, studioHome);
  assert.equal(remote?.name, "Kitchen");
  assert.deepEqual(remote?.urls, ["http://10.0.0.8:8123"]);
  assert.deepEqual(waits, [1000]);
  assert.equal(sockets.length, 2);
  assert.ok(sockets[0].closed);
  assert.deepEqual(sockets[0].sent.slice(2), [
    { id: 2, type: "auth/current_user" },
    { id: 3, type: "manifest/get", integration: "spook" },
    { id: 4, type: "config_entries/get", domain: "spook" },
  ]);
  assert.deepEqual(
    sockets[1].sent.map((frame) => frame.type),
    ["auth", "spook/editor/compatibility", "get_config"],
  );
  for (const socket of sockets) {
    assert.deepEqual(socket.sent[0], {
      type: "auth",
      access_token: app.HASS_TOKEN,
    });
    assert.ok(!JSON.stringify(socket.sent.slice(1)).includes(app.HASS_TOKEN));
  }
});

for (const failure of ["disabled", "auth_invalid", "unauthorized"] as const) {
  test("Studio Code Server startup stops on " + failure, async (t) => {
    const { remote, waits, sockets } = await startup(t, failure);
    assert.equal(remote, undefined);
    assert.deepEqual(waits, []);
    assert.equal(sockets.length, 1);
    assert.ok(sockets[0].closed);
    assert.equal(
      sockets[0].sent.at(-1)?.type,
      failure === "disabled"
        ? "config_entries/get"
        : failure === "auth_invalid"
          ? "auth"
          : "spook/editor/compatibility",
    );
  });
}

test("a home says what clock it uses, and a clock that nobody knows is left out", async (t) => {
  for (const [said, known] of [
    ["Europe/Amsterdam", "Europe/Amsterdam"],
    ["Mars/Olympus_Mons", undefined],
    [undefined, undefined],
  ]) {
    const { remote } = await startup(t, "reloading", said);
    assert.equal(remote?.timeZone, known);
  }
});
