import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test, { type TestContext } from "node:test";
import type { Disposable, ExtensionContext } from "vscode";
import manifest from "../../../../package.json" with { type: "json" };

const api =
  "data:text/javascript,export const commands={},workspace={},window={}";
const { commands, workspace, window } = await import(api);
const hooks = registerHooks({
  resolve(name, context, next) {
    return name === "vscode"
      ? { shortCircuit: true, url: api }
      : next(name, context);
  },
});
const { sidebarWelcome } =
  await import("../../../../src/editor/explore/tree/welcome.ts");
hooks.deregister();

function host(t: TestContext) {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const calls: unknown[][] = [];
  let manual!: () => Promise<void>;
  commands.registerCommand = (id: string, handler: typeof manual) => {
    assert.equal(id, "spook.showWelcome");
    manual = handler;
    return { dispose() {} };
  };
  commands.executeCommand = (...args: unknown[]) => calls.push(args);
  const state = { enabled: true, disconnected: true };
  workspace.getConfiguration = (section: string) => ({
    get(key: string) {
      assert.equal(section + "." + key, "spook.sidebar.showWelcome");
      return state.enabled;
    },
  });
  const tabs: unknown[] = [];
  window.tabGroups = { all: [{ tabs: [] }, { tabs }] };
  const subscriptions: Disposable[] = [];
  const { visible } = sidebarWelcome(
    { subscriptions } as ExtensionContext,
    () => state.disconnected,
    () => calls.push(["welcome"]),
  );
  return {
    calls,
    manual,
    state,
    tabs,
    visible,
    dispose: () => subscriptions.forEach((item) => item.dispose()),
    wait: () => t.mock.timers.tick(500),
  };
}

const walkthrough = ["welcome"];

test("reopening either sidebar offers the welcome tab again, even with clean tabs", (t) => {
  const { calls, visible, wait, tabs } = host(t);
  tabs.push({ isDirty: false });
  wait();
  visible(true);
  visible(false);
  wait();
  assert.equal(calls.length, 0);
  visible(true);
  wait();
  visible(true);
  wait();
  assert.deepEqual(calls, [walkthrough]);
  visible(false);
  visible(true, "spook");
  visible(false, "entities");
  wait();
  assert.deepEqual(calls, [walkthrough, walkthrough]);
});

test("connections, dirty editors in any group and disposal suppress automatic welcome", (t) => {
  const { calls, state, tabs, visible, wait, dispose } = host(t);
  state.disconnected = false;
  visible(true);
  wait();
  state.disconnected = true;
  visible(false);
  visible(true);
  state.disconnected = false;
  wait();
  state.disconnected = true;
  visible(false);
  visible(true);
  tabs.push({ isDirty: true });
  wait();
  tabs.pop();
  visible(false);
  visible(true);
  dispose();
  wait();
  assert.deepEqual(calls, []);
});

test("the application setting takes effect immediately and preserves manual access", async (t) => {
  const setting =
    manifest.contributes.configuration.properties["spook.sidebar.showWelcome"];
  assert.equal(setting.default, true);
  assert.equal(setting.scope, "application");
  const { calls, state, visible, wait, manual } = host(t);
  visible(true);
  state.enabled = false;
  wait();
  assert.equal(calls.length, 0);
  await manual();
  assert.deepEqual(calls, [walkthrough]);
});
