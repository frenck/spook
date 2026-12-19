import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import type { ExtensionContext } from "vscode";
import type { Remote } from "../../../src/connection/session.ts";

const api =
  "data:text/javascript," +
  encodeURIComponent(`
export const handlers=new Map(), context=new Map(), Uri={parse:value=>value};
export const commands={
  registerCommand:(id,run)=>handlers.set(id,run),
  executeCommand:(id,key,value)=>{if(id==="setContext") context.set(key,value)}
};
export const window={
  createTreeView:(name,options)=>window.view={...options,visible:true,onDidChangeVisibility(){}},
  onDidChangeActiveTextEditor(){},
};
export class EventEmitter {fire(){}}
export class DataTransferItem {}
export class ThemeIcon { constructor(id){ this.id = id } static Folder = new ThemeIcon("folder") }
export class TreeItem {constructor(label,state){this.label=label;this.state=state}}
export const TreeItemCollapsibleState={Collapsed:1,Expanded:2};
`);
const { window, handlers, context } = await import(api);
const hooks = registerHooks({
  resolve(name, ctx, next) {
    return name === "vscode"
      ? { url: api, shortCircuit: true }
      : next(name, ctx);
  },
});
const { registerExplorer } =
  await import("../../../src/editor/workspace/home-explorer.ts");
hooks.deregister();

test("filter cached roots, refresh labels, and discard late input from another home", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const update = registerExplorer(
    { subscriptions: [] } as unknown as ExtensionContext,
    () => undefined,
    async () => {},
  );
  const tree = window.view.treeDataProvider;
  const calls: string[] = [];
  const listeners = new Map<string, () => void>();
  let label = "Morning";
  const remote = {
    name: "House",
    home: "https://house.example/",
    client: {
      result: {
        capabilities: [
          "editor.ownership",
          "script.open",
          "editor.change_labels",
        ],
      },
      async request(type: string) {
        calls.push(type);
        if (type === "get_states")
          return [{ entity_id: "script.hall", state: "off" }];
        return [
          { entity_id: "script.hall", ownership: "managed", labels: [label] },
        ];
      },
      async subscribe(
        _: string,
        { event_type }: { event_type: string },
        run: () => void,
      ) {
        listeners.set(event_type, run);
        return () => {};
      },
    },
  };
  const filter = handlers.get("spook.filterExplorer");
  const clear = handlers.get("spook.clearExplorerFilter");
  update(remote as unknown as Remote);
  await setImmediate();
  const before = calls.length;
  window.showInputBox = async () => "morning";
  await filter();
  assert.equal(context.get("spook.explorerFiltered"), true);
  const [folder] = tree.getChildren();
  assert.equal((await tree.getTreeItem(folder)).state, 2);
  assert.match((await tree.getTreeItem(folder.children[0])).tooltip, /Morning/);
  clear();
  assert.equal(context.get("spook.explorerFiltered"), false);
  await filter();
  assert.equal(calls.length, before);
  await handlers.get("spook.refreshExplorer")();
  assert.match(window.view.description, /morning/);
  label = "Evening";
  listeners.get("label_registry_updated")!();
  t.mock.timers.tick(400);
  await setImmediate();
  assert.deepEqual(tree.getChildren(), []);
  assert.match(window.view.message, /No matching/);
  window.showInputBox = async () => {
    listeners.clear();
    remote.client.result.capabilities.pop();
    update({
      ...remote,
      name: "Other",
      home: "https://other.example/",
    } as unknown as Remote);
    return "stale";
  };
  await filter();
  await setImmediate();
  assert.equal(window.view.description, "Other");
  assert.equal(context.get("spook.explorerFiltered"), false);
  assert.equal(listeners.has("label_registry_updated"), false);
  assert.equal(tree.getChildren().length, 1);
});

test("category folders expose their own context and use registry icons or the folder fallback", async () => {
  const update = registerExplorer(
    { subscriptions: [] } as unknown as ExtensionContext,
    () => undefined,
    async () => {},
  );
  const tree = window.view.treeDataProvider;
  const remote = {
    name: "House",
    home: "https://house.example/",
    client: {
      result: {
        capabilities: [
          "script.open",
          "editor.change_category",
          "editor.edit_category",
        ],
      },
      async request(type: string, fields?: { scope: string }) {
        if (
          type !== "config/category_registry/list" ||
          fields?.scope !== "script"
        )
          return [];
        return [
          { category_id: "hall", name: "Hall", icon: "custom:lamp" },
          { category_id: "other", name: "Other", icon: null },
        ];
      },
      async subscribe() {
        return () => {};
      },
    },
  };
  const requests: string[][] = [];
  update(remote as unknown as Remote, async (names) => {
    requests.push([...names]);
    return new Map([["custom:lamp", "M0 0L1 1"]]);
  });
  await setImmediate();
  const [root] = tree.getChildren();
  assert.equal(
    (await tree.getTreeItem(root)).contextValue,
    "spook.scriptFolder",
  );
  const [hall, other] = tree.getChildren(root);
  const item = await tree.getTreeItem(hall);
  assert.equal(item.contextValue, "spook.scriptCategoryFolder");
  assert.equal(item.id, "script-category/hall");
  assert.ok(item.iconPath.light && item.iconPath.dark);
  assert.notEqual(item.iconPath.light, item.iconPath.dark);
  const plain = await tree.getTreeItem(other);
  assert.equal(plain.contextValue, "spook.scriptCategoryFolder");
  assert.equal(plain.iconPath.id, "folder");
  assert.deepEqual(requests, [["custom:lamp"]]);
});
