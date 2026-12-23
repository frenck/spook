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
  const state = {
    reads: 0,
    opened: 0,
    key: entry.key,
    previews: [] as boolean[],
    found: [entry],
    unreadable: 0,
  };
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
  window.activeTextEditor = undefined;
  window.showTextDocument = (_: unknown, options: { preview: boolean }) => {
    state.previews.push(options.preview);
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
        return { found: state.found, unreadable: state.unreadable };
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
  await tick();
  assert.deepEqual(view.badge, {
    value: 1,
    tooltip: "1 draft is not in Home Assistant yet",
  });
  assert.equal(state.reads, 1);
  assert.ok(!("message" in view), "A hidden list has nobody to talk to");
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
    ["spook.compareDocument", "spook://test"],
    ["spook.revertLocal", "spook://test"],
  ]);
});
test("the badge counts the drafts while the view is hidden", async () => {
  const { view, state, command } = await host();
  const [entry] = state.found;
  view.visible = false;
  view.visibility({ visible: false });
  state.found = [entry, { ...entry, id: "other", key: "other" }];
  await command("refreshLocalChanges");
  await tick();
  assert.deepEqual(view.badge, {
    value: 2,
    tooltip: "2 drafts are not in Home Assistant yet",
  });
  // Nobody knows how many there are when the drafts could not be read.
  state.found = [];
  state.unreadable = 2;
  await command("refreshLocalChanges");
  await tick();
  assert.equal(view.badge.value, 2);
  state.unreadable = 0;
  await command("refreshLocalChanges");
  await tick();
  assert.equal(view.badge, undefined);
});

test("looking at a draft opens a preview, and selecting it again keeps the tab", async () => {
  const { row, item, state, command } = await host();
  const [handle] = item.command.arguments;
  await command("reopenLocal", handle);
  await command("reopenLocal", handle);
  await command("compareLocalDraft", row);
  assert.deepEqual(state.previews, [true, false, false]);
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
    "Hall, hall-overview, Kept as a draft, Dashboard, No local original",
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

test("ignore forged and replaced selections, and drafts that are gone", async () => {
  const { row, item, calls, state, command } = await host();
  await command("discardLocalDraft", { ...row });
  state.key = "other";
  await command("compareLocalDraft", row);
  await tick();
  state.key = row.entry.key;
  state.found = [];
  await command("refreshLocalChanges");
  await tick();
  await command("compareLocalDraft", row);
  await command("reopenLocal", ...item.command.arguments);
  assert.equal(state.opened, 0);
  assert.deepEqual(calls, []);
});

test("a selection still counts when the list was made again in the meantime", async () => {
  const { row, item, calls, state, command } = await host();
  state.found = [{ ...row.entry }];
  await command("refreshLocalChanges");
  await tick();
  await command("compareLocalDraft", row);
  await command("reopenLocal", ...item.command.arguments);
  assert.equal(state.opened, 2);
  assert.deepEqual(calls, [["spook.compareDocument", "spook://test"]]);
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
  await command("compareLocalDraft", row);
  await command("resolveLocalDraft", row);
  assert.deepEqual(calls, [
    ["spook.compareDocument", "spook://test"],
    ["spook.resolveChanges", "spook://test"],
  ]);
});

test("replaced and inaccessible originals allow local comparison and duplication but no resolution", async () => {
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
      await command("resolveLocalDraft", row);
      assert.equal(state.opened, 0);
      await command("compareLocalDraft", row);
      await command("duplicateLocalDraft", row);
      assert.deepEqual(calls, [
        ["spook.compareDocument", "spook://test"],
        ["spook.duplicateDocument", "spook://test"],
      ]);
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
