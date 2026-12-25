import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";

import type { TextDocument } from "vscode";

import type { Draft } from "../../../src/editor/drafts/draft.ts";
import type { VersionKeeper } from "../../../src/editor/drafts/history/keeper.ts";
import type { Removal } from "../../../src/editor/drafts/manage-editor.ts";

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

function fixture(lasting = false) {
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
  const recalled: unknown[] = [];
  const draft = {
    home: "https://house.example/",
    ref: { kind: "script", id: "script.hall" },
    key: "hall",
    revision: "now",
    hasPrevious: false,
    forgetSuccessfulRevision() {
      forgotten++;
    },
    recallPrevious(previous: unknown) {
      recalled.push(previous);
      return true;
    },
  };
  const calls: string[] = [];
  let previous: { text: string; revision: string } | undefined;
  const keeper = {
    enabled: () => enabled,
    lasting,
    saved: async () => void calls.push("saved"),
    deleted: async () => void calls.push("deleted"),
    previous: async () => previous,
    changed: async () => {},
    gone: async () => {},
    drop: async () => void calls.push("drop"),
    leave: (home?: string) => void calls.push("leave " + home),
  } as unknown as VersionKeeper;
  let change: ((event: unknown) => void) | undefined;
  let tabs: ((event: unknown) => void) | undefined;
  workspace.textDocuments = [doc];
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
    (target) =>
      target.toString() === doc.uri.toString()
        ? (draft as unknown as Draft)
        : undefined,
    () => changes++,
    keeper,
  );
  return {
    history,
    doc,
    draft,
    calls,
    recalled,
    remember(version: typeof previous) {
      previous = version;
    },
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

const save = { text: "alias: Hall\n", revision: "now", config: {} };
const item = {
  home: "https://house.example/",
  ref: { kind: "script", id: "script.hall" },
  key: "hall",
} as const;

test("in memory, versions go together with the last tab of their item", () => {
  const { history, doc, enable, close, calls } = fixture();
  enable(true);
  history.saved(doc, item, save);
  assert.deepEqual(calls, ["saved"]);
  close(0);
  assert.deepEqual(calls, ["saved"]);
  close(1);
  assert.deepEqual(calls, ["saved", "drop"]);

  // Without a tab there is nobody to keep it for.
  history.saved(doc, item, save);
  assert.deepEqual(calls, ["saved", "drop"]);
  history.dispose();
});

test("on disk, versions stay after the tab closed", () => {
  const { history, doc, draft, enable, close, calls } = fixture(true);
  enable(true);
  history.saved(doc, item, save);
  close(0);
  close(1);
  history.saved(doc, item, save);
  history.deleted({
    doc,
    draft,
    name: "Hall",
    text: save.text,
  } as unknown as Removal);
  assert.deepEqual(calls, ["saved", "saved", "deleted"]);
  history.dispose();
});

test("a tab that opens again gets the version before its last save back", async () => {
  const { history, doc, draft, enable, remember, recalled, changes } =
    fixture(true);
  const previous = { text: "alias: Old\n", revision: "before" };
  remember(previous);
  await history.recall(doc);
  assert.deepEqual(recalled, []);

  enable(true);
  await history.recall(undefined);
  draft.hasPrevious = true;
  await history.recall(doc);
  assert.deepEqual(recalled, []);

  draft.hasPrevious = false;
  const before = changes();
  await history.recall(doc);
  assert.deepEqual(recalled, [previous]);
  assert.equal(changes(), before + 1);

  // Turned off while the version was read.
  const late = history.recall(doc);
  enable(false);
  await late;
  assert.equal(recalled.length, 1);
  history.dispose();
});

test("letting go of a home tells the history which one", () => {
  const { history, calls } = fixture();
  history.clear("https://house.example/");
  assert.deepEqual(calls, ["leave https://house.example/"]);
  history.dispose();
});
