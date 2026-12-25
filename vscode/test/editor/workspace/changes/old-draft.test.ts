import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test, { type TestContext } from "node:test";

import type { ExtensionContext } from "vscode";

const stub =
  "data:text/javascript," +
  encodeURIComponent(`
  export const StatusBarAlignment={Left:1};
  export const status={show(){this.visible=true},hide(){this.visible=false}};
  export const window={
    createStatusBarItem:(id)=>Object.assign(status,{id,visible:false}),
    onDidChangeActiveTextEditor(fn){this.activate=fn},
  };
  export const workspace={onDidChangeTextDocument(fn){this.typed=fn}};
`);
const { window, workspace, status } = await import(stub);
const hooks = registerHooks({
  resolve: (name, context, next) =>
    name === "vscode" ? { url: stub, shortCircuit: true } : next(name, context),
});
const { oldDraftNotice } =
  await import("../../../../src/editor/workspace/changes/old-draft.ts");
hooks.deregister();

const now = Date.parse("2026-12-23T12:00:00");
const day = 86_400_000;

function fixture(t: TestContext, fields: Record<string, unknown> = {}) {
  t.mock.timers.enable({ apis: ["Date"], now });
  const draft = {
    home: "https://home.example/",
    kind: "automation",
    ref: { kind: "automation", id: "automation.hall" },
    isNew: false,
    snapshot: {},
    conflict: false,
    unanswered: false,
    edited: now - 22 * day,
    ...fields,
  };
  const doc = {
    uri: "spook://hall",
    isDirty: false,
    getText: () => "alias: Hallway lighting",
  };
  const other = { uri: "file:///notes.txt", isDirty: false };
  const house = { remote: undefined as any };
  window.activeTextEditor = undefined;
  const files = {
    lookup: (uri: unknown) => (uri === doc.uri ? draft : undefined),
    lastEdited: () => draft.edited,
    onDraftChange: () => {},
  };
  const notice = oldDraftNotice(
    { subscriptions: [] } as unknown as ExtensionContext,
    files as never,
    () => house.remote,
  );
  function look(document?: unknown) {
    window.activeTextEditor = document && { document };
    window.activate();
  }
  return { draft, doc, other, house, notice, look };
}

const connected = { home: "https://home.example/", name: "My Home" };

test("a draft from weeks ago says so once, and what the home did since", (t) => {
  const { draft, doc, other, house, notice, look } = fixture(t);
  look(doc);
  assert.ok(status.visible);
  assert.equal(status.text, "$(history) Your draft from 3 weeks ago.");
  assert.deepEqual(status.command.arguments, [doc.uri]);
  assert.equal(status.command.command, "spook.compareDocument");

  // Only a home that is connected now can say this.
  draft.conflict = true;
  notice.refresh();
  assert.doesNotMatch(status.text, /changed/);
  house.remote = connected;
  notice.refresh();
  assert.equal(
    status.text,
    "$(history) Your draft from 3 weeks ago. Hallway lighting changed in My Home since.",
  );
  assert.match(status.accessibilityInformation.label, /Select to compare/);
  house.remote = undefined;
  notice.refresh();
  assert.doesNotMatch(status.text, /changed/);

  // A list with the focus does not end it. Another document does.
  look(undefined);
  assert.equal(status.visible, false);
  look(doc);
  assert.ok(status.visible);
  look(other);
  look(doc);
  assert.equal(status.visible, false);
});

test("editing the draft ends it", (t) => {
  const { draft, doc, look } = fixture(t);
  look(doc);
  draft.edited = now;
  workspace.typed({ document: doc });
  assert.equal(status.visible, false);
});

test("say nothing about a recent, unknown or saved draft", (t) => {
  const recent = fixture(t, { edited: now - 6 * day });
  recent.look(recent.doc);
  assert.equal(status.visible, false);
  for (const fields of [{ edited: undefined }, { snapshot: undefined }]) {
    t.mock.timers.reset();
    const { doc, look } = fixture(t, fields);
    look(doc);
    assert.equal(status.visible, false);
  }
});

test("a draft that is not in the home has nothing to compare with", (t) => {
  const { doc, look } = fixture(t, { isNew: true });
  look(doc);
  assert.equal(status.tooltip, "Your draft from 3 weeks ago.");
  assert.equal(status.command, undefined);
});
