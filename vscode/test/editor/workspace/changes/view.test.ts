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

async function host() {
  const handlers = new Map();
  const calls: unknown[] = [];
  commands.registerCommand = (name: string, fn: unknown) =>
    handlers.set(name, fn);
  commands.executeCommand = (...args: unknown[]) => calls.push(args);
  const entry: LocalDraft = {
    home: "https://kitchen.example",
    ref: { kind: "script", id: "script.greet" },
    id: "digest",
    key: "private-key",
    dirty: true,
    name: "Greeting",
    hasOriginal: true,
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
    () => entry.home,
  );
  assert.equal(state.reads, 0);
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
  assert.equal(item.contextValue, "spook.changedLocal");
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
