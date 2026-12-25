import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";

import type { QuickPickItem, TextDocument } from "vscode";

import { Draft } from "../../../src/editor/drafts/draft.ts";
import type { DraftFiles } from "../../../src/editor/workspace/draft-files.ts";
import { noSummary } from "../summary/none.ts";
const stub =
  "data:text/javascript," +
  encodeURIComponent(`
  export class Range {constructor(...at){this.at=at}}
  export const commands={},window={},workspace={},WorkspaceEdit={};
  export class TabInputText {constructor(uri){this.uri=uri}}
  export class TabInputTextDiff {constructor(modified){this.modified=modified}}
  `);
const { commands, window, workspace, Range, TabInputText, TabInputTextDiff } =
  await import(stub);
const hooks = registerHooks({
  resolve(name, ctx, next) {
    return name === "vscode"
      ? { url: stub, shortCircuit: true }
      : next(name, ctx);
  },
});
const { draftRecovery } =
  await import("../../../src/editor/drafts/recovery-editor.ts");
hooks.deregister();

const recoveryOf = (files: DraftFiles) =>
  draftRecovery(
    files,
    () => {},
    noSummary,
    () => undefined,
  );

function fixture() {
  const home = "https://one.example/";
  const ref = { kind: "script", id: "Welcome lights" } as const;
  const key = "new:private";
  const draft = new Draft(home, ref, {
    key,
    snapshot: { text: "alias: Hallway", revision: "creating" },
  });
  const doc = {
    uri: { toString: () => "spook://new-tab/script.yaml" },
    version: 1,
    isDirty: false,
    getText: () => "alias: Hallway",
  } as unknown as TextDocument;
  workspace.textDocuments = [doc];
  const first = { input: new TabInputText(doc.uri) };
  const second = { input: new TabInputText(doc.uri) };
  const diff = { input: new TabInputTextDiff(doc.uri) };
  const other = { input: new TabInputText("spook://different/script.yaml") };
  const calls: string[] = [];
  let active: Draft | undefined = draft;
  window.tabGroups = {
    all: [{ tabs: [first, other] }, { tabs: [second, diff] }],
    async close(tabs: unknown[], preserveFocus: boolean) {
      assert.deepEqual(tabs, [first, second, diff]);
      assert.equal(preserveFocus, true);
      calls.push("close");
      active = undefined;
      Object.assign(doc, { isClosed: true });
      return true;
    },
  };
  window.showWarningMessage = async () => "Discard";
  const discarded: Draft[] = [];
  const files = {
    lookup: () => active,
    localChanges: async () => ({
      unreadable: 0,
      found: [{ key, home, ref, dirty: true, creationPending: true }],
    }),
    discard: async (_: unknown, item: Draft) => {
      calls.push("discard");
      discarded.push(item);
    },
  } as unknown as DraftFiles;
  return {
    draft,
    doc,
    discarded,
    calls,
    replace() {
      active = new Draft(home, ref, {
        key,
        snapshot: { text: "changed", revision: "" },
      });
    },
    recovery: recoveryOf(files),
  };
}

test("open drafts use their edited alias and closed drafts use the blueprint name", async () => {
  const { recovery } = fixture();
  const labels: string[] = [];
  window.showQuickPick = ([item]: QuickPickItem[]) => {
    labels.push(item.label);
    assert.match(item.detail!, /New script.*Creation unconfirmed/);
    assert.doesNotMatch(
      [item.label, item.detail, item.description].join(" "),
      /new:private/,
    );
  };
  await recovery.pick();
  workspace.textDocuments = [];
  await recovery.pick();
  assert.deepEqual(labels, ["Hallway", "Welcome lights"]);
});

test("a new dashboard goes by the title that somebody typed", async () => {
  const home = "https://one.example/";
  const ref = { kind: "dashboard", id: "Hall" } as const;
  const key = "new:private";
  // With an anchor in it, there is no title in the list of drafts.
  const text = "title: Upstairs\nviews: &views []\n";
  const draft = new Draft(home, ref, { key, snapshot: { text, revision: "" } });
  workspace.textDocuments = [{ uri: "spook://new", getText: () => text }];
  const recovery = recoveryOf({
    lookup: () => draft,
    localChanges: async () => ({
      unreadable: 0,
      found: [{ key, home, ref, dirty: true }],
    }),
  } as unknown as DraftFiles);
  let label: string | undefined;
  window.showQuickPick = ([item]: QuickPickItem[]) => void (label = item.label);
  await recovery.pick();
  assert.equal(label, "Upstairs");
});

test("one discard prompt explains unconfirmed creation and never discards on cancellation", async () => {
  const { recovery, draft, doc, discarded } = fixture();
  const prompts: string[] = [];
  for (const answer of [undefined, "Discard"]) {
    window.showWarningMessage = (_: string, options: { detail: string }) => {
      prompts.push(options.detail);
      return answer;
    };
    await recovery.revertLocal(doc, draft);
  }
  assert.equal(prompts.length, 2);
  assert.match(prompts[0], /Check one\.example/);
  assert.deepEqual(discarded, [draft]);
});

test("stage dirty edits locally, close all matching tabs, then discard", async () => {
  const { doc, draft, recovery, calls } = fixture();
  Object.assign(doc, {
    isDirty: true,
    async save() {
      calls.push("save");
      Object.assign(doc, { isDirty: false });
      return true;
    },
  });
  await recovery.revertLocal(doc, draft);
  assert.deepEqual(calls, ["save", "close", "discard"]);
});

test("cancelled or failed tab closes leave the draft recoverable", async () => {
  for (const reason of [
    "cancel",
    "missing",
    "failed",
    "edited",
    "written",
    "reopened",
  ]) {
    const { doc, draft, recovery, discarded, replace } = fixture();
    if (reason === "missing") window.tabGroups.all = [];
    window.tabGroups.close = async () => {
      if (reason === "failed") throw new Error("Cannot close tab");
      if (reason === "written") draft.text = "alias: Newer";
      if (reason === "edited") Object.assign(doc, { version: 2 });
      if (reason === "reopened") replace();
      return reason !== "cancel";
    };
    const result = recovery.revertLocal(doc, draft);
    if (reason === "failed") await assert.rejects(result, /Cannot close tab/);
    else await result;
    assert.deepEqual(discarded, [], reason);
  }
});

test("a failed local save or edit during save prevents closing the tab", async (context) => {
  context.mock.timers.enable({ apis: ["setTimeout"] });
  const never = () => ({ dispose() {} });
  workspace.onDidSaveTextDocument = never;
  workspace.onDidCloseTextDocument = never;

  for (const success of [true, false]) {
    const { doc, draft, recovery, calls } = fixture();
    Object.assign(doc, {
      isDirty: true,
      async save() {
        Object.assign(doc, { isDirty: !success, version: success ? 2 : 1 });
        return success;
      },
    });
    const reverting = recovery.revertLocal(doc, draft);
    await new Promise((resolve) => setImmediate(resolve));
    context.mock.timers.tick(5000);
    await reverting;
    assert.deepEqual(calls, []);
  }
});

function missingRecovery(
  choices: (string | undefined)[],
  removed = true,
  otherUnreadable = 0,
) {
  workspace.textDocuments = [];
  const home = "https://one.example/";
  const entry = {
    home,
    key: "new:private",
    id: "opaque",
    ref: { kind: "script", id: "new:private" },
    dirty: false,
  };
  const calls: string[] = [];
  const files = {
    async localChanges(_: unknown, scope: string, missing: unknown[]) {
      assert.equal(scope, home);
      calls.push("read");
      if (calls.length === 1) {
        missing.push(entry);
        return { found: [], unreadable: 1 + otherUnreadable };
      }
      return { found: [entry], unreadable: 0 };
    },
    async reopenLocal(item: unknown) {
      assert.equal(item, entry);
      calls.push("reopen");
      return "document";
    },
    async forgetMissing(item: unknown) {
      assert.equal(item, entry);
      calls.push("forget");
      return removed;
    },
  } as unknown as DraftFiles;
  window.showQuickPick = (
    [item]: QuickPickItem[],
    options: { title: string },
  ) => {
    assert.equal(options.title, "Local Drafts · one.example");
    assert.equal(item.label, "New script");
    if (calls.filter((value) => value === "read").length === 1) {
      assert.match(item.detail!, /Missing recovery copy/);
      assert.doesNotMatch(item.detail!, /Kept as a draft/);
    } else assert.match(item.detail!, /Kept as a draft/);
    return item;
  };
  window.showWarningMessage = (
    message: string,
    options?: { modal: boolean; detail: string },
    ...actions: { title: string; isCloseAffordance?: boolean }[]
  ) => {
    if (!options) {
      calls.push(message);
      return;
    }
    assert.ok(options.modal);
    assert.deepEqual(
      actions.map((a) => a.title),
      ["Retry", "Forget Recovery Entry", "Close"],
    );
    // VS Code adds Cancel itself, unless one of the buttons closes the dialog.
    assert.equal(actions.at(-1)!.isCloseAffordance, true);
    assert.match(message, /New script.*one\.example/);
    assert.doesNotMatch(message + options.detail, /private|opaque/);
    assert.match(options.detail, /unconfirmed/);
    assert.match(options.detail, /Nothing changes in Home Assistant/);
    const choice = choices.shift();
    return actions.find((a) => a.title === choice);
  };
  window.showTextDocument = (doc: string) => calls.push(doc);
  return { calls, pick: () => recoveryOf(files).pick(home) };
}

test("retry a missing recovery entry in the same home and open the restored copy", async () => {
  const h = missingRecovery(["Retry"]);
  await h.pick();
  assert.deepEqual(h.calls, ["read", "read", "reopen", "document"]);
});

test("only explicit confirmation forgets a missing recovery entry", async () => {
  for (const choice of [undefined, "Close", "Forget Recovery Entry"]) {
    const h = missingRecovery([choice]);
    await h.pick();
    assert.deepEqual(
      h.calls,
      choice === "Forget Recovery Entry" ? ["read", "forget"] : ["read"],
    );
  }
});

test("warn about other unreadable copies and a changed entry without reopening it", async () => {
  const h = missingRecovery(["Forget Recovery Entry"], false, 1);
  await h.pick();
  assert.equal(h.calls.length, 4);
  assert.match(h.calls[1], /left untouched/);
  assert.equal(h.calls[2], "forget");
  assert.match(h.calls[3], /entry changed/);
});

test("missing drafts keep tree home numbers in the picker and confirmation", async () => {
  const entry = (path: string) => ({
    home: "https://one.example/private/" + path,
    key: "shared",
    ref: { kind: "script", id: "shared" },
  });
  const files = {
    async localChanges(_: unknown, scope: unknown, missing: unknown[]) {
      assert.equal(scope, undefined);
      missing.push(entry("a"), entry("c"));
      return { found: [entry("c"), entry("b")], unreadable: 2 };
    },
  } as unknown as DraftFiles;
  window.showQuickPick = (items: QuickPickItem[]) => {
    assert.deepEqual(
      items.map((item) => item.description),
      ["one.example (2)", "one.example", "one.example (3)", "one.example (2)"],
    );
    return items[2];
  };
  const prompts: string[] = [];
  window.showWarningMessage = (message: string) => {
    prompts.push(message);
  };
  await recoveryOf(files).pick();
  assert.deepEqual(prompts, [
    "Missing recovery copy for “shared” on one.example (3).",
  ]);
});

test("original comparison and revert show only the home host", async () => {
  const { doc } = fixture();
  const draft = new Draft(
    "https://one.example/private/",
    { kind: "script", id: "shared" },
    {
      key: "shared",
      snapshot: {
        text: "alias: Hallway",
        base: "alias: Before",
        revision: "1",
      },
    },
  );
  const files = { originalComparison: () => doc.uri } as unknown as DraftFiles;
  const recovery = recoveryOf(files);
  const visible: string[] = [];
  commands.executeCommand = (
    _: string,
    left: unknown,
    right: unknown,
    title: string,
    options: unknown,
  ) => {
    assert.equal(left, right);
    // The summary is above the first line.
    assert.deepEqual(options, { selection: new Range(0, 0, 0, 0) });
    visible.push(title);
  };
  window.showWarningMessage = (_: string, options: { detail: string }) => {
    visible.push(options.detail);
  };
  await recovery.compareOriginal(doc, draft);
  await recovery.revertLocal(doc, draft);
  assert.deepEqual(visible, [
    "shared · one.example · Original ↔ Draft",
    "Restore the original text from one.example. Home Assistant will not be changed.",
  ]);
});

test("the picker says when a draft was edited, and only when that is known", async () => {
  const now = Date.now();
  const entry = {
    home: "https://one.example/",
    ref: { kind: "script", id: "script.hall" },
    dirty: false,
    name: "Hall",
  };
  const files = {
    lookup: () => undefined,
    localChanges: async () => ({
      unreadable: 0,
      found: [
        { ...entry, id: "a", key: "a", edited: now - 22 * 86_400_000 },
        { ...entry, id: "b", key: "b" },
      ],
    }),
  } as unknown as DraftFiles;
  let details: (string | undefined)[] = [];
  window.showQuickPick = (items: QuickPickItem[]) => {
    details = items.map((item) => item.detail);
  };
  await recoveryOf(files).pick();
  assert.deepEqual(details, [
    "script · script.hall · Kept as a draft · 3 weeks ago",
    "script · script.hall · Kept as a draft",
  ]);
});
