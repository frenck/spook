import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test, { type TestContext } from "node:test";
import { setImmediate as tick } from "node:timers/promises";

import type { ExtensionContext } from "vscode";

import type { Remote } from "../../../src/connection/session.ts";

const stub =
  "data:text/javascript," +
  encodeURIComponent(`
  export const StatusBarAlignment={Left:1},ProgressLocation={Window:10};
  export const status={hide(){this.visible=false},show(){this.visible=true}};
  export const handlers=new Map(),keys=new Map(),told=[];
  export const commands={
    registerCommand:(id,run)=>handlers.set(id,run),
    executeCommand:(_,key,value)=>keys.set(key,value),
  };
  export const window={
    createStatusBarItem:(id)=>Object.assign(status,{id}),
    onDidChangeActiveTextEditor(fn){this.activate=fn},
    setStatusBarMessage:(text)=>told.push(text),
    showWarningMessage:(text)=>told.push("warning: "+text),
    withProgress(){},
    showErrorMessage:(text)=>told.push("error: "+text),
  };
`);
const { window, status, handlers, keys, told } = await import(stub);
const hooks = registerHooks({
  resolve(name, context, next) {
    return name === "vscode"
      ? { url: stub, shortCircuit: true }
      : next(name, context);
  },
});
const { registerAutomationSwitch } =
  await import("../../../src/editor/workspace/switch-automation.ts");
hooks.deregister();

const id = "automation.hall";

function fixture(t: TestContext) {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  told.length = 0;
  keys.clear();
  const calls: unknown[] = [];
  const feeds = new Set<(event: unknown) => void>();
  const home = { state: "on", answer: async () => {}, saved: false };
  const says = () => ({
    a: { [id]: { s: home.state, a: { friendly_name: "Hall" } } },
  });
  const remote = {
    home: "https://house.example/",
    address: "https://house.example/",
    client: {
      async request(type: string, fields: unknown) {
        calls.push([type, fields]);
        await home.answer();
      },
      async subscribe(
        type: string,
        fields: { entity_ids: string[] },
        listener: (event: unknown) => void,
      ) {
        assert.equal(type, "subscribe_entities");
        assert.deepEqual(fields.entity_ids, [id]);
        feeds.add(listener);
        listener(says());
        return () => feeds.delete(listener);
      },
    },
  } as unknown as Remote;
  let current: Remote | undefined = remote;
  const automation = {
    home: remote.home,
    kind: "automation",
    ref: { kind: "automation", id },
  };
  const { refresh, display } = registerAutomationSwitch(
    { subscriptions: [] } as unknown as ExtensionContext,
    () => current,
    ((uri: string) => (uri === "hall" ? automation : undefined)) as never,
    () => home.saved,
  );
  const change = (state: string) => {
    home.state = state;
    for (const feed of feeds) feed(says());
  };
  const look = (uri?: string) => {
    window.activeTextEditor = uri && { document: { uri } };
    window.activate();
  };
  const connect = (next?: Remote) => {
    current = next;
    refresh();
  };
  t.after(() => look());
  const row = { remote, ref: { kind: "automation", id } };
  const run = (on: boolean, file?: unknown) =>
    handlers.get(on ? "spook.turnOnAutomation" : "spook.turnOffAutomation")(
      file,
    );
  return { calls, home, feeds, change, look, connect, display, row, run };
}

test("say that an automation is off only after the home says so", async (t) => {
  const { calls, home, feeds, change, row, run } = fixture(t);
  let answer!: () => void;
  home.answer = () => new Promise((resolve) => (answer = resolve));
  const work = run(false, row);
  // Asking again while the home is at it does nothing.
  await run(false, row);
  assert.equal(calls.length, 1);
  assert.deepEqual(calls, [
    [
      "call_service",
      { domain: "automation", service: "turn_off", target: { entity_id: id } },
    ],
  ]);
  answer();
  await tick();
  // It took the call, but the automation is still on.
  assert.deepEqual(told, []);
  change("off");
  await work;
  assert.deepEqual(told, ["$(check) Hall is off."]);
  await tick();
  assert.equal(feeds.size, 0);
});

test("never claim or repeat a change that was not confirmed", async (t) => {
  const { calls, home, feeds, row, run } = fixture(t);
  const silent = run(false, row);
  await tick();
  t.mock.timers.tick(5000);
  await silent;
  assert.match(told.pop(), /^warning: .* did not confirm .* is off/);
  assert.equal(feeds.size, 0);

  home.answer = () => Promise.reject({ code: "disconnected" });
  await run(true, row);
  assert.match(told.pop(), /^warning: .* did not confirm .* is on/);

  home.answer = () => Promise.reject({ code: "error" });
  await run(true, row);
  assert.equal(told.pop(), `error: Home Assistant could not turn on ${id}.`);
  assert.equal(calls.length, 3);
});

test("a home that is away, and a row of another home, stay as they are", async (t) => {
  const { calls, connect, row, run } = fixture(t);
  await run(true, {
    ...row,
    remote: { ...row.remote, home: "https://other.example/" },
  });
  connect(undefined);
  await run(true, row);
  await run(true);
  assert.deepEqual(calls, []);
});

test("the editor says that its automation is off, in one place and only while it is known", async (t) => {
  const { calls, home, feeds, change, look, connect, display, row, run } =
    fixture(t);
  look("hall");
  await tick();
  assert.equal(status.visible, false);
  assert.equal(keys.get("spook.automationState"), "on");
  change("off");
  assert.equal(status.visible, true);
  assert.equal(status.command, "spook.turnOnAutomation");
  assert.match(status.accessibilityInformation.label, /off.*does not run/);
  assert.equal(keys.get("spook.automationState"), "off");

  // The message about a save already says it.
  home.saved = true;
  display();
  assert.equal(status.visible, false);
  home.saved = false;
  display();
  assert.equal(status.visible, true);

  // What it was before the connection dropped is not what it is now.
  connect(undefined);
  assert.equal(status.visible, false);
  assert.equal(keys.get("spook.automationState"), "");
  connect(row.remote);
  await tick();
  assert.equal(status.visible, true);

  const work = run(true);
  await tick();
  change("on");
  await work;
  assert.equal(calls.length, 1);
  assert.equal(status.visible, false);

  look("something else");
  await tick();
  assert.equal(feeds.size, 0);
  assert.equal(keys.get("spook.automationState"), "");
});
