import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";
import { setImmediate } from "node:timers/promises";

import type { ExtensionContext } from "vscode";

import type { Remote } from "../../../../../src/connection/session.ts";

const lamp = "light.hall";
const automation = "automation.hall";
const api =
  "data:text/javascript," +
  encodeURIComponent(`
    export const window = {};
    export const ViewColumn = { Beside: -2 };
    export const Uri = { joinPath: (...parts) => parts.join("/") };
  `);

async function host(
  impact: (id: string) => unknown,
  reach: (id: string) => unknown = (id) => ({ place: { id } }),
) {
  const mock = await import(api);
  const hooks = registerHooks({
    resolve(name, context, next) {
      return name === "vscode"
        ? { url: api, shortCircuit: true }
        : next(name, context);
    },
  });
  const { registerGraph } =
    await import("../../../../../src/editor/explore/xray/graph/panel.ts").finally(
      () => hooks.deregister(),
    );
  const calls: string[] = [];
  const inspected: string[] = [];
  const dashboards: string[] = [];
  const sources: unknown[] = [];
  const panels: unknown[] = [];
  let panelThere = true;
  let receive!: (message: unknown) => unknown;
  let closed!: () => void;
  let disposed = false;
  const messages: { connection: string; offline: boolean }[] = [];
  let created = 0;
  const webview = {
    html: "",
    cspSource: "vscode-resource:",
    asWebviewUri: (uri: string) => uri,
    postMessage: (message: (typeof messages)[number]) =>
      void messages.push(message),
    onDidReceiveMessage(handler: typeof receive) {
      receive = handler;
      return { dispose() {} };
    },
  };
  mock.window.createWebviewPanel = (
    _type: string,
    _title: string,
    column: number | { viewColumn: number },
  ) => {
    assert.equal(typeof column === "number" ? column : column.viewColumn, -2);
    created++;
    return {
      webview,
      reveal() {},
      onDidDispose(handler: typeof closed) {
        closed = handler;
        return { dispose() {} };
      },
      dispose() {
        disposed = true;
        closed();
      },
    };
  };
  const graph = registerGraph({
    subscriptions: [],
    extensionUri: "extension",
  } as unknown as ExtensionContext);
  const remote = {
    home: "https://one.example/",
    address: "https://one.example/",
    client: {
      result: { capabilities: ["xray.browse"] },
      async request(type: string, fields: Record<string, string>) {
        if (type === "get_panels") return panelThere ? { spook: {} } : {};
        if (type === "spook/xray/reach") return reach(fields.place);
        calls.push(fields.entity_id ?? fields.device_id);
        return impact(fields.entity_id);
      },
    },
  } as unknown as Remote;
  let connected: Remote | undefined = remote;
  return {
    messages,
    last: () => messages.at(-1),
    connect(address?: string, away?: string) {
      connected = address ? { ...remote, home: address } : undefined;
      graph.changeHome(connected, away);
    },
    calls,
    inspected,
    dashboards,
    sources,
    panels,
    removePanel: () => (panelThere = false),
    webview,
    created: () => created,
    disposed: () => disposed,
    disconnect() {
      connected = undefined;
    },
    clear: () => graph.clear(),
    open: (id: string, kind?: "entity" | "device") =>
      graph.open({
        kind,
        id,
        remote,
        data: () => undefined,
        current: (home) => connected === home,
        inspect: async (_remote, target) => inspected.push(target),
        source: async (_remote, owner, { kind, id }) =>
          sources.push([owner, { kind, id }]),
        dashboard: async (_remote, target) => dashboards.push(target),
        panel: async (_remote, { kind, id }) => panels.push([kind, id]),
      }),
    send: (action: string, key?: string, left?: object) =>
      receive({ action, key, ...left }),
    key() {
      const match = webview.html.match(/data-action="open" data-key="([^"]+)"/);
      assert.ok(match);
      return match[1];
    },
  };
}

test("drill into an unnamed consumer, inspect it and navigate back in one panel", async () => {
  const view = await host((id) => ({
    thing: { entity_id: id },
    uses: { automation: [{ id: automation, entities: [lamp] }] },
  }));
  await view.open(lamp);
  assert.match(view.webview.html, /automation\.hall/);
  const key = view.key();
  assert.notEqual(key, automation);
  await view.send("source", key);
  assert.deepEqual(view.sources, [
    [
      { kind: "automation", id: automation },
      { kind: "entity", id: lamp },
    ],
  ]);
  await view.send("open", automation);
  assert.deepEqual(view.calls, [lamp]);
  await view.send("open", key);
  await view.send("inspect");
  await view.send("back");
  await view.send("inspect");
  assert.deepEqual(view.inspected, [automation, lamp]);
  await view.send("open", key);
  assert.deepEqual(view.calls, [lamp, automation, lamp]);
  assert.equal(view.created(), 1);
});

test("refresh invalidates old dashboard buttons and disconnect blocks actions", async () => {
  const view = await host((id) => ({
    thing: { entity_id: id },
    uses: { dashboard: [{ id: "home-main", entities: [id] }] },
  }));
  await view.open(lamp);
  const stale = view.key();
  await view.send("refresh");
  await view.send("open", stale);
  assert.deepEqual(view.dashboards, []);
  const key = view.key();
  await view.send("open", key);
  assert.deepEqual(view.dashboards, ["home-main"]);
  view.disconnect();
  await view.send("open", key);
  await view.send("inspect");
  await view.send("refresh");
  assert.deepEqual(view.dashboards, ["home-main"]);
  assert.deepEqual(view.inspected, []);
  assert.deepEqual(view.calls, [lamp, lamp]);
  view.clear();
  assert.ok(view.disposed());
});

test("a late response cannot overwrite a newer graph or expose request errors", async () => {
  let finish!: (value: unknown) => void;
  const pending = new Promise((resolve) => {
    finish = resolve;
  });
  const view = await host((id) => {
    if (id === lamp) return pending;
    throw new Error("private details");
  });
  const first = view.open(lamp);
  await setImmediate();
  await view.open("light.kitchen");
  const latest = view.webview.html;
  assert.match(latest, /could not read what uses this/);
  assert.doesNotMatch(latest, /private details/);
  finish({ thing: { entity_id: lamp }, uses: {} });
  await first;
  assert.equal(view.webview.html, latest);
  assert.equal(view.created(), 1);
});

test("device roots only fetch impact and never inspect a device as an entity", async () => {
  const id = "a".repeat(32);
  const view = await host(() => ({
    thing: { entity_id: null, device_id: id },
    uses: {},
  }));
  await view.open(id, "device");
  assert.deepEqual(view.calls, [id]);
  await view.send("inspect");
  assert.deepEqual(view.inspected, []);
  assert.doesNotMatch(view.webview.html, /data-action="inspect"/);
});

test("a lost connection keeps the graph with its time, and the same home resumes it", async (t) => {
  t.mock.timers.enable({
    apis: ["Date"],
    now: Date.parse("2026-01-02T12:00Z"),
  });
  const home = "https://one.example/";
  const view = await host((id) => ({
    thing: { entity_id: id },
    uses: { dashboard: [{ id: "home-main", entities: [id] }] },
  }));
  await view.open(lamp);
  const key = view.key();
  const page = view.webview.html;
  await view.send("ready");
  assert.deepEqual(view.last(), { connection: "", offline: false });

  t.mock.timers.tick(3_600_000);
  view.connect(undefined, home);
  assert.equal(view.last()?.offline, true);
  assert.match(
    view.last()!.connection,
    /^Disconnected\. This is how it was at .*00/,
  );
  await view.send("open", key);
  assert.deepEqual(view.dashboards, []);
  assert.equal(view.webview.html, page, "nothing moved");

  view.connect(home);
  assert.equal(view.last()?.offline, false);
  assert.match(view.last()!.connection, /^This is how it was at/);
  assert.equal(view.webview.html, page, "and nothing reads by itself");
  assert.deepEqual(view.calls, [lamp]);
  await view.send("open", key);
  assert.deepEqual(view.dashboards, ["home-main"]);

  await view.send("refresh");
  assert.deepEqual(view.calls, [lamp, lamp]);
  await view.send("ready");
  assert.equal(view.last()?.connection, "");
});

test("a graph clears at once after signing out, also from a home that was offline", async () => {
  const home = "https://one.example/";
  for (const offline of [false, true]) {
    const view = await host((id) => ({ thing: { entity_id: id }, uses: {} }));
    await view.open(lamp);
    if (offline) view.connect(undefined, home);
    assert.ok(!view.disposed());
    view.connect();
    assert.ok(view.disposed());
  }
  const other = await host((id) => ({ thing: { entity_id: id }, uses: {} }));
  await other.open(lamp);
  other.connect("https://two.example/");
  assert.ok(other.disposed());
});

test("a graph interrupted while reading says so and reads once back", async () => {
  const home = "https://one.example/";
  let fail = true;
  const view = await host((id) => {
    if (fail) {
      view.connect(undefined, home);
      throw new Error("disconnected");
    }
    return { thing: { entity_id: id }, uses: {} };
  });
  await view.open(lamp);
  assert.doesNotMatch(view.webview.html, /No relationships|Reading/);
  await view.send("ready");
  assert.equal(view.last()?.connection, "Disconnected.");
  fail = false;
  view.connect(home);
  await setImmediate();
  assert.match(view.webview.html, /No relationships found/);
});

test("a failed refresh keeps the older answer and its time", async () => {
  let fail = false;
  const view = await host((id) => {
    if (fail) throw new Error("busy");
    return {
      thing: { entity_id: id },
      uses: { dashboard: [{ id: "home-main", entities: [id] }] },
    };
  });
  await view.open(lamp);
  fail = true;
  await view.send("refresh");
  assert.match(view.webview.html, /could not read what uses this/);
  assert.match(view.webview.html, /This is how it was at/);
  await view.send("open", view.key());
  assert.deepEqual(view.dashboards, ["home-main"]);
});

test("going back gives the filter, the scroll and the row that was left", async () => {
  const view = await host((id) => ({
    thing: { entity_id: id },
    uses: { automation: [{ id: automation, entities: [lamp] }] },
  }));
  await view.open(lamp);
  const old = view.key();
  await view.send("open", old, { query: "hall", scroll: 420 });
  assert.doesNotMatch(view.webview.html, /data-view/);

  await view.send("back");
  const [, encoded] = view.webview.html.match(/data-view="([^"]+)"/)!;
  const left = JSON.parse(encoded.replaceAll("&quot;", '"'));
  assert.deepEqual(left, { query: "hall", scroll: 420, key: view.key() });
  assert.notEqual(left.key, old, "the row has a new key by now");
});

test("a side that fails keeps its older answer, the other side is new", async () => {
  let fail = false;
  const view = await host(
    (id) => ({
      thing: { entity_id: id },
      uses: fail ? {} : { script: [{ id: "script.dawn", entities: [id] }] },
    }),
    (id) => {
      if (fail) throw new Error("busy");
      return { place: { id }, entities: [{ entity_id: lamp }] };
    },
  );
  await view.open(automation);
  fail = true;
  await view.send("refresh");
  const [uses, usedBy] = view.webview.html.split("<header>");
  assert.match(uses, /could not read what this uses\. This is how it was at/);
  assert.match(uses, /light\.hall/);
  assert.doesNotMatch(usedBy, /This is how it was at|script\.dawn/);
  assert.match(usedBy, /No relationships found\./);
});

test("the same item opens in Spook's panel, unless there is no panel", async () => {
  const view = await host((id) => ({ thing: { entity_id: id }, uses: {} }));
  await view.open(lamp);
  assert.match(view.webview.html, /data-action="panel"/);
  await view.send("panel");
  assert.deepEqual(view.panels, [["entity", lamp]]);

  view.removePanel();
  await view.send("refresh");
  assert.doesNotMatch(view.webview.html, /data-action="panel"/);
  view.disconnect();
  await view.send("panel");
  assert.equal(view.panels.length, 1);
});
