import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import type { ExtensionContext } from "vscode";
import type { Remote } from "../../../src/connection/session.ts";
import { recentDocuments } from "../../../src/editor/workspace/recent.ts";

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

function explorer() {
  const values = new Map<string, unknown>();
  const extension = {
    subscriptions: [],
    globalState: {
      get: (key: string) => values.get(key),
      async update(key: string, value: unknown) {
        values.set(key, value);
      },
    },
  } as unknown as ExtensionContext;
  const recent = recentDocuments(extension);
  const update = registerExplorer(
    extension,
    () => undefined,
    async () => {},
    recent,
  );
  return { update, recent, tree: window.view.treeDataProvider };
}

test("filter cached roots, refresh labels, and discard late input from another home", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { update, tree } = explorer();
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
  const { update, tree } = explorer();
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

function scripts() {
  const calls: string[] = [];
  const remote = {
    name: "House",
    home: "https://house.example/",
    client: {
      result: { capabilities: ["script.open"] },
      async request(type: string) {
        calls.push(type);
        return [
          { entity_id: "script.hall", state: "off" },
          { entity_id: "script.kitchen", state: "off" },
        ];
      },
      async subscribe() {
        return () => {};
      },
    },
  } as unknown as Remote;
  return { remote, calls };
}

test("pins use distinct tree nodes with the same open command and filter without reloading", async () => {
  const { update, recent, tree } = explorer();
  const { remote, calls } = scripts();
  update(remote);
  await setImmediate();
  const [folder] = tree.getChildren();
  const [file] = tree.getChildren(folder);
  assert.equal(file.ref.id, "script.hall");
  await handlers.get("spook.pinDocument")(file);
  assert.deepEqual(recent.pins(remote.home), [file.ref]);
  const [group, root] = tree.getChildren();
  assert.equal((await tree.getTreeItem(group)).label, "Pinned");
  const [pin] = tree.getChildren(group);
  assert.notEqual(pin, file);
  assert.equal(tree.getParent(pin), group);
  assert.equal(tree.getParent(file), root);
  const original = await tree.getTreeItem(file);
  const shortcut = await tree.getTreeItem(pin);
  assert.notEqual(shortcut.id, original.id);
  assert.equal(shortcut.command.command, "spook.openExplorerFile");
  assert.deepEqual(shortcut.command, original.command);

  window.showInputBox = async () => "hall";
  await handlers.get("spook.filterExplorer")();
  const [matches] = tree.getChildren();
  assert.equal((await tree.getTreeItem(matches)).label, "Pinned");
  assert.deepEqual(tree.getChildren(matches)[0].ref, file.ref);

  window.showInputBox = async () => "kitchen";
  await handlers.get("spook.filterExplorer")();
  const filtered = tree.getChildren();
  assert.equal(filtered.length, 1);
  assert.equal(tree.getChildren(filtered[0])[0].ref.id, "script.kitchen");
  handlers.get("spook.clearExplorerFilter")();
  const [restored] = tree.getChildren();
  assert.equal((await tree.getTreeItem(restored)).label, "Pinned");
  await handlers.get("spook.unpinDocument")(tree.getChildren(restored)[0]);
  assert.deepEqual(recent.pins(remote.home), []);
  assert.equal(tree.getChildren().length, 1);
  assert.equal(tree.getChildren(tree.getChildren()[0])[0], file);
  assert.deepEqual(calls, ["get_states"]);
});

test("stale pin and unpin actions cannot change either home after switching", async () => {
  const { update, recent, tree } = explorer();
  const { remote, calls } = scripts();
  update(remote);
  await setImmediate();
  const [hall, kitchen] = tree.getChildren(tree.getChildren()[0]);
  await handlers.get("spook.pinDocument")(hall);
  const [pin] = tree.getChildren(tree.getChildren()[0]);
  const other = { ...remote, home: "https://other.example/" };
  update(other);
  await setImmediate();
  assert.equal(tree.getChildren().length, 1);
  const [otherHall] = tree.getChildren(tree.getChildren()[0]);
  await handlers.get("spook.pinDocument")(otherHall);
  await handlers.get("spook.pinDocument")(kitchen);
  await handlers.get("spook.unpinDocument")(pin);
  assert.deepEqual(recent.pins(remote.home), [hall.ref]);
  assert.deepEqual(recent.pins(other.home), [hall.ref]);
  assert.deepEqual(calls, ["get_states", "get_states"]);
});
