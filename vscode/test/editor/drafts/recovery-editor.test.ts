import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";
import type { QuickPickItem, TextDocument } from "vscode";
import type { DraftFiles } from "../../../src/editor/workspace/draft-files.ts";
import { Draft } from "../../../src/editor/drafts/draft.ts";
const stub =
  "data:text/javascript," +
  encodeURIComponent(`
  export const commands={},Range={},window={},workspace={},WorkspaceEdit={};
  export class TabInputText {constructor(uri){this.uri=uri}}
  export class TabInputTextDiff {constructor(modified){this.modified=modified}}
  `);
const { window, workspace, TabInputText, TabInputTextDiff } = await import(
  stub
);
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
    recovery: draftRecovery(files, () => {}),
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

test("a failed local save or edit during save prevents closing the tab", async () => {
  for (const success of [true, false]) {
    const { doc, draft, recovery, calls } = fixture();
    Object.assign(doc, {
      isDirty: true,
      async save() {
        Object.assign(doc, { isDirty: false, version: success ? 2 : 1 });
        return success;
      },
    });
    await recovery.revertLocal(doc, draft);
    assert.deepEqual(calls, []);
  }
});
