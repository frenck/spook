import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { setImmediate } from "node:timers/promises";

import type { ExtensionContext } from "vscode";

import type { Remote } from "../../../src/connection/session.ts";
import type { SketchReason } from "../../../src/editor/dashboards/preview.ts";
import type { HomeData } from "../../../src/editor/home/home-data.ts";
import { fakeVscode } from "../../fake-vscode.ts";
import { fakeRemote } from "../../home.ts";

const disposable = { dispose() {} };
const { window, workspace } = fakeVscode({
  window: {
    activeTextEditor: {
      document: { offsetAt: () => 0, uri: { scheme: "spook" } },
      selection: {},
    },
    createWebviewPanel() {
      return this.panel;
    },
  },
  workspace: {
    isTrusted: true,
    onDidChangeTextDocument(fn) {
      this.change = fn;
      return disposable;
    },
    onDidCloseTextDocument(fn) {
      this.close = fn;
      return disposable;
    },
    onDidOpenTextDocument(fn) {
      this.reopen = fn;
      return disposable;
    },
  },
});

const { dashboardSketch } =
  await import("../../../src/editor/dashboards/preview.ts");

type Message = {
  model?: { title: string; index: number };
  values: [string, { value: string }][];
  status: string;
  note: string;
  error?: string;
};

function preview(t: TestContext, scheme = "spook") {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  let text = "views: [{title: One, cards: [{type: tile, entity: sensor.lux}]}]";
  let remote: Remote | undefined;
  const home = (address: string) =>
    fakeRemote({ home: address, subscribe: async () => () => {} });
  const messages: Message[] = [];
  const listener = (name: string) => (fn: unknown) => {
    window[name] = fn;
    return { dispose() {} };
  };
  const panel = (window.panel = {
    visible: true,
    closed: false,
    dispose() {
      this.closed = true;
      window.disposed();
    },
    onDidChangeViewState: listener("visibility"),
    onDidDispose: listener("disposed"),
    webview: {
      html: "",
      onDidReceiveMessage: listener("receive"),
      postMessage: (data: Message) => void messages.push(data),
    },
  });
  const doc = window.activeTextEditor.document;
  doc.uri = { scheme };
  let state = "12";
  const data = {
    entities: async () => [{ id: "sensor.lux", state, unit: "lx" }],
  } as unknown as HomeData;
  const sketch = dashboardSketch(
    { subscriptions: [] } as unknown as ExtensionContext,
    () => remote,
    async () => ({
      text,
      kind: "dashboard",
      start: 0,
      current: () => true,
      data: remote && data,
    }),
  );
  return {
    panel,
    messages,
    last: () => messages.at(-1)!,
    async open(address = "https://one.example/", why?: SketchReason) {
      remote = home(address);
      sketch.show(window.activeTextEditor, why);
      window.receive("ready");
      await setImmediate();
    },
    async edit(next: string) {
      text = next;
      workspace.change({ document: doc, contentChanges: [{}] });
      t.mock.timers.tick(250);
      await setImmediate();
    },
    async select(index: number) {
      window.receive(index);
      await setImmediate();
    },
    async connect(address?: string, away?: string, reading = state) {
      state = reading;
      remote = address ? home(address) : undefined;
      sketch.changeHome(address ?? away);
      await setImmediate();
    },
  };
}

test("a typo leaves the last layout, the chosen view and its states", async (t) => {
  const h = preview(t);
  await h.open();
  const views = (...names: string[]) =>
    `views:\n${names.map((name) => `  - title: ${name}\n    cards: [{type: tile, entity: sensor.lux}]\n`).join("")}`;
  await h.edit(views("Hall", "Kitchen"));
  await h.select(1);
  assert.equal(h.last().status, "Current states · 1 of 1");

  await h.edit(views("Hall", "Kitchen") + "  - [");
  assert.equal(h.last().error, undefined);
  assert.equal(
    h.last().status,
    "Last layout that worked · Current states · 1 of 1",
  );
  assert.match(h.last().note, /Fix the dashboard YAML/);
  await h.select(0);
  await h.select(1);
  assert.equal(
    h.messages.filter((m) => m.model).at(-1)?.model?.index,
    1,
    "the tabs of the last layout still work",
  );

  await h.edit(views("Hall"));
  await h.edit(views("Attic", "Hall", "Kitchen"));
  const model = h.messages.filter((m) => m.model).at(-1)!.model!;
  assert.equal(model.index, 2, "the chosen view is found back");
  assert.equal(h.last().note, "");
  assert.doesNotMatch(h.last().status, /Last layout/);
  h.panel.dispose();
});

test("the sketch says why it is there, with a way to a browser", async (t) => {
  const h = preview(t);
  let opened = 0;
  await h.open(undefined, {
    text: "No tab <here>.",
    browser: () => void opened++,
  });
  assert.match(h.panel.webview.html, /<p>No tab &lt;here&gt;\.<\/p><button/);
  window.receive("browser");
  assert.equal(opened, 1);

  await h.open(undefined, { text: "Not connected." });
  assert.match(h.panel.webview.html, /<p>Not connected\.<\/p>/);
  assert.doesNotMatch(h.panel.webview.html, /id="browser"/);
  h.panel.dispose();
});

test("a lost connection keeps the states of a preview, with their time", async (t) => {
  const h = preview(t);
  await h.open();
  assert.deepEqual(h.last().values[0][1].value, "12 lx");
  await h.connect(undefined, "https://one.example/");
  assert.match(h.last().status, /^Disconnected · States from .*\d/);
  assert.deepEqual(h.last().values[0][1].value, "12 lx");
  assert.ok(!h.panel.closed);

  await h.connect("https://one.example/", undefined, "18");
  assert.equal(h.last().status, "Current states · 1 of 1");
  assert.deepEqual(h.last().values[0][1].value, "18 lx");
  h.panel.dispose();
});

test("signing out clears a preview at once, also when the home was offline", async (t) => {
  const home = "https://one.example/";
  const h = preview(t);
  await h.open();
  await h.connect();
  assert.ok(h.panel.closed);

  t.mock.timers.reset();
  const offline = preview(t);
  await offline.open();
  await offline.connect(undefined, home);
  assert.ok(!offline.panel.closed);
  await offline.connect();
  assert.ok(offline.panel.closed);

  // A file on this computer keeps its layout. The states go.
  t.mock.timers.reset();
  const local = preview(t, "file");
  await local.open();
  await local.connect("https://two.example/", undefined, "3");
  assert.ok(!local.panel.closed);
  assert.deepEqual(
    local.messages.filter((m) => /States from/.test(m.status)),
    [],
  );
  assert.deepEqual(local.last().values[0][1].value, "3 lx");
  local.panel.dispose();
});

test("lets go of the dashboard when its sketch closes", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let asked = 0;
  const disposed: string[] = [];
  const panel = (name: string) => ({
    dispose() {
      disposed.push(name);
      this.close();
    },
    close() {},
    onDidChangeViewState: () => disposable,
    onDidDispose(fn: () => void) {
      this.close = fn;
      return disposable;
    },
    webview: { html: "", onDidReceiveMessage: () => disposable },
  });
  const sketch = dashboardSketch(
    { subscriptions: [] } as unknown as ExtensionContext,
    () => void asked++,
    async () => undefined,
  );

  window.panel = panel("first");
  sketch.show(window.activeTextEditor);
  window.panel = panel("second");
  sketch.show(window.activeTextEditor);
  assert.deepEqual(disposed, ["first"]);

  window.panel.close();
  asked = 0;
  sketch.clear();
  sketch.changeHome();
  assert.deepEqual([disposed, asked], [["first"], 0]);
});

test("preview follows unsaved edits, scopes the feed to known IDs, and stops on hide and close", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const subscriptions: string[][] = [];
  let stops = 0;
  const remote = fakeRemote({
    async subscribe(type: string, detail: { entity_ids: string[] }) {
      assert.equal(type, "subscribe_entities");
      subscriptions.push(detail.entity_ids);
      return () => stops++;
    },
  });
  const doc = window.activeTextEditor.document;
  const messages: {
    model?: { title: string };
    values: unknown[];
    error?: string;
  }[] = [];
  const listener = (name: string) => (fn: unknown) => {
    window[name] = fn;
    return { dispose() {} };
  };
  const panel = (window.panel = {
    visible: true,
    dispose() {
      window.disposed();
    },
    onDidChangeViewState: listener("visibility"),
    onDidDispose: listener("disposed"),
    webview: {
      onDidReceiveMessage: listener("receive"),
      postMessage(data: (typeof messages)[number]) {
        messages.push(data);
      },
    },
  });
  let text =
    "title: Draft\nviews: [{cards: [{type: entities, entities: [sensor.lux, light.unknown]}]}, {cards: []}]";
  const data = {
    entities: async () => [{ id: "sensor.lux", state: "12", unit: "lx" }],
  } as unknown as HomeData;
  const sketch = dashboardSketch(
    { subscriptions: [] } as unknown as ExtensionContext,
    () => remote,
    async () => ({
      text,
      kind: "dashboard",
      start: 0,
      current: () => true,
      data,
    }),
  );
  sketch.show(window.activeTextEditor);
  window.receive("ready");
  await setImmediate();
  assert.deepEqual(subscriptions, [["sensor.lux"]]);
  assert.equal(messages.at(-1)?.values.length, 1);
  text = text.replace("Draft", "Edited");
  workspace.change({ document: doc, contentChanges: [{}] });
  t.mock.timers.tick(250);
  await setImmediate();
  assert.equal(messages.filter((m) => m.model).at(-1)?.model?.title, "Edited");
  assert.equal(subscriptions.length, 1);
  window.receive(1);
  await setImmediate();
  assert.equal(stops, 1);
  assert.equal(subscriptions.length, 1);
  window.receive(0);
  await setImmediate();
  panel.visible = false;
  window.visibility();
  assert.equal(stops, 2);
  panel.visible = true;
  window.visibility();
  await setImmediate();
  panel.dispose();
  assert.equal(stops, 3);
});
