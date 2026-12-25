import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test, { type TestContext } from "node:test";

import type { ExtensionContext } from "vscode";

const api =
  "data:text/javascript," +
  encodeURIComponent(`
 export const commands={},window={},workspace={},ViewColumn={Beside:2};
`);
const { commands, window, workspace } = await import(api);
const hooks = registerHooks({
  resolve(name, ctx, next) {
    return name === "vscode"
      ? { url: api, shortCircuit: true }
      : next(name, ctx);
  },
});
const { registerAutomationSimulation } =
  await import("../../../src/editor/simulation/simulation.ts");
hooks.deregister();

const home = { home: "https://one.example/" };
const yaml =
  "triggers: [{trigger: state}]\nactions: [{delay: 30}, {delay: 60}]";

function host(t: TestContext) {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let text = yaml;
  const reads: number[] = [];
  const doc = {
    version: 1,
    uri: { path: "/private.yaml", scheme: "spook" },
    offsetAt: () => 0,
    getText() {
      reads.push(this.version);
      return text;
    },
  };
  const draft = { kind: "automation", revision: "1", home: home.home };
  const noop = { dispose() {} };
  const messages: any[] = [];
  let onMessage: (input: unknown) => void;
  let onDispose: () => void;
  let onViewState: () => void;
  const panel = {
    disposed: false,
    visible: true,
    onDidChangeViewState(cb: typeof onViewState) {
      onViewState = cb;
      return noop;
    },
    webview: {
      html: "",
      onDidReceiveMessage(cb: typeof onMessage) {
        onMessage = cb;
        return noop;
      },
      postMessage(msg: unknown) {
        messages.push(msg);
      },
    },
    onDidDispose(cb: typeof onDispose) {
      onDispose = cb;
      return noop;
    },
    dispose() {
      this.disposed = true;
      onDispose();
    },
  };
  commands.registerCommand = (name: string, cb: () => Promise<void>) => {
    commands[name] = cb;
    return noop;
  };
  workspace.isTrusted = true;
  for (const event of ["Change", "Close", "Open"])
    workspace[`onDid${event}TextDocument`] = (cb: unknown) => {
      workspace[event] = cb;
      return noop;
    };
  window.activeTextEditor = {
    document: doc,
    selection: { isEqual: () => true },
  };
  window.createWebviewPanel = () => panel;
  window.showInformationMessage = () => {};
  const changeHome = registerAutomationSimulation(
    { subscriptions: [] } as unknown as ExtensionContext,
    {
      current: () => home,
      lookup: () => draft,
      source: () => {
        throw new Error("No configuration reads expected");
      },
    } as unknown as Parameters<typeof registerAutomationSimulation>[1],
  );
  return {
    open: commands["spook.automationSimulation"],
    changeHome,
    messages,
    panel,
    doc,
    draft,
    reads,
    look(visible: boolean) {
      panel.visible = visible;
      onViewState();
    },
    last: () => messages.at(-1),
    send: (m: unknown) => onMessage(m),
    edit(next: string) {
      const change = { rangeOffset: 0, rangeLength: text.length, text: next };
      text = next;
      doc.version++;
      workspace.Change({ document: doc, contentChanges: [change] });
      t.mock.timers.tick(250);
    },
  };
}

test("a simulation rejects bad messages and an untrusted workspace cannot open it", async (t) => {
  const h = host(t);
  workspace.isTrusted = false;
  await h.open();
  assert.equal(h.panel.webview.html, "");
  workspace.isTrusted = true;
  await h.open();
  assert.match(h.panel.webview.html, /Automation simulation/);
  h.send({ event: "reload", at: -1 });
  h.send({ event: "write" });
  assert.equal(h.messages.length, 0);
  h.send({ event: "restart", at: 10 });
  assert.equal(h.messages.length, 1);
});

test("a simulation stays open on the same choice and step while somebody edits", async (t) => {
  const h = host(t);
  await h.open();
  h.send("ready");
  assert.equal(h.last().event, "restart");
  h.send({ event: "retrigger", at: 40 });
  assert.equal(h.last().elapsed, 40);

  h.edit(yaml.replace("30", "50"));
  assert.equal(h.last().event, "retrigger");
  assert.equal(h.last().elapsed, 60, "ten seconds into the second delay");
  assert.equal(h.last().note, "");

  h.edit("triggers: [");
  assert.equal(h.last().elapsed, 60, "the last version that worked");
  assert.match(h.last().note, /cannot be read/);
  h.send({ event: "retrigger", at: 20 });
  assert.equal(h.last().elapsed, 20, "and it can still be used");

  h.edit("alias: Only a name");
  assert.match(h.last().note, /cannot be simulated/);
  h.edit("");
  assert.match(h.last().note, /no longer in the text/);
  assert.equal(h.last().actions, "2");

  h.edit(yaml);
  assert.equal(h.last().note, "");
  assert.equal(h.last().elapsed, 20);
  assert.ok(!h.panel.disposed);
});

test("a hidden simulation comes back with the choice it had", async (t) => {
  const h = host(t);
  await h.open();
  h.send({ event: "reload", at: 12 });
  h.send("ready");
  assert.equal(h.last().event, "reload");
  assert.equal(h.last().elapsed, 12);
});

test("behind another tab it reads nothing, and it catches up when it is back", async (t) => {
  const h = host(t);
  await h.open();
  h.send({ event: "retrigger", at: 40 });
  // Somebody stops typing, and goes to another tab at once.
  h.look(false);
  h.reads.length = 0;
  h.edit(yaml.replace("30", "40"));
  h.edit(yaml.replace("30", "50"));
  assert.deepEqual(h.reads, []);
  assert.equal(h.messages.length, 1);

  h.look(true);
  assert.equal(h.last().elapsed, 60);
  const read = h.reads.length;
  h.send("ready");
  assert.equal(h.last().elapsed, 60);
  assert.equal(h.reads.length, read, "once is enough");
});

test("closing the file is said, and opening it again resumes", async (t) => {
  const h = host(t);
  await h.open();
  workspace.Close(h.doc);
  assert.match(h.last().note, /file is closed/);
  workspace.Open({ ...h.doc });
  t.mock.timers.tick(250);
  assert.equal(h.last().note, "");
  assert.ok(!h.panel.disposed);
});

test("a save or a lost connection leaves a simulation, another home clears it", async (t) => {
  const h = host(t);
  await h.open();
  h.draft.revision = "2";
  h.send({ event: "restart" });
  assert.equal(h.messages.length, 1);
  h.changeHome(home.home);
  assert.ok(!h.panel.disposed);
  h.changeHome("https://two.example/");
  assert.ok(h.panel.disposed);
});
