import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate } from "node:timers/promises";

import { openLog } from "../../src/log.ts";
import { connectEditor } from "../../src/protocol/client.ts";
import type { SetupHandler } from "../../src/protocol/setup.ts";

const contract = {
  protocol_min: 1,
  protocol_max: 1,
  homeassistant_min: "2026.12.1",
};
const save = "spook/editor/save_automation";
const open = "spook/editor/open_automation";

function session(setup?: SetupHandler, signal?: AbortSignal) {
  const sent: Record<string, unknown>[] = [];
  let closed = 0;
  let notified = 0;
  const socket = {
    send(data: string) {
      sent.push(JSON.parse(data));
    },
    close() {
      closed++;
    },
  } as unknown as WebSocket;
  const ready = connectEditor(socket, "secret", {
    version: "1.2.3",
    contract,
    closed() {
      notified++;
    },
    setup,
    signal,
  });
  function receive(message: object) {
    socket.onmessage?.(
      new MessageEvent("message", { data: JSON.stringify(message) }),
    );
  }
  function success(id: number, result: unknown) {
    receive({ type: "result", id, success: true, result });
  }
  function failure(id: number, code: string) {
    receive({
      type: "result",
      id,
      success: false,
      error: { code, message: "private data" },
    });
  }
  function authenticate() {
    receive({ type: "auth_required" });
    receive({ type: "auth_ok", ha_version: "2026.12.1" });
  }
  function connect() {
    authenticate();
    success(1, {
      ...contract,
      version: "1.2.2",
      reason: null,
      protocol: 1,
      capabilities: [
        "automation.open",
        "automation.save",
        "script.open",
        "script.save",
        "dashboard.open",
        "dashboard.save",
      ],
    });
    return ready;
  }
  return {
    socket,
    ready,
    connect,
    authenticate,
    sent,
    receive,
    success,
    failure,
    closed: () => closed,
    notified: () => notified,
  };
}

test("reject out-of-order frames before sending credentials", async () => {
  const s = session();
  s.receive({ type: "auth_ok", ha_version: "2026.12.1" });
  await assert.rejects(s.ready);
  assert.deepEqual(s.sent, []);
  assert.equal(s.closed(), 1);
});

test("send credentials once and negotiate before editor requests", async () => {
  const s = session();
  const client = await s.connect();
  assert.deepEqual(s.sent, [
    { type: "auth", access_token: "secret" },
    {
      id: 1,
      type: "spook/editor/compatibility",
      version: "1.2.3",
      protocol_min: 1,
      protocol_max: 1,
    },
  ]);
  client.close();
});

test("keep the negotiated socket and correlate replies by request ID", async () => {
  const s = session();
  const client = await s.connect();
  assert.equal(client.homeassistant, "2026.12.1");
  assert.equal(client.result.protocol, 1);
  assert.equal(s.closed(), 0);
  const a = client.request("get_states");
  const b = client.request(open, {
    entity_id: "automation.hallway",
    id: 12,
    type: "wrong",
  });
  assert.deepEqual(s.sent.slice(2), [
    { type: "get_states", id: 2 },
    { type: open, id: 3, entity_id: "automation.hallway" },
  ]);
  const automation = {
    key: "123",
    revision: "rev",
    config: {},
  };
  s.success(3, automation);
  s.success(2, []);
  assert.deepEqual(await a, []);
  assert.deepEqual(await b, automation);
  const saving = client.request(save);
  const answer = {
    revision: "new",
    loaded: false,
    load_error: "Reload failed",
  };
  s.success(4, answer);
  assert.deepEqual(await saving, answer);
  client.close();
  client.close();
  assert.equal(s.closed(), 1);
  assert.equal(s.notified(), 1);
  await assert.rejects(client.request(open), { code: "disconnected" });
});

for (const [kind, config] of Object.entries({
  script: { sequence: [] },
  scene: { entities: {} },
  dashboard: {
    views: [
      { cards: [{ type: "custom:unfamiliar", extra: [0, false, null] }] },
    ],
  },
})) {
  test(`${kind} reads require a document and its revision`, async () => {
    const s = session();
    const client = await s.connect();
    const document = {
      key: "hallway",
      config,
      revision: "a",
    };
    const read = client.request(`spook/editor/open_${kind}`);
    s.success(2, document);
    assert.deepEqual(await read, document);
    const write = client.request(`spook/editor/save_${kind}`);
    const saved = { revision: "b", loaded: true, load_error: null };
    s.success(3, saved);
    assert.deepEqual(await write, saved);
    const malformed = client.request(`spook/editor/open_${kind}`);
    s.success(4, { ...document, revision: "" });
    await assert.rejects(malformed, { code: "invalid_response" });
    assert.equal(s.closed(), 1);
  });

  test(`${kind} saves distinguish rejected edits from unconfirmed writes`, async () => {
    const s = session();
    const client = await s.connect();
    const write = () => client.request(`spook/editor/save_${kind}`);
    const conflict = write();
    s.failure(2, "conflict");
    await assert.rejects(conflict, { code: "conflict" });
    const unknown = write();
    s.failure(3, "unexpected_failure");
    await assert.rejects(unknown, { code: "uncertain_save" });
    const malformed = write();
    s.success(4, { revision: "b" });
    await assert.rejects(malformed, { code: "uncertain_save" });
    assert.equal(s.closed(), 1);
  });
}

test("dashboard icon edits require a document to confirm the write", async () => {
  const s = session();
  const client = await s.connect();
  const command = "spook/editor/dashboard_icon";
  const key = "dash-hall";
  const edit = client.request(command, {
    key,
    revision: "a",
    icon: "mdi:lamp",
  });
  const document = {
    key,
    revision: "b",
    config: { views: [] },
  };
  s.success(2, document);
  assert.deepEqual(await edit, document);

  const reset = client.request(command, { key, revision: "b", icon: null });
  s.success(3, { ...document, revision: "" });
  await assert.rejects(reset, { code: "uncertain_save" });
  assert.equal(s.closed(), 1);
  assert.equal(s.sent.length, 4);
});

test("incompatible and denied handshakes never open an editor", async () => {
  const a = session();
  a.authenticate();
  a.failure(1, "unauthorized");
  await assert.rejects(a.ready, { code: "unauthorized" });
  assert.equal(a.closed(), 1);
  assert.equal(a.notified(), 0);
  const b = session();
  b.receive({ type: "auth_required" });
  b.receive({ type: "auth_invalid" });
  await assert.rejects(b.ready, { code: "auth_invalid" });
  assert.equal(b.closed(), 1);
});

test("a home that does not take VS Code from here never opens an editor", async () => {
  for (const code of ["vscode_access_nowhere", "vscode_access_home_network"]) {
    const s = session();
    s.authenticate();
    s.failure(1, code);
    await assert.rejects(s.ready, (error: Error & { code?: string }) => {
      assert.equal(error.code, code);
      assert.match(error.message, /Spook’s panel in Home Assistant/);
      assert.doesNotMatch(error.message, /private data|[Ss]ign in/);
      return true;
    });
    assert.equal(s.closed(), 1);
    assert.equal(s.notified(), 0);
    // Nothing after the handshake: no editor request, no sign-in.
    assert.equal(s.sent.length, 2);
  }
});

test("operation errors keep drafts comparable without exposing server text", async () => {
  const s = session();
  const client = await s.connect();
  for (const code of [
    "conflict",
    "not_editable",
    "invalid_config",
    "storage_error",
    "negotiation_required",
  ]) {
    const op = client.request(save);
    s.failure(s.sent.length - 1, code);
    await assert.rejects(op, { code, message: /^(?!.*private data).+$/ });
  }
  assert.equal(s.closed(), 1);
});

test("disconnect rejects all pending requests without repeating the save", async () => {
  const s = session();
  const client = await s.connect();
  const saving = client.request(save);
  const script = client.request("spook/editor/save_script");
  const dashboard = client.request("spook/editor/save_dashboard");
  const reading = client.request(open);
  s.socket.onclose?.(new CloseEvent("close"));
  await assert.rejects(saving, { code: "uncertain_save", message: /Compare/ });
  await assert.rejects(script, { code: "uncertain_save" });
  await assert.rejects(dashboard, { code: "uncertain_save" });
  await assert.rejects(reading, { code: "disconnected" });
  assert.equal(s.sent.length, 6);
  assert.equal(s.notified(), 1);
  const snapshot = client.activity!();
  assert.equal(snapshot.pending, 0);
  assert.equal(snapshot.failed, 4);
  assert.equal(snapshot.timeouts, 0);
  assert.equal(snapshot.count, 4);
});

test("timeout closes the connection and ignores late replies", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const s = session();
  const client = await s.connect();
  const read = client.request(open);
  t.mock.timers.tick(30000);
  s.success(2, {});
  await assert.rejects(read, { code: "timeout" });
  assert.equal(s.closed(), 1);
});

test("malformed results cannot confirm a write", async () => {
  for (const reply of [
    { revision: "bad" },
    { loaded: true, load_error: null },
    null,
  ]) {
    const s = session();
    const client = await s.connect();
    const op = client.request(save);
    s.success(2, reply);
    await assert.rejects(op, { code: "uncertain_save" });
    assert.equal(s.closed(), 1);
  }
});

test("route early events and concurrent requests by their own IDs", async () => {
  const s = session();
  const client = await s.connect();
  const events: unknown[] = [];
  const subscription = client.subscribe(
    "subscribe_events",
    { event_type: "state_changed" },
    (event) => events.push(event),
  );
  const read = client.request("get_states");
  assert.deepEqual(s.sent[2], {
    id: 2,
    type: "subscribe_events",
    event_type: "state_changed",
  });
  s.receive({ id: 2, type: "event", event: "early" });
  s.success(3, []);
  s.success(2, null);
  const stop = await subscription;
  assert.deepEqual(await read, []);
  s.receive({ id: 2, type: "event", event: "active" });
  stop();
  stop();
  assert.deepEqual(s.sent.slice(4), [
    { id: 4, type: "unsubscribe_events", subscription: 2 },
  ]);
  s.receive({ id: 2, type: "event", event: "late" });
  s.success(4, null);
  assert.deepEqual(events, ["early", "active"]);
  assert.equal(s.closed(), 0);
  client.close();
});

test("subscription denial and cleanup failures leave other subscriptions running", async () => {
  const s = session();
  const client = await s.connect();
  const events: unknown[] = [];
  const listen = () =>
    client.subscribe("subscribe_events", {}, (event) => events.push(event));
  const first = listen();
  s.success(2, null);
  const stop = await first;
  const denied = listen();
  s.failure(3, "unauthorized");
  await assert.rejects(denied, { code: "unauthorized" });
  s.receive({ id: 3, type: "event", event: "denied" });
  const third = listen();
  s.success(4, null);
  (await third)();
  s.failure(5, "unauthorized");
  s.receive({ id: 2, type: "event", event: "active" });
  assert.deepEqual(events, ["active"]);
  assert.equal(s.closed(), 0);
  client.close();
  stop();
  s.receive({ id: 2, type: "event", event: "closed" });
  assert.deepEqual(events, ["active"]);
  assert.equal(s.sent.length, 6);
  await assert.rejects(listen(), { code: "disconnected" });
});

test("a denied editor subscription closes the session once and prevents further writes", async () => {
  for (const code of ["unauthorized", "negotiation_required"]) {
    const s = session();
    const client = await s.connect();
    const listening = client.subscribe("spook/editor/web_listen", {}, () => {
      assert.fail("Unexpected event after denial");
    });
    s.failure(2, code);
    await assert.rejects(listening, { code });
    s.receive({ type: "event", id: 2, event: "late" });
    await assert.rejects(client.request(save), { code: "disconnected" });
    assert.equal(s.sent.length, 3);
    client.close();
    assert.equal(s.notified(), 1);
    assert.equal(s.closed(), 1);
  }
});

test("a slow subscription cannot cancel another subscription", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const s = session();
  const client = await s.connect();
  const events: unknown[] = [];
  const listen = () =>
    client.subscribe("subscribe_events", {}, (event) => events.push(event));
  const first = listen();
  s.success(2, null);
  await first;
  const slow = listen();
  t.mock.timers.tick(30000);
  await assert.rejects(slow, { code: "timeout" });
  assert.deepEqual(s.sent[4], {
    id: 4,
    type: "unsubscribe_events",
    subscription: 3,
  });
  s.success(3, null);
  s.success(4, null);
  s.receive({ id: 3, type: "event", event: "late" });
  s.receive({ id: 2, type: "event", event: "active" });
  assert.deepEqual(events, ["active"]);
  assert.equal(s.closed(), 0);
  client.close();
});

test("slow lookups, searches and traces cannot interrupt a save", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const s = session();
  const client = await s.connect();
  const reads = [
    "call_service",
    "spook/editor/validate",
    "spook/editor/audit",
    "spook/editor/files",
    "spook/editor/find",
    "spook/editor/esphome_nodes",
    "spook/editor/folder_list",
    "spook/editor/folder_look",
    "spook/editor/folder_read",
    "spook/editor/folder_search",
    "spook/editor/folder_upload",
    "spook/editor/folder_write",
    "spook/editor/redeem",
    "blueprint/list",
    "spook/editor/category_options",
    "spook/editor/change_category",
    "spook/editor/edit_category",
    "spook/editor/change_icon",
    "spook/editor/change_ignored",
    "spook/editor/change_labels",
    "spook/editor/create_helper",
    "spook/editor/fill_in_blueprint",
    "spook/editor/helper_hints",
    "spook/editor/run_now",
    "spook/editor/icon_options",
    "spook/editor/label_options",
    "config/category_registry/list",
    "config/category_registry/create",
    "system_log/list",
    "repairs/list_issues",
    "explain_target",
    "spook/editor/document_categories",
    "frontend/get_icons",
    "device_automation/condition/list",
    "device_automation/trigger/list",
    "frontend/get_translations",
    "get_services",
    "get_states",
    "history/history_during_period",
    "manifest/get",
    "spook/agent_tools/list",
    "spook/editor/browser",
    "spook/editor/point",
    "spook/editor/preview_send",
    "spook/editor/search",
    "spook/editor/dashboard_routes",
    "spook/editor/dashboard_sources",
    "trace/get",
    "spook/xray/impact",
    "spook/xray/reach",
    "trace/list",
    "trace/debug/continue",
    "somebody/forgot/this_one",
  ];
  const expired = reads.map((type) =>
    assert.rejects(client.request(type), { code: "timeout" }),
  );
  t.mock.timers.tick(1000);
  const saving = client.request(save);
  t.mock.timers.tick(29000);
  await Promise.all(expired);
  reads.forEach((_, i) => s.success(i + 2, {}));
  const result = { revision: "r", loaded: true, load_error: null };
  s.success(2 + reads.length, result);
  assert.deepEqual(await saving, result);
  assert.equal(s.closed(), 0);
  client.close();
});

test("a listener that fails does not stop the rest from being heard", async (t) => {
  const s = session();
  const client = await s.connect();
  const failure = new Error("listener");
  const listening = client.subscribe("subscribe_events", {}, () => {
    throw failure;
  });
  s.success(2, null);
  await listening;

  // VS Code still hears about it, after the socket is done with the message.
  const later: (() => void)[] = [];
  t.mock.method(globalThis, "queueMicrotask", (work: () => void) => {
    later.push(work);
  });
  s.receive({ type: "event", id: 2, event: {} });
  assert.equal(later.length, 1);
  assert.throws(later[0], failure);
  client.close();
});

test("late template replies cannot disconnect the editor", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const s = session();
  const client = await s.connect();
  const check = client.request("spook/template/check");
  const format = client.request("spook/template/format");
  t.mock.timers.tick(30000);
  await assert.rejects(check, { code: "timeout" });
  await assert.rejects(format, { code: "timeout" });
  s.success(2, { findings: [] });
  s.success(3, { formatted: "late" });
  const states = client.request("get_states");
  s.success(4, []);
  assert.deepEqual(await states, []);
  assert.equal(s.closed(), 0);
  client.close();
});

for (const issue of [
  "missing",
  "unconfigured",
  "inactive",
  "outdated",
  "unavailable",
  "unauthorized",
  "invalid_response",
  "error",
]) {
  test(`diagnose unavailable editor: ${issue}`, async () => {
    const s = session();
    s.authenticate();
    s.failure(1, "unknown_command");
    const rejected = assert.rejects(
      s.ready,
      ["unauthorized", "invalid_response", "error"].includes(issue)
        ? { code: issue }
        : { issue },
    );
    await setImmediate();
    assert.deepEqual(s.sent.at(-1), { id: 2, type: "auth/current_user" });
    s.success(2, { is_admin: issue !== "unauthorized" });
    if (issue !== "unauthorized") {
      await setImmediate();
      assert.deepEqual(s.sent.at(-1), {
        id: 3,
        type: "manifest/get",
        integration: "spook",
      });
      if (issue === "missing") s.failure(3, "not_found");
      else if (issue === "error") s.failure(3, "unexpected");
      else {
        s.success(3, {
          domain: "spook",
          version: issue === "outdated" ? "6.1.0" : "6.2.0",
        });
        await setImmediate();
        assert.deepEqual(s.sent.at(-1), {
          id: 4,
          type: "config_entries/get",
          domain: "spook",
        });
        s.success(
          4,
          issue === "unconfigured"
            ? []
            : issue === "invalid_response"
              ? [{}]
              : [
                  {
                    domain: "spook",
                    state: issue === "inactive" ? "not_loaded" : "loaded",
                  },
                ],
        );
      }
    }
    await rejected;
    assert.equal(s.closed(), 1);
    assert.equal(s.notified(), 0);
  });
}

test("an older home must update before installing Spook", async () => {
  const s = session();
  s.receive({ type: "auth_required" });
  s.receive({ type: "auth_ok", ha_version: "2026.11.0" });
  s.failure(1, "unknown_command");
  await assert.rejects(s.ready, { code: "home_assistant_too_old" });
  assert.equal(s.sent.length, 2);
});

test("creation never suggests comparing a source draft on conflict", async () => {
  const s = session();
  const client = await s.connect();
  const request = client.request("spook/editor/create_script");
  s.failure(2, "conflict");
  await assert.rejects(request, { code: "create_conflict" });
  client.close();
});

test("a malformed or missing creation reply cannot be retried silently", async () => {
  for (const kind of ["automation", "script", "scene", "dashboard"]) {
    const s = session();
    const client = await s.connect();
    const request = client.request("spook/editor/create_" + kind);
    if (kind === "script") client.close();
    else
      s.success(2, {
        key: "new",
        entity_id: "script.wrong",
        revision: "abc",
        loaded: true,
        load_error: null,
      });
    await assert.rejects(request, { code: "uncertain_create" });
    assert.equal(s.sent.length, 3);
  }
});

test("delete requires an explicit confirmation from the server and never retries a lost reply", async () => {
  for (const kind of ["automation", "script", "scene", "dashboard"]) {
    const s = session();
    const client = await s.connect();
    const request = client.request("spook/editor/delete_" + kind);
    if (kind === "script") client.close();
    else s.success(2, { deleted: false, loaded: true, load_error: null });
    await assert.rejects(request, { code: "uncertain_delete" });
    assert.equal(s.sent.length, 3);
  }
});

for (const outcome of ["retry", "cancel", "manual"] as const) {
  test(
    "interactive setup closes the diagnostic socket on " + outcome,
    async () => {
      const s = session(async (issue, request, version) => {
        assert.equal(issue.issue, "missing");
        assert.equal(version, "2026.12.1");
        assert.equal(s.closed(), 0);
        await request("marketplace/info");
        return outcome;
      });
      const rejected = assert.rejects(
        s.ready,
        outcome === "manual"
          ? { issue: "missing" }
          : { retry: outcome === "retry" },
      );
      s.authenticate();
      s.failure(1, "unknown_command");
      await setImmediate();
      s.success(2, { is_admin: true });
      await setImmediate();
      s.failure(3, "not_found");
      await setImmediate();
      assert.equal(s.sent.at(-1)?.type, "marketplace/info");
      s.success(4, {});
      await rejected;
      assert.equal(s.closed(), 1);
    },
  );
}

test("activity separates pending requests from acknowledged subscriptions and ignores events", async () => {
  const s = session();
  const client = await s.connect();
  function check(
    pending: number,
    subscriptions: number,
    count: number,
    failed: number,
  ) {
    const snapshot = client.activity!();
    assert.equal(snapshot.pending, pending);
    assert.equal(snapshot.subscriptions, subscriptions);
    assert.deepEqual(
      snapshot.subscriptionGroups,
      subscriptions ? [{ label: "Events", count: subscriptions }] : [],
    );
    assert.equal(snapshot.count, count);
    assert.equal(snapshot.failed, failed);
  }
  check(0, 0, 0, 0);
  const first = client.subscribe("subscribe_events", {}, () => {});
  const read = client.request("get_states");
  s.receive({ type: "event", id: 2, event: "early" });
  check(2, 0, 0, 0);
  s.success(2, null);
  const stop = await first;
  s.receive({ type: "event", id: 2, event: "active" });
  check(1, 1, 1, 0);
  s.success(3, []);
  await read;
  const denied = client.subscribe("subscribe_events", {}, () => {});
  s.failure(4, "unauthorized");
  await assert.rejects(denied, { code: "unauthorized" });
  check(0, 1, 3, 1);
  stop();
  stop();
  check(1, 0, 3, 1);
  s.success(5, null);
  check(0, 0, 4, 1);
  client.close();
});

test("activity counts a timed out subscription once, even after a late reply", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const s = session();
  const client = await s.connect();
  const listen = client.subscribe("subscribe_events", {}, () => {});
  t.mock.timers.tick(30_000);
  await assert.rejects(listen, { code: "timeout" });
  const before = client.activity!();
  assert.equal(before.count, 1);
  assert.equal(before.timeouts, 1);
  assert.equal(before.pending, 1); // The unsubscribe request.
  assert.equal(before.subscriptions, 0);
  assert.deepEqual(before.subscriptionGroups, []);
  s.success(2, null);
  assert.deepEqual(client.activity!(), before);
  s.success(3, null);
  assert.equal(client.activity!().count, 2);
  assert.equal(client.activity!().pending, 0);
  client.close();
});

test("a fatal timeout only counts its own deadline and clears all live activity", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const s = session();
  const client = await s.connect();
  const first = client.subscribe("subscribe_events", {}, () => {});
  s.success(2, null);
  await first;
  const saving = client.request(save);
  t.mock.timers.tick(1000);
  const other = client.request("get_states");
  t.mock.timers.tick(29_000);
  await assert.rejects(saving, { code: "uncertain_save" });
  await assert.rejects(other, { code: "timeout" });
  const snapshot = client.activity!();
  assert.equal(snapshot.pending, 0);
  assert.equal(snapshot.subscriptions, 0);
  assert.deepEqual(snapshot.subscriptionGroups, []);
  assert.equal(snapshot.timeouts, 1);
  assert.equal(snapshot.failed, 2);
  assert.equal(snapshot.count, 3);
  client.close();
  await assert.rejects(client.request(open), { code: "disconnected" });
  assert.deepEqual(client.activity!(), snapshot);
});

test("dashboard routes are a catalog without a document revision", async () => {
  const s = session();
  const client = await s.connect();
  const listing = client.request("spook/editor/dashboard_routes", {});
  const routes = [{ path: "/rooms-board/kitchen", title: "Kitchen" }];
  s.success(2, routes);
  assert.deepEqual(await listing, routes);
  assert.equal(s.closed(), 0);
  client.close();
});

test("confirmed observers are grouped independently of request samples and removed on local stop", async () => {
  const s = session();
  const client = await s.connect();
  const types = [
    "subscribe_condition",
    "subscribe_condition",
    "render_template",
    "private-stream",
  ];
  const streams = types.map((type) =>
    client.subscribe(type, { template: "private-value" }, () => {}),
  );
  for (let id = 2; id < 6; id++) s.success(id, null);
  const [stop] = await Promise.all(streams);
  const snapshot = client.activity!();
  assert.equal(snapshot.subscriptions, 4);
  assert.deepEqual(snapshot.subscriptionGroups, [
    { label: "Conditions", count: 2 },
    { label: "Templates", count: 1 },
    { label: "Other", count: 1 },
  ]);
  assert.doesNotMatch(
    JSON.stringify(snapshot),
    /private|subscribe_condition|render_template/,
  );
  stop();
  s.failure(6, "unauthorized");
  assert.equal(client.activity!().subscriptions, 3);
  assert.deepEqual(client.activity!().subscriptionGroups, [
    { label: "Conditions", count: 1 },
    { label: "Templates", count: 1 },
    { label: "Other", count: 1 },
  ]);
  client.close();
  assert.deepEqual(client.activity!().subscriptionGroups, []);
});

test("dropped scene writes are uncertain even when the connection closes together", async () => {
  const s = session();
  const client = await s.connect();
  const writes = ["create", "save", "delete"].map((action) =>
    assert.rejects(client.request("spook/editor/" + action + "_scene"), {
      code: "uncertain_" + action,
    }),
  );
  client.close();
  await Promise.all(writes);
});

test("a cancelled handshake ignores a late authentication challenge", async () => {
  const controller = new AbortController();
  const s = session(undefined, controller.signal);
  controller.abort();
  s.receive({ type: "auth_required" });
  s.socket.onclose?.({} as CloseEvent);
  await assert.rejects(s.ready, { code: "disconnected" });
  assert.equal(s.closed(), 1);
  assert.deepEqual(s.sent, []);
});

test("invalid handshake frames are permanent failures", async () => {
  for (const data of ["{", "null", '{"type":"auth_required"}']) {
    const s = session();
    s.receive({ type: "auth_required" });
    s.socket.onmessage?.(new MessageEvent("message", { data }));
    await assert.rejects(s.ready, { code: "invalid_response" });
    assert.equal(s.sent.length, 1);
  }
});

test("idle probes share request IDs without counting as user activity", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const s = session();
  const client = await s.connect();
  const before = client.activity!();
  t.mock.timers.tick(45_000);
  assert.deepEqual(s.sent.at(-1), { type: "ping", id: 2 });
  assert.deepEqual(client.activity!(), before);
  const read = client.request("get_states");
  assert.equal(s.sent.at(-1)?.id, 3);
  s.receive({ type: "pong", id: 2 });
  s.success(3, []);
  assert.deepEqual(await read, []);
  t.mock.timers.tick(45_000);
  assert.deepEqual(s.sent.at(-1), { type: "ping", id: 4 });
  s.receive({ type: "pong", id: 2 });
  t.mock.timers.tick(15_000);
  assert.equal(s.closed(), 1);
  assert.equal(s.notified(), 1);
  assert.equal(client.activity!().count, 1);
});

test("inbound events defer probes and closing cancels the deadline", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const s = session();
  const client = await s.connect();
  const listening = client.subscribe("subscribe_events", {}, () => {});
  s.success(2, null);
  await listening;
  t.mock.timers.tick(40_000);
  s.receive({ type: "event", id: 2, event: {} });
  t.mock.timers.tick(44_999);
  assert.equal(s.sent.length, 3);
  t.mock.timers.tick(1);
  assert.deepEqual(s.sent.at(-1), { type: "ping", id: 3 });
  client.close();
  t.mock.timers.tick(120_000);
  assert.equal(s.sent.length, 4);
  assert.equal(s.notified(), 1);
});

test("a failed probe send closes the idle connection once", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const s = session();
  await s.connect();
  s.socket.send = () => {
    throw new Error("offline");
  };
  t.mock.timers.tick(45_000);
  assert.equal(s.closed(), 1);
  assert.equal(s.notified(), 1);
});

test("the log has failed and slow requests, without what was asked or answered", async (t) => {
  const lines: string[] = [];
  const log = openLog({
    info: (text) => lines.push(text),
    warn: (text) => lines.push(text),
  });
  t.after(() => log.dispose());
  let now = 0;
  t.mock.method(performance, "now", () => now);

  const h = session();
  const client = await h.connect();
  const quick = client.request("get_config");
  h.success(2, {});
  await quick;
  assert.deepEqual(lines, []);

  const slow = client.request("trace/get", { item_id: "light.hallway" });
  now = 6200;
  h.success(3, {});
  await slow;
  const failed = assert.rejects(client.request("private/light.hallway"));
  now = 6300;
  h.failure(4, "unknown_command");
  await failed;
  assert.equal(lines.length, 2);
  assert.match(lines[0], /: trace\/get took 6200 ms$/);
  assert.equal(lines[1], "Other: other failed: unknown_command, after 100 ms");

  // Asked for every few seconds until somebody installed Spook.
  const missing = assert.rejects(client.request("manifest/get"));
  h.failure(5, "not_found");
  await missing;
  assert.equal(lines.length, 2);

  // What was still open when the connection went has no line of its own.
  const open = assert.rejects(client.request("get_states"));
  client.close();
  await open;
  assert.equal(lines.length, 2);
});
