import assert from "node:assert/strict";
import test from "node:test";

import type {
  ExtensionContext,
  TextDocumentContentProvider,
  Uri,
} from "vscode";

import { fakeVscode } from "../../../fake-vscode.ts";

const { window, workspace, EventEmitter } = fakeVscode();

const { registerBlueprintView } =
  await import("../../../../src/editor/blueprints/preview/view.ts");

function host() {
  const changed: string[] = [];
  const opened: Uri[] = [];
  const closed = new EventEmitter();
  const edited = new EventEmitter();
  const activated = new EventEmitter();
  workspace.onDidCloseTextDocument = closed.event;
  workspace.onDidChangeTextDocument = edited.event;
  window.onDidChangeActiveTextEditor = activated.event;
  let provider!: TextDocumentContentProvider;
  workspace.registerTextDocumentContentProvider = (
    scheme: string,
    value: TextDocumentContentProvider,
  ) => {
    assert.equal(scheme, "spook-blueprint-preview");
    provider = value;
    provider.onDidChange!((uri) => changed.push(String(uri)));
    return { dispose() {} };
  };
  window.showTextDocument = async (uri: Uri, options: object) => {
    assert.deepEqual(options, {
      viewColumn: -2,
      preview: true,
      preserveFocus: true,
    });
    opened.push(uri);
  };
  const subscriptions: ExtensionContext["subscriptions"] = [];
  const view = registerBlueprintView({ subscriptions } as ExtensionContext);
  const read = (uri: Uri) =>
    provider.provideTextDocumentContent(uri, {
      isCancellationRequested: false,
      onCancellationRequested: new EventEmitter().event,
    });
  const dispose = () => subscriptions.forEach((item) => item.dispose());
  return { view, read, opened, changed, edited, activated, closed, dispose };
}

test("each inspection has an opaque YAML address and expires on close", async () => {
  const { view, read, opened, closed } = host();
  await view.show("alias: private", () => true);
  await view.show("alias: another", () => true);
  const [first, second] = opened;
  assert.equal(first.scheme, "spook-blueprint-preview");
  assert.equal(first.path, "/Blueprint (Inspection only).yaml");
  assert.doesNotMatch(String(first), /private/);
  assert.notEqual(first.authority, second.authority);
  assert.equal(read(first), "alias: private");
  closed.fire({ uri: first });
  assert.equal(read(first), "");
  assert.equal(read(second), "alias: another");
});

test("source edits, closure and editor changes invalidate only stale results", async () => {
  const { view, read, opened, changed, edited, activated, closed } = host();
  await view.show("keep", () => true);
  for (const event of [edited, activated, closed]) {
    let current = true;
    await view.show("stale", () => current);
    const uri = opened.at(-1)!;
    current = false;
    assert.equal(read(uri), "");
    event.fire({ uri: "file:///source.yaml" });
    assert.equal(read(uri), "");
  }
  assert.deepEqual(changed, opened.slice(1).map(String));
  assert.equal(read(opened[0]), "keep");
});

test("checks freshness before opening and again after the editor opens", async () => {
  const { view, read, opened, changed } = host();
  let current = false;
  await view.show("stale", () => current);
  assert.equal(opened.length, 0);
  current = true;
  const opening = view.show("late", () => current);
  current = false;
  await opening;
  assert.equal(read(opened[0]), "");
  assert.deepEqual(changed, [String(opened[0])]);
});

test("clearing during open and disposing blank the editor", async () => {
  const { view, read, opened, changed, dispose } = host();
  const opening = view.show("first", () => true);
  view.clear();
  changed.length = 0;
  await opening;
  assert.equal(read(opened[0]), "");
  assert.deepEqual(changed, [String(opened[0])]);
  await view.show("another home", () => true);
  dispose();
  assert.equal(read(opened[1]), "");
  await view.show("late", () => true);
  assert.equal(opened.length, 2);
});

test("evicts the oldest inspection and drops failed opens", async () => {
  const { view, read, opened, changed } = host();
  for (let i = 0; i < 9; i++) await view.show(String(i), () => true);
  assert.equal(read(opened[0]), "");
  assert.equal(read(opened[1]), "1");
  assert.deepEqual(changed, [String(opened[0])]);
  window.showTextDocument = async (uri: Uri) => {
    opened.push(uri);
    throw Error("cannot open");
  };
  await assert.rejects(
    view.show("failure", () => true),
    /cannot open/,
  );
  assert.equal(read(opened.at(-1)!), "");
});
