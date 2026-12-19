import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test, { type TestContext } from "node:test";
import { setImmediate as tick } from "node:timers/promises";
import type { ExtensionContext } from "vscode";
import type { Remote } from "../../../src/connection/session.ts";
import { documentSections } from "../../../src/editor/configuration/sections.ts";

const api =
  "data:text/javascript," +
  encodeURIComponent(`
  export const commands = {}, workspace = {}, window = {};
`);
const { commands, workspace, window } = await import(api);
const hooks = registerHooks({
  resolve(name, context, next) {
    return name === "vscode"
      ? { shortCircuit: true, url: api }
      : next(name, context);
  },
});
const { registerLinkedLive } =
  await import("../../../src/editor/live/linked-live.ts");
hooks.deregister();

const text = `- alias: Morning
  triggers:
    - trigger: time_pattern
      minutes: "/15"
  actions: []
- alias: Evening
  triggers:
    - trigger: sun
      event: sunset
  actions: []
`;

function fixture(t: TestContext) {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let lookups = 0;
  const doc = {
    version: 1,
    uri: { scheme: "file", path: "/config/automations.yaml" },
    getText: () => text,
    offsetAt: (offset: number) => offset,
  };
  const editor = {
    document: doc,
    selection: { active: text.indexOf("Morning") },
  };
  const handlers = new Map<string, () => Promise<void>>();
  const shown: number[] = [];
  let active: number | undefined;
  let remote: Remote | undefined = { home: "home", name: "Home" } as Remote;
  let confirm!: (choice: string) => void;
  let selection!: (event: { textEditor: typeof editor }) => void;
  let pending: Promise<void> | undefined;
  const idle = () => ({ dispose() {} });
  Object.assign(commands, {
    registerCommand: (key: string, handler: () => Promise<void>) =>
      handlers.set(key, handler),
    executeCommand: async () => {},
  });
  Object.assign(window, {
    activeTextEditor: editor,
    visibleTextEditors: [editor],
    onDidChangeActiveTextEditor: idle,
    onDidChangeVisibleTextEditors: idle,
    onDidChangeTextEditorSelection(listener: typeof selection) {
      selection = listener;
      return idle();
    },
    showInformationMessage(
      _message: string,
      options: { modal: boolean },
      action: string,
    ) {
      assert.equal(options.modal, true);
      assert.equal(action, "Start Live Checks");
      return new Promise<string>((resolve) => {
        confirm = resolve;
      });
    },
  });
  Object.assign(workspace, {
    isTrusted: true,
    onDidCloseTextDocument: idle,
    getConfiguration: () => ({ get: () => "all" }),
  });
  const live = registerLinkedLive(
    { subscriptions: [] } as unknown as ExtensionContext,
    () => remote,
    async (document) => {
      assert.equal(document, doc);
      lookups++;
      await pending;
      return {
        current: () => true,
        sections: documentSections(doc, "automation"),
      };
    },
    (document, section) => {
      assert.equal(document, doc);
      shown.push(section.start);
      active = section.start;
    },
    (document) => {
      assert.equal(document, doc);
      active = undefined;
    },
  );
  return {
    doc,
    shown,
    live,
    active: () => active,
    lookups: () => lookups,
    setHome(home?: string) {
      remote = home ? ({ home, name: home } as Remote) : undefined;
    },
    async start(duringConfirmation?: () => void) {
      const started = handlers.get("spook.startFileChecks")!();
      await tick();
      duringConfirmation?.();
      confirm("Start Live Checks");
      await started;
      await tick();
    },
    stop: () => handlers.get("spook.stopFileChecks")!(),
    async move(alias: string) {
      editor.selection.active = text.indexOf(alias);
      selection({ textEditor: editor });
      t.mock.timers.tick(500);
      await tick();
    },
    hold() {
      let release!: () => void;
      pending = new Promise<void>((resolve) => {
        release = resolve;
      });
      return release;
    },
  };
}

test("confirmation cannot start checks after switching homes", async (t) => {
  const h = fixture(t);
  await h.start(() => h.setHome("other"));
  assert.deepEqual(h.shown, []);
});

test("confirmation cannot authorize an edit made while the dialog was open", async (t) => {
  const h = fixture(t);
  await h.start(() => h.doc.version++);
  assert.deepEqual(h.shown, []);
});

test("selection follows just the active automation until stopped", async (t) => {
  const h = fixture(t);
  await h.start();
  assert.equal(h.active(), 0);
  await h.move("Evening");
  assert.equal(h.active(), text.indexOf("- alias: Evening"));
  await h.stop();
  assert.equal(h.active(), undefined);
  await h.move("Morning");
  assert.equal(h.active(), undefined);
});

test("disconnect clears checks and reconnecting does not renew consent", async (t) => {
  const h = fixture(t);
  await h.start();
  assert.equal(h.active(), 0);
  h.setHome();
  h.live.refresh();
  t.mock.timers.tick(500);
  await tick();
  assert.equal(h.active(), undefined);
  h.setHome("home");
  h.live.refresh();
  t.mock.timers.tick(500);
  await tick();
  assert.equal(h.active(), undefined);
});

test("a late section lookup cannot restart stopped checks", async (t) => {
  const h = fixture(t);
  await h.start();
  assert.equal(h.active(), 0);
  const release = h.hold();
  await h.move("Evening");
  assert.equal(h.lookups(), 2);
  h.live.stop();
  release();
  await tick();
  assert.equal(h.active(), undefined);
  assert.ok(!h.shown.includes(text.indexOf("- alias: Evening")));
});
