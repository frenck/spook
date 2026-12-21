import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";
import { setImmediate as tick } from "node:timers/promises";
import type { LocalDraft } from "../../../../src/editor/drafts/restore.ts";

const api =
  "data:text/javascript," +
  encodeURIComponent(`
 export const commands={},window={},workspace={};
 export class EventEmitter{fire(){}}
 export class ThemeIcon{}
 export class TreeItem{constructor(label){this.label=label}}
 export const TreeItemCollapsibleState={Expanded:2};
`);
const hooks = registerHooks({
  resolve(name, context, next) {
    return name === "vscode"
      ? { url: api, shortCircuit: true }
      : next(name, context);
  },
});
const { commands, window, workspace } = await import(api);
const { registerLocalDrafts } =
  await import("../../../../src/editor/workspace/changes/view.ts");
hooks.deregister();

async function host(overrides: Partial<LocalDraft> = {}, checkError?: string) {
  const handlers = new Map();
  const calls: unknown[] = [];
  commands.registerCommand = (name: string, fn: unknown) =>
    handlers.set(name, fn);
  commands.executeCommand = (...args: unknown[]) => calls.push(args);
  const entry: LocalDraft = {
    home: "https://kitchen.example",
    ref: { kind: "script", id: "script.greet" },
    revision: "one",
    id: "digest",
    key: "private-key",
    dirty: true,
    name: "Greeting",
    hasOriginal: true,
    ...overrides,
  };
  const state = { reads: 0, opened: 0, key: entry.key };
  const doc = { uri: "spook://test", isDirty: true };
  const view: any = {
    visible: false,
    onDidChangeVisibility(fn: unknown) {
      this.visibility = fn;
    },
  };
  window.createTreeView = (_: string, config: any) => {
    view.provider = config.treeDataProvider;
    return view;
  };
  window.showTextDocument = () => {
    window.activeTextEditor = { document: doc };
    state.opened++;
  };
  workspace.onDidChangeTextDocument =
    workspace.onDidOpenTextDocument =
    workspace.onDidCloseTextDocument =
    workspace.onDidSaveTextDocument =
      () => {};
  const remote = { home: entry.home } as any;
  window.withProgress = (_: unknown, run: () => unknown) => run();
  registerLocalDrafts(
    { subscriptions: [] } as any,
    {
      onDraftChange: () => {},
      localChanges: async () => {
        state.reads++;
        return { found: [entry], unreadable: 0 };
      },
      lookup: () => ({
        home: entry.home,
        key: state.key,
        kind: entry.ref.kind,
      }),
      reopenLocal: async () => doc,
    } as any,
    () => remote,
    {
      open: async () => {
        if (checkError) throw Object.assign(new Error(), { code: checkError });
        return {
          ownership: "managed",
          config: {},
          key: entry.key,
          revision: "two",
        };
      },
    },
  );
  assert.equal(state.reads, 0);
  view.visible = true;
  view.visibility({ visible: true });
  await tick();
  const root = view.provider.getChildren()[0];
  const row = view.provider.getChildren(root)[0];
  const item = view.provider.getTreeItem(row);
  return {
    row,
    item,
    view,
    calls,
    state,
    command: (name: string, ...args: unknown[]) =>
      handlers.get("spook." + name)(...args),
  };
}

test("open, compare and discard use the selected document and existing command guards", async () => {
  const { row, item, calls, state, command } = await host();
  assert.equal(item.label, "Greeting");
  assert.equal(
    item.accessibilityInformation.label,
    "Greeting, script.greet, Unsaved changes, Script",
  );
  assert.equal(item.contextValue, "spook.changedLocal.connected");
  assert.ok(!JSON.stringify(item).includes("private-key"));
  await command("reopenLocal", ...item.command.arguments);
  await command("compareLocalDraft", row);
  await command("discardLocalDraft", row);
  assert.equal(state.opened, 3);
  assert.deepEqual(calls, [
    ["spook.compareOriginal", "spook://test"],
    ["spook.revertLocal", "spook://test"],
  ]);
});
test("announce draft identities once and keep private recovery keys out of spoken statuses", async () => {
  const dashboard = await host({
    ref: { kind: "dashboard", id: "hall-overview" },
    name: "Hall",
    dirty: false,
    hasOriginal: false,
  });
  assert.equal(
    dashboard.item.accessibilityInformation.label,
    "Hall, hall-overview, Saved locally, Dashboard, No local original",
  );
  const unnamed = await host({ name: undefined });
  assert.equal(
    unnamed.item.accessibilityInformation.label,
    "script.greet, Unsaved changes, Script",
  );
  for (const id of [
    "private-key",
    "digest",
    "!secret token",
    "https://private/",
  ]) {
    const { item } = await host({ ref: { kind: "script", id } });
    assert.equal(
      item.accessibilityInformation.label,
      "Greeting, Unsaved changes, Script",
    );
  }
});

test("ignore forged, hidden, replaced and stale selections", async () => {
  const { row, item, calls, state, view, command } = await host();
  await command("discardLocalDraft", { ...row });
  state.key = "other";
  await command("compareLocalDraft", row);
  await tick();
  state.key = row.entry.key;
  await command("reopenLocal", ...item.command.arguments);
  view.visibility({ visible: false });
  await command("discardLocalDraft", row);
  assert.equal(state.opened, 0);
  assert.deepEqual(calls, []);
});

test("an explicit check refreshes the list without opening or writing, and resolves only on request", async () => {
  const { view, state, command, calls } = await host();
  await command("checkDraftRevisions");
  await tick();
  assert.equal(state.opened, 0);
  assert.deepEqual(calls, []);
  const root = view.provider.getChildren()[0];
  const row = view.provider.getChildren(root)[0];
  const item = view.provider.getTreeItem(row);
  assert.equal(item.contextValue, "spook.changedLocal.conflict");
  assert.match(item.description, /Changed in Home Assistant/);
  assert.equal(
    view.provider.getTreeItem(root).accessibilityInformation.label,
    "kitchen.example, Connected, 1 local draft",
  );
  assert.equal(
    item.accessibilityInformation.label,
    "Greeting, script.greet, Changed in Home Assistant, Unsaved changes, Script",
  );
  await command("compareRemoteDraft", row);
  await command("resolveLocalDraft", row);
  assert.deepEqual(calls, [
    ["spook.compareDocument", "spook://test"],
    ["spook.resolveChanges", "spook://test"],
  ]);
});

test("replaced and inaccessible originals allow local duplication but no remote comparison or resolution", async () => {
  for (const accessIssue of ["replaced", "inaccessible"] as const) {
    for (const hasOriginal of [true, false]) {
      const { item, row, calls, state, command } = await host({
        accessIssue,
        hasOriginal,
      });
      assert.equal(
        item.contextValue,
        hasOriginal ? "spook.changedLocal" : "spook.recoveredLocal",
      );
      await command("compareRemoteDraft", row);
      await command("resolveLocalDraft", row);
      assert.equal(state.opened, 0);
      await command("duplicateLocalDraft", row);
      assert.deepEqual(calls, [["spook.duplicateDocument", "spook://test"]]);
    }
  }
});

test("duplicate rejects provisional drafts, forged selections and changed document keys", async () => {
  const fresh = await host({ key: "new:pending" });
  await fresh.command("duplicateLocalDraft", fresh.row);
  assert.equal(fresh.state.opened, 0);
  assert.deepEqual(fresh.calls, []);
  const { row, calls, state, command } = await host();
  await command("duplicateLocalDraft", { ...row });
  state.key = "replacement";
  await command("duplicateLocalDraft", row);
  assert.equal(state.opened, 0);
  assert.deepEqual(calls, []);
});

test("an explicit revision check never prevents duplicating an existing draft", async () => {
  for (const code of [undefined, "timeout", "not_found", "document_replaced"]) {
    const { view, command, calls } = await host({ hasOriginal: false }, code);
    await command("checkDraftRevisions");
    await tick();
    const [root] = view.provider.getChildren();
    const [row] = view.provider.getChildren(root);
    await command("duplicateLocalDraft", row);
    assert.deepEqual(calls, [["spook.duplicateDocument", "spook://test"]]);
  }
});

test("ask about the selected draft only after opening the matching local document", async () => {
  const { command, row, calls, state } = await host();
  workspace.getConfiguration = () => ({ get: () => false });
  workspace.isTrusted = false;
  await command("askAboutLocalDraft", row);
  assert.equal(state.opened, 0);
  workspace.isTrusted = true;
  await command("askAboutLocalDraft", { ...row });
  await command("askAboutLocalDraft", row);
  assert.deepEqual(calls, [["spook.askCopilot", "spook://test"]]);
});
