import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";
import type { TextDocument } from "vscode";
import type { Draft } from "../../../src/editor/drafts/draft.ts";

const stub =
  "data:text/javascript," +
  encodeURIComponent(`
  export const window = {}, workspace = {};
  export class TabInputText { constructor(uri) { this.uri = uri; } }
  `);
const { window, workspace, TabInputText } = await import(stub);
const hooks = registerHooks({
  resolve(name, context, next) {
    return name === "vscode"
      ? { shortCircuit: true, url: stub }
      : next(name, context);
  },
});
const { previousRevisions } =
  await import("../../../src/editor/drafts/previous.ts");
hooks.deregister();

function fixture() {
  const uri = () => ({
    scheme: "spook",
    toString: () => "spook://home/hall.yaml",
  });
  const doc = { uri: uri(), isClosed: false } as unknown as TextDocument;
  const left = { input: new TabInputText(uri()) };
  const right = { input: new TabInputText(uri()) };
  const other = { input: new TabInputText("spook://home/other.yaml") };
  let enabled = false;
  let forgotten = 0;
  let changes = 0;
  const draft = {
    forgetSuccessfulRevision() {
      forgotten++;
    },
  } as unknown as Draft;
  let change: ((event: unknown) => void) | undefined;
  let tabs: ((event: unknown) => void) | undefined;
  workspace.textDocuments = [doc];
  workspace.getConfiguration = (scope: string) => {
    assert.equal(scope, "spook");
    return {
      get(key: string, fallback: boolean) {
        assert.equal(key, "drafts.undoSave");
        assert.equal(fallback, true);
        return enabled;
      },
    };
  };
  workspace.onDidChangeConfiguration = (listener: typeof change) => {
    change = listener;
    return {
      dispose() {
        change = undefined;
      },
    };
  };
  window.tabGroups = {
    all: [{ tabs: [left, other] }, { tabs: [right] }],
    onDidChangeTabs(listener: typeof tabs) {
      tabs = listener;
      return {
        dispose() {
          tabs = undefined;
        },
      };
    },
  };
  const history = previousRevisions(
    (target) => (target.toString() === doc.uri.toString() ? draft : undefined),
    () => changes++,
  );
  return {
    history,
    doc,
    forgotten: () => forgotten,
    changes: () => changes,
    enable(value: boolean) {
      enabled = value;
      change?.({
        affectsConfiguration: (key: string) => key === "spook.drafts.undoSave",
      });
    },
    close(index: number) {
      const [closed] = window.tabGroups.all[index].tabs.splice(0, 1);
      tabs?.({ opened: [], changed: [], closed: [closed] });
    },
    assertDisposed() {
      assert.equal(change, undefined);
      assert.equal(tabs, undefined);
    },
  };
}

test("only the last split closing drops the previous revision", () => {
  const { history, doc, enable, close, forgotten } = fixture();
  assert.equal(history.keepPrevious(doc), false);
  enable(true);
  assert.equal(history.keepPrevious(doc), true);
  assert.equal(history.keepPrevious({ ...doc, isClosed: true }), false);
  close(0);
  assert.equal(history.keepPrevious(doc), true);
  assert.equal(forgotten(), 0);
  close(1);
  assert.equal(history.keepPrevious(doc), false);
  assert.equal(forgotten(), 1);
  history.dispose();
});

test("disabling history and disconnecting clear revisions in open tabs", () => {
  const { history, doc, enable, forgotten, changes, assertDisposed } =
    fixture();
  enable(true);
  assert.equal(history.keepPrevious(doc), true);
  enable(false);
  assert.equal(history.keepPrevious(doc), false);
  assert.equal(forgotten(), 1);
  assert.equal(changes(), 1);
  enable(true);
  assert.equal(history.keepPrevious(doc), true);
  history.clear();
  assert.equal(forgotten(), 2);
  history.dispose();
  assertDisposed();
  assert.equal(forgotten(), 3);
});
