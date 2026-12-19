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

async function host(impact: (id: string) => unknown) {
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
  let receive!: (message: unknown) => unknown;
  let closed!: () => void;
  let disposed = false;
  let current = true;
  let created = 0;
  const webview = {
    html: "",
    cspSource: "vscode-resource:",
    asWebviewUri: (uri: string) => uri,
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
    client: {
      result: { capabilities: ["xray.browse"] },
      async request(type: string, fields: Record<string, string>) {
        if (type === "spook/xray/reach") return { place: { id: fields.place } };
        calls.push(fields.entity_id ?? fields.device_id);
        return impact(fields.entity_id);
      },
    },
  } as unknown as Remote;
  return {
    calls,
    inspected,
    dashboards,
    sources,
    webview,
    created: () => created,
    disposed: () => disposed,
    disconnect() {
      current = false;
    },
    clear: () => graph.clear(),
    open: (id: string, kind?: "entity" | "device") =>
      graph.open({
        kind,
        id,
        remote,
        current: () => current,
        inspect: async (target) => inspected.push(target),
        source: async (owner, { kind, id }) =>
          sources.push([owner, { kind, id }]),
        dashboard: async (target) => dashboards.push(target),
      }),
    send: (action: string, key?: string) => receive({ action, key }),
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
  assert.match(latest, /Consumers unavailable/);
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
