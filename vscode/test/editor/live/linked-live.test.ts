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
  let written = text;
  const doc = {
    version: 1,
    uri: { scheme: "file", path: "/config/automations.yaml" },
    getText: () => written,
    offsetAt: (offset: number) => offset,
  };
  const editor = {
    document: doc,
    selection: { active: text.indexOf("Morning") },
  };
  const handlers = new Map<string, () => Promise<void>>();
  const shown: number[] = [];
  const events: string[] = [];
  let active: number | undefined;
  let remote: Remote | undefined = { home: "home", name: "Home" } as Remote;
  let linked = true;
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
    showInformationMessage() {
      assert.fail("Live checks should not ask for confirmation");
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
      if (!linked || remote?.home !== "home") return;
      return {
        current: () => true,
        sections: documentSections(doc, "automation"),
      };
    },
    (document, section) => {
      assert.equal(document, doc);
      events.push("show");
      shown.push(section.start);
      active = section.start;
    },
    (document) => {
      assert.equal(document, doc);
      events.push("clear");
      active = undefined;
    },
  );
  function select(alias: string) {
    editor.selection.active = text.indexOf(alias);
    selection({ textEditor: editor });
  }
  return {
    doc,
    events,
    select,
    shown,
    live,
    active: () => active,
    lookups: () => lookups,
    setHome(home?: string) {
      remote = home ? ({ home, name: home } as Remote) : undefined;
    },
    setLinked(value: boolean) {
      linked = value;
      live.stop();
      live.refresh();
    },
    async start() {
      live.autoStart();
      t.mock.timers.tick(250);
      await tick();
    },
    breakYaml() {
      written = text + "broken: [";
      doc.version++;
    },
    stop: () => handlers.get("spook.stopFileChecks")!(),
    async move(alias: string) {
      select(alias);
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

test("linking the active local file starts checks and unlinking clears them", async (t) => {
  const h = fixture(t);
  h.setLinked(false);
  await h.move("Morning");
  assert.deepEqual(h.shown, []);
  h.setLinked(true);
  t.mock.timers.tick(250);
  await tick();
  assert.equal(h.active(), 0);
  h.setLinked(false);
  assert.equal(h.active(), undefined);
  await h.move("Evening");
  assert.deepEqual(h.shown, [0]);
});

test("an edit invalidates an automatic lookup in progress", async (t) => {
  const h = fixture(t);
  const release = h.hold();
  await h.start();
  h.doc.version++;
  release();
  await tick();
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

test("signing out clears checks and only the linked home resumes them", async (t) => {
  const h = fixture(t);
  await h.start();
  assert.equal(h.active(), 0);
  h.setHome();
  h.live.refresh();
  t.mock.timers.tick(500);
  await tick();
  assert.equal(h.active(), undefined);
  h.setHome("other");
  await h.move("Morning");
  assert.equal(h.active(), undefined);
  h.setHome("home");
  h.live.refresh();
  t.mock.timers.tick(500);
  await tick();
  assert.equal(h.active(), 0);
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

test("unrelated project refreshes look again once and leave the marks alone", async (t) => {
  const h = fixture(t);
  await h.start();
  h.live.refresh();
  h.live.refresh();
  assert.equal(h.active(), 0);
  assert.deepEqual(h.events, ["show"]);
  t.mock.timers.tick(249);
  await tick();
  assert.equal(h.lookups(), 1);
  t.mock.timers.tick(1);
  await tick();
  assert.equal(h.lookups(), 2);
  assert.equal(h.active(), 0);
  assert.deepEqual(h.events, ["show", "show"]);
});

test("leaving a section clears checks immediately before looking up its replacement", async (t) => {
  const h = fixture(t);
  await h.start();
  h.select("Evening");
  assert.deepEqual(h.events, ["show", "clear"]);
  assert.equal(h.active(), undefined);
  assert.equal(h.lookups(), 1);
  t.mock.timers.tick(250);
  await tick();
  assert.equal(h.active(), text.indexOf("- alias: Evening"));
  assert.deepEqual(h.events, ["show", "clear", "show"]);
});

test("a slow project lookup keeps the marks until it knows better", async (t) => {
  const h = fixture(t);
  await h.start();
  const release = h.hold();
  h.live.refresh();
  t.mock.timers.tick(5000);
  await tick();
  assert.equal(h.lookups(), 2);
  assert.deepEqual(h.events, ["show"]);

  h.live.stop();
  assert.deepEqual(h.events, ["show", "clear"]);
  release();
  await tick();
  assert.equal(h.active(), undefined);
  assert.deepEqual(h.shown, [0]);
});

test("a lost connection keeps the marks until the same section is back", async (t) => {
  const h = fixture(t);
  await h.start();
  h.setHome();
  h.live.lose();
  t.mock.timers.tick(5000);
  await tick();
  assert.deepEqual(h.events, ["show"]);

  h.setHome("home");
  await h.start();
  assert.deepEqual(h.events, ["show", "show"]);
  assert.equal(h.active(), 0);
});

test("marks from before a lost connection go when their file is no longer linked", async (t) => {
  const h = fixture(t);
  await h.start();
  h.setHome();
  h.live.lose();
  h.setHome("other");
  await h.start();
  assert.deepEqual(h.events, ["show", "clear"]);
});

test("stopping the checks takes away what a lost connection left behind", async (t) => {
  const h = fixture(t);
  await h.start();
  h.setHome();
  h.live.lose();
  h.live.stop();
  assert.deepEqual(h.events, ["show", "clear"]);
});

test("one broken line leaves the marks of a file alone", async (t) => {
  const h = fixture(t);
  await h.start();
  h.breakYaml();
  h.live.refresh();
  t.mock.timers.tick(250);
  await tick();
  assert.equal(h.lookups(), 2);
  assert.deepEqual(h.events, ["show"]);
});

test("remote YAML checks follow the cursor automatically and respect Stop", async (t) => {
  const h = fixture(t);
  h.doc.uri.scheme = "spook-config";
  h.live.autoStart();
  t.mock.timers.tick(500);
  await tick();
  assert.equal(h.active(), 0);
  await h.move("Evening");
  assert.equal(h.active(), text.indexOf("- alias: Evening"));
  await h.stop();
  h.live.refresh();
  await h.move("Morning");
  assert.equal(h.active(), undefined);
});

test("remote checks wait for trust and discard late results from a previous home", async (t) => {
  const h = fixture(t);
  h.doc.uri.scheme = "spook-config";
  workspace.isTrusted = false;
  await h.move("Evening");
  assert.equal(h.lookups(), 0);
  workspace.isTrusted = true;
  const release = h.hold();
  await h.move("Morning");
  assert.equal(h.lookups(), 1);
  h.setHome("other");
  release();
  await tick();
  assert.deepEqual(h.shown, []);
});
