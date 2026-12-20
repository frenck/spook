import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";
import type { ExtensionContext, QuickPickItem } from "vscode";
import type { Remote } from "../../../src/connection/session.ts";
import { studioHome } from "../../../src/connection/home.ts";

const api =
  "data:text/javascript," +
  encodeURIComponent(`
export const commands={}, env={clipboard:{}}, window={}, QuickPickItemKind={Separator:-1};
`);
const { commands, env, window } = await import(api);
const hooks = registerHooks({
  resolve(specifier, context, next) {
    return specifier === "vscode"
      ? { shortCircuit: true, url: api }
      : next(specifier, context);
  },
});
const { registerConnectionDetails } =
  await import("../../../src/connection/details/commands.ts");
hooks.deregister();

function host(home = "https://home.example/", desktop = true) {
  const calls: string[] = [];
  const handlers = new Map<string, () => Promise<void>>();
  const executed: string[] = [];
  commands.registerCommand = (name: string, handler: () => Promise<void>) =>
    handlers.set(name, handler);
  commands.executeCommand = (command: string) => executed.push(command);
  const responses: Record<string, unknown> = {
    get_config: { components: ["mcp_server"] },
    "auth/current_user": { name: "Lee", is_admin: true },
  };
  const remote = {
    name: "House",
    home,
    client: {
      homeassistant: "2026.12.1",
      result: {
        version: "4.0",
        protocol: 1,
        capabilities: ["script.open", "editor.search"],
      },
      async request(type: string) {
        calls.push(type);
        if (!(type in responses)) throw Error("private");
        return responses[type];
      },
    },
  } as Remote;
  const state = { current: remote };
  registerConnectionDetails(
    {
      subscriptions: [],
      extension: { packageJSON: { version: "2.0" } },
    } as unknown as ExtensionContext,
    () => state.current,
    desktop,
  );
  return {
    calls,
    executed,
    responses,
    state,
    show: handlers.get("spook.details")!,
    testConnection: handlers.get("spook.testConnection")!,
  };
}

type Item = QuickPickItem & { command?: string };

test("live details distinguish the server's supported and missing script operations", async () => {
  const { show, calls, executed } = host();
  window.showQuickPick = (items: Item[]) => {
    assert.match(items[0].description!, /^Connected · \d+ ms$/);
    const text = JSON.stringify(items);
    for (const value of [
      "Lee",
      "Administrator",
      "Loaded",
      "2026.12.1",
      "4.0",
      "Extension 2.0",
      "Protocol 1",
      "spook.signOut",
      "spook.openHome",
    ])
      assert.ok(text.includes(value), value);
    assert.doesNotMatch(text, /Session activity/i);
    assert.deepEqual(
      items.filter((i) => i.label === "Scripts").map((i) => i.description),
      ["create, save, delete", "open"],
    );
    return items.find((i) => i.command === "spook.reconnect");
  };
  await show();
  assert.deepEqual(calls, ["get_config", "auth/current_user"]);
  assert.deepEqual(executed, ["spook.reconnect"]);
});

test("retesting reports reduced access and never exposes raw failures or stale identity", async () => {
  const { responses, testConnection } = host(studioHome);
  responses["auth/current_user"] = { name: "Lee", is_admin: false };
  delete responses.get_config;
  let text = "";
  window.showQuickPick = (items: Item[]) => {
    text = JSON.stringify(items);
  };
  await testConnection();
  assert.match(text, /Not an administrator/);
  assert.match(text, /Connection test failed/);
  assert.doesNotMatch(text, /private|spook.signOut|studio-code-server.invalid/);
  delete responses["auth/current_user"];
  await testConnection();
  assert.match(text, /Permissions unverified/);
  assert.doesNotMatch(text, /Lee|private/);
});

test("discard the report and actions when the session changes, even for the same home", async () => {
  const { state, show, executed } = host();
  window.showQuickPick = () => assert.fail();
  const first = show();
  state.current = { ...state.current };
  await first;
  window.showQuickPick = () => {
    state.current = { ...state.current };
    return { command: "spook.reconnect" };
  };
  await show();
  assert.deepEqual(executed, []);
});

test("copy refreshes the session metrics and keeps only fixed group names", async () => {
  const { state, show, calls, executed } = host();
  const snapshot = {
    pending: 2,
    subscriptions: 3,
    count: 10,
    p50: 21,
    p95: 148,
    failed: 2,
    timeouts: 1,
    groups: [
      {
        label: "Documents",
        count: 6,
        p50: 17,
        p95: 148,
        failed: 2,
        timeouts: 1,
      },
      { label: "Home data", count: 4 },
      { label: "private command", count: 1 },
    ],
    secret: "private detail",
  };
  let latest = false;
  state.current.client.activity = () =>
    latest
      ? {
          ...snapshot,
          pending: 0,
          subscriptions: 1,
          subscriptionGroups: [
            { label: "Events", count: 1 },
            { label: "private stream", count: 2 },
          ],
        }
      : snapshot;
  const expected = [
    "Pending requests · 2",
    "Active subscriptions · 3",
    "Recent requests · 10 completed (up to 100)",
    "Latency · Median 21 ms · 95th percentile 148 ms",
    "Failures · 2 total · 1 timed out",
    "Requests · Documents · 6 requests · median 17 ms · p95 148 ms · 2 failed · 1 timed out",
    "Requests · Home data · 4",
  ];
  const copied: string[] = [];
  env.clipboard.writeText = (text: string) => copied.push(text);
  window.showInformationMessage = () => {};
  window.showQuickPick = (items: Item[]) => {
    const start = items.findIndex((i) => i.label === "Session activity");
    const end = items.findIndex((i) => i.label === "Versions");
    assert.deepEqual(
      items.slice(start + 2, end).map((i) => i.label + " · " + i.description),
      expected,
    );
    assert.doesNotMatch(JSON.stringify(items), /private/);
    latest = true;
    return items.find((i) => i.label.includes("Copy Session Activity"));
  };
  await show();
  assert.deepEqual(copied, [
    [
      "Pending requests · 0",
      "Active subscriptions · 1",
      "Active · Events · 1",
      ...expected.slice(2),
    ].join("\n"),
  ]);
  assert.deepEqual(calls, ["get_config", "auth/current_user"]);
  assert.deepEqual(executed, []);
});

test("empty sessions omit latency and a stale selection never writes the clipboard", async () => {
  const { state, show } = host();
  state.current.client.activity = () => ({
    pending: 1,
    subscriptions: 0,
    count: 0,
    p50: 0,
    p95: 0,
    failed: 0,
    timeouts: 0,
    groups: [],
  });
  let writes = 0;
  env.clipboard.writeText = () => writes++;
  window.showQuickPick = (items: Item[]) => {
    assert.ok(!items.some((i) => i.label === "Latency"));
    const copy = items.find((i) => i.label.includes("Copy Session Activity"));
    assert.ok(copy);
    state.current = { ...state.current };
    return copy;
  };
  await show();
  assert.equal(writes, 0);
});

test("details explain missing shared YAML and navigation support for the current host", async () => {
  for (const desktop of [true, false]) {
    const { state, show } = host(undefined, desktop);
    const capabilities = state.current.client.result.capabilities;
    capabilities.push("editor.handoff");
    let missing: Item[] = [];
    let supported: Item[] = [];
    window.showQuickPick = (items: Item[]) => {
      const start = items.findIndex((i) =>
        i.label.startsWith("Unavailable on this home"),
      );
      const end = items.findIndex(
        (i) => i.label === "Supported by this Spook version",
      );
      assert.ok(start >= 0 && end > start);
      assert.match(items[start].label, /Spook updates and reconnect/);
      missing = items.slice(start + 1, end);
      supported = items.slice(end + 1);
    };
    await show();
    const navigation = (items: Item[]) =>
      items.find((i) => i.label === "Navigation")?.description;
    const documents = (items: Item[]) =>
      items.find((i) => i.label === "Documents")!.description!;
    assert.match(documents(missing), /browse shared YAML/);
    const open = "open items from Home Assistant";
    const tools =
      "search Home Assistant by synonym and location, find ESPHome devices";
    assert.equal(navigation(missing), desktop ? tools : tools + ", " + open);
    assert.equal(navigation(supported), desktop ? open : undefined);

    capabilities.push(
      "editor.shared_yaml",
      "editor.find",
      "editor.esphome",
      "editor.web_handoff",
    );
    await show();
    assert.doesNotMatch(documents(missing), /browse shared YAML/);
    assert.match(documents(supported), /browse shared YAML/);
    assert.equal(navigation(missing), undefined);
    assert.equal(navigation(supported), tools + ", " + open);
  }
});
