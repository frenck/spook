import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";
import type { ExtensionContext, QuickPickItem } from "vscode";
import type { Remote } from "../../../src/connection/session.ts";
import { studioHome } from "../../../src/connection/home.ts";

const api =
  "data:text/javascript," +
  encodeURIComponent(`
export const commands={}, window={}, QuickPickItemKind={Separator:-1};
`);
const { commands, window } = await import(api);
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
