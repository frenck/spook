import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";
import type { ExtensionContext, QuickPickItem, QuickPickOptions } from "vscode";
import { studioHome } from "../../../src/connection/home.ts";
import type { Remote } from "../../../src/connection/session.ts";

const api =
  "data:text/javascript," +
  encodeURIComponent(`
  export const commands={}, env={language:"nl"}, window={}, workspace={};
  export const Uri={parse:url=>url};
`);
const { commands, env, window, workspace } = await import(api);
const hooks = registerHooks({
  resolve(name, ctx, next) {
    return name === "vscode"
      ? { shortCircuit: true, url: api }
      : next(name, ctx);
  },
});
const { registerIntegrations } =
  await import("../../../src/editor/explore/integrations.ts");
hooks.deregister();

function host() {
  let run!: () => Promise<void>;
  commands.registerCommand = (name: string, handler: typeof run) => {
    assert.equal(name, "spook.browseIntegrations");
    run = handler;
    return { dispose() {} };
  };
  const state = {
    components: ["spook"] as unknown,
    titles: {} as Record<string, string>,
    requests: [] as string[],
    messages: [] as string[],
    opened: [] as string[],
    choices: [] as QuickPickItem[],
    options: {} as QuickPickOptions,
    pick: true,
    onRead: () => {},
    onPick: () => {},
  };
  workspace.isTrusted = true;
  const remote = {
    name: "Test Home",
    home: "https://house.test/proxy/ha/",
    client: {
      async request(type: string, fields: unknown) {
        state.requests.push(type);
        if (type === "get_config") {
          state.onRead();
          return { components: state.components };
        }
        assert.equal(type, "frontend/get_translations");
        assert.deepEqual(fields, { language: "nl", category: "title" });
        if (!Object.keys(state.titles).length) throw new Error("unavailable");
        return { resources: state.titles };
      },
    },
  } as unknown as Remote;
  let active: Remote | undefined = remote;
  const context = { subscriptions: [] } as unknown as ExtensionContext;
  registerIntegrations(context, () => active);
  assert.equal(context.subscriptions.length, 1);
  env.openExternal = async (url: string) => {
    state.opened.push(url);
    return true;
  };
  window.showInformationMessage = window.showWarningMessage = (
    message: string,
  ) => state.messages.push(message);
  window.showQuickPick = async (
    items: QuickPickItem[],
    options: QuickPickOptions,
  ) => {
    state.choices = items;
    state.options = options;
    state.onPick();
    return state.pick ? items[0] : undefined;
  };
  return {
    run,
    state,
    remote,
    disconnect() {
      active = undefined;
    },
    reconnect() {
      active = { ...remote };
    },
  };
}

test("browse loaded components by name and domain, grouping platform markers and keeping custom domains", async () => {
  const { run, state } = host();
  state.components = [
    "prism_custom",
    "spook.light",
    "spook",
    "spook",
    "spook.light",
    "spook.binary_sensor",
    "orphan.switch",
    "https://bad.test",
    "../bad",
    null,
    3,
  ];
  state.titles = {
    "component.spook.title": "A friendly ghost",
    "component.other.title": "Never loaded",
  };
  await run();
  assert.deepEqual(
    state.choices.map((row) => [row.label, row.description, row.detail]),
    [
      ["A friendly ghost", "spook", "Loaded platforms · binary_sensor, light"],
      ["Prism custom", "prism_custom", undefined],
    ],
  );
  assert.equal(state.options.matchOnDescription, true);
  assert.equal(state.options.matchOnDetail, true);
  assert.match(state.options.title!, /Loaded components.*Test Home/);
  assert.match(state.options.placeHolder!, /configuration entries/);
  assert.deepEqual(state.requests, ["get_config", "frontend/get_translations"]);
  assert.deepEqual(state.opened, [
    "https://house.test/proxy/ha/config/integrations",
  ]);
});

test("cancel and missing translations are safe, malformed and unavailable lists give feedback", async () => {
  const { run, state } = host();
  state.pick = false;
  await run();
  assert.equal(state.choices[0].label, "Spook");
  state.components = [];
  await run();
  assert.match(state.messages[0], /no loaded/);
  state.components = { spook: true };
  await run();
  state.onRead = () => {
    throw new Error("private info");
  };
  await run();
  assert.equal(state.messages.length, 3);
  assert.doesNotMatch(state.messages.join(" "), /private/);
  assert.deepEqual(state.opened, []);
});

test("trust, cancellation and session changes guard every asynchronous boundary", async () => {
  const first = host();
  workspace.isTrusted = false;
  await first.run();
  workspace.isTrusted = true;
  first.disconnect();
  await first.run();
  assert.deepEqual(first.state.requests, []);
  const reading = host();
  reading.state.onRead = reading.reconnect;
  await reading.run();
  assert.deepEqual(reading.state.choices, []);
  const picking = host();
  picking.state.onPick = picking.reconnect;
  await picking.run();
  assert.deepEqual(picking.state.opened, []);
  const studio = host();
  studio.remote.home = studioHome;
  workspace.getConfiguration = () => ({
    get() {
      studio.reconnect();
      return "https://home.test/";
    },
  });
  await studio.run();
  assert.deepEqual(studio.state.opened, []);
});
