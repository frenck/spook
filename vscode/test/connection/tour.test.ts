import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test, { type TestContext } from "node:test";

import type { ExtensionContext, TextDocument } from "vscode";

type Listener = (value: unknown) => unknown;
const editor = {
  activeTextEditor: undefined as { document: Doc } | undefined,
  listeners: {} as Record<string, Listener>,
  done: [] as unknown[],
};
type Doc = { uri: { scheme: string }; isDirty: boolean };
(globalThis as Record<string, unknown>).__tourEditor = editor;

const hooks = registerHooks({
  resolve(specifier, context, next) {
    return specifier === "vscode"
      ? {
          shortCircuit: true,
          url:
            "data:text/javascript," +
            encodeURIComponent(`
              const editor = globalThis.__tourEditor;
              const on = (name) => (listener) => {
                editor.listeners[name] = listener;
                return { dispose() {} };
              };
              export const window = {
                get activeTextEditor() { return editor.activeTextEditor; },
                onDidChangeActiveTextEditor: on("active"),
              };
              export const workspace = {
                onDidChangeTextDocument: on("change"),
                onDidSaveTextDocument: on("save"),
              };
              export const commands = {
                executeCommand: (_, key, value) => editor.done.push([key, value]),
              };
            `),
        }
      : next(specifier, context);
  },
});
const { followTour } = await import("../../src/connection/tour.ts");
hooks.deregister();

const opened = ["spook.tour.opened", true];
const changed = ["spook.tour.changed", true];
const saved = ["spook.tour.saved", true];

function setup(t: TestContext, known: (doc: TextDocument) => boolean) {
  editor.activeTextEditor = undefined;
  editor.done = [];
  const check = t.mock.fn(async (doc: TextDocument) => known(doc));
  const tour = followTour(
    { subscriptions: [] } as unknown as ExtensionContext,
    check,
  );
  return {
    tour,
    check,
    show: (document: Doc) => editor.listeners.active({ document }),
    change: (document: Doc) => editor.listeners.change({ document }),
    save: (document: Doc) => editor.listeners.save(document),
  };
}

test("a file is opened, changed and saved, each once", async (t) => {
  const { show, change, save } = setup(t, () => true);
  const file = { uri: { scheme: "spook-config" }, isDirty: false };

  await show(file);
  assert.deepEqual(editor.done, [opened]);

  // Saving without an edit writes nothing new, and a newer version from the
  // home is not an edit either.
  save(file);
  change(file);
  assert.deepEqual(editor.done, [opened]);

  file.isDirty = true;
  change(file);
  change(file);
  assert.deepEqual(editor.done, [opened, changed]);

  file.isDirty = false;
  save(file);
  save(file);
  assert.deepEqual(editor.done, [opened, changed, saved]);
});

test("a draft is only saved once Home Assistant has it", async (t) => {
  const { tour, show, change, save } = setup(t, () => true);
  const draft = { uri: { scheme: "spook" }, isDirty: true };

  await show(draft);
  change(draft);
  draft.isDirty = false;
  save(draft);
  assert.deepEqual(editor.done, [opened, changed]);

  tour.published();
  assert.deepEqual(editor.done, [opened, changed, saved]);
});

test("other files finish nothing, and typing in them checks nothing", async (t) => {
  const { show, change, save, check } = setup(t, () => false);
  const file = { uri: { scheme: "file" }, isDirty: true };

  await show(file);
  change(file);
  change(file);
  save(file);
  assert.deepEqual(editor.done, []);
  assert.equal(check.mock.callCount(), 1);
});

test("practice is not part of the tour", async (t) => {
  const { show, change, save, check } = setup(t, () => true);
  const practice = { uri: { scheme: "spook-practice" }, isDirty: true };

  await show(practice);
  change(practice);
  save(practice);
  assert.deepEqual(editor.done, []);
  assert.equal(check.mock.callCount(), 0);
});
