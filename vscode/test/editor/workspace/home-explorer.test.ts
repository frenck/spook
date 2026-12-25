import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test, { afterEach } from "node:test";
import { setImmediate } from "node:timers/promises";

import type { ExtensionContext } from "vscode";

import { knowSavedHomes } from "../../../src/connection/home-name.ts";
import type { Remote } from "../../../src/connection/session.ts";
import { recentDocuments } from "../../../src/editor/workspace/recent.ts";
import { useDutch } from "../../dutch.ts";

const api =
  "data:text/javascript," +
  encodeURIComponent(`
export const workspace={isTrusted:true}, focusedTreeItem=async view=>view.focused, handlers=new Map(), context=new Map(), Uri={parse:value=>value};
export const commands={
  registerCommand:(id,run)=>handlers.set(id,run),
  executeCommand:(id,key,value)=>{if(id==="setContext") context.set(key,value); else if(id.startsWith("spook.rename"))window.renames.push([id,key])}
};
export const window={
  createTreeView(name,options){
    if(name!=="spook.home") throw Error(name);
    return window.view={...options,visible:true,selection:[],
      async reveal(node){this.revealed=node},
      onDidChangeVisibility(run){this.show=visible=>{this.visible=visible;run()}},
    };
  },
  onDidChangeActiveTextEditor(run){window.activate=run},
};
export class EventEmitter {fire(rows){window.fired.push(rows)}}
export class DataTransferItem {}
export class ThemeIcon { constructor(id){ this.id = id } static Folder = new ThemeIcon("folder") }
export class TreeItem {constructor(label,state){this.label=label;this.state=state}}
export const TreeItemCollapsibleState={Collapsed:1,Expanded:2};
`);
const { window, workspace, handlers, context } = await import(api);
const hooks = registerHooks({
  resolve(name, ctx, next) {
    return name === "vscode" || name === "../focused-tree-item.ts"
      ? { url: api, shortCircuit: true }
      : next(name, ctx);
  },
});
const { registerExplorer } =
  await import("../../../src/editor/workspace/home-explorer.ts");
hooks.deregister();

// A view that somebody looks at has a clock running.
let leave: (() => void) | undefined;
afterEach(() => leave?.());

function explorer(
  lookup: Parameters<typeof registerExplorer>[1]["lookup"] = () => undefined,
) {
  window.renames = [];
  window.fired = [];
  window.activeTextEditor = undefined;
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
  const watched: { remote: Remote; id: string }[] = [];
  const generated: string[] = [];
  const inspected: string[] = [];
  const opened: string[] = [];
  const previews: boolean[] = [];
  const update = registerExplorer(extension, {
    lookup,
    async open(_, ref, preview) {
      opened.push(ref.id);
      previews.push(preview);
      window.activeTextEditor = { document: ref.id };
    },
    store: recent,
    async watchDocument(remote, id) {
      watched.push({ remote, id });
    },
    async showGenerated(_, id) {
      generated.push(id);
    },
    async inspectScene(_, id) {
      inspected.push(id);
    },
    async openSceneFile(_, ref, file) {
      opened.push(ref.id + "/" + file.key);
    },
  });
  leave = () => update();
  return {
    update,
    recent,
    watched,
    generated,
    inspected,
    opened,
    previews,
    tree: window.view.treeDataProvider,
  };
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
    address: "https://house.example/",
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
  assert.match(
    (await tree.getTreeItem(folder.children[0])).accessibilityInformation.label,
    /Labels · Morning/,
  );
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
  assert.equal(window.view.title, "Other");
  assert.equal(window.view.description, undefined);
  assert.equal(context.get("spook.explorerFiltered"), false);
  assert.equal(listeners.has("label_registry_updated"), false);
  assert.deepEqual(
    tree.getChildren().map((node: { label: string }) => node.label),
    ["Scripts", "Scenes"],
  );
});

test("category folders expose their own context and use registry icons or the folder fallback", async () => {
  const { update, tree } = explorer();
  const remote = {
    name: "House",
    home: "https://house.example/",
    address: "https://house.example/",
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
  window.view.focused = hall;
  await handlers.get("spook.renameExplorerDocument")();
  await handlers.get("spook.renameExplorerDocument")(root);
  assert.deepEqual(window.renames, [["spook.renameCategoryFolder", hall]]);
  assert.equal(item.contextValue, "spook.scriptCategoryFolder");
  assert.equal(item.id, "script-category/hall");
  assert.ok(item.iconPath.light && item.iconPath.dark);
  assert.notEqual(item.iconPath.light, item.iconPath.dark);
  const plain = await tree.getTreeItem(other);
  assert.equal(plain.contextValue, "spook.scriptCategoryFolder");
  assert.equal(plain.iconPath.id, "folder");
  assert.deepEqual(requests, [["mdi:script-text"], ["custom:lamp"]]);
});

function scripts() {
  const calls: string[] = [];
  const remote = {
    name: "House",
    home: "https://house.example/",
    address: "https://house.example/",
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
  assert.match(
    original.accessibilityInformation.label,
    /^script.hall, script, Pinned, script.hall.yaml$/,
  );
  assert.match(
    shortcut.accessibilityInformation.label,
    /^script.hall, script, Pinned shortcut, script.hall.yaml$/,
  );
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
  assert.deepEqual(
    tree.getChildren().map((node: { label: string }) => node.label),
    ["Scripts", "Scenes"],
  );
  assert.equal(tree.getChildren(tree.getChildren()[0])[0], file);
  assert.doesNotMatch(
    (await tree.getTreeItem(file)).accessibilityInformation.label,
    /Pinned/,
  );
  assert.deepEqual(calls, ["get_states"]);
});

test("screen readers distinguish identically named managed rows and announce availability", async () => {
  const { update, tree } = explorer();
  const { remote } = scripts();
  update({
    ...remote,
    client: {
      ...remote.client,
      result: { capabilities: ["automation.open", "script.open"] },
      async request() {
        return [
          {
            entity_id: "automation.hall",
            state: "unavailable",
            attributes: { friendly_name: "Hall" },
          },
          {
            entity_id: "script.hall",
            state: "on",
            attributes: { friendly_name: "Hall" },
          },
        ];
      },
    },
  } as unknown as Remote);
  await setImmediate();
  const items = await Promise.all(
    tree
      .getChildren()
      .flatMap((root: unknown) =>
        tree.getChildren(root).map((child: unknown) => tree.getTreeItem(child)),
      ),
  );
  assert.deepEqual(
    items.map((item) => item.accessibilityInformation.label),
    [
      "Hall, automation, Unavailable, hall.yaml",
      "Hall, script, Running, script.hall.yaml",
    ],
  );
  assert.deepEqual(
    items.map((item) => [item.label, item.description]),
    [
      ["Hall", "Unavailable"],
      ["Hall", "Running"],
    ],
  );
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
  assert.deepEqual(
    tree.getChildren().map((node: { label: string }) => node.label),
    ["Scripts", "Scenes"],
  );
  const [otherHall] = tree.getChildren(tree.getChildren()[0]);
  await handlers.get("spook.pinDocument")(otherHall);
  await handlers.get("spook.pinDocument")(kitchen);
  await handlers.get("spook.unpinDocument")(pin);
  assert.deepEqual(recent.pins(remote.home), [hall.ref]);
  assert.deepEqual(recent.pins(other.home), [hall.ref]);
  assert.deepEqual(calls, ["get_states", "get_states"]);
});

test("label folders give each occurrence a distinct parent and ID while preserving pinned shortcuts", async () => {
  const { remote } = scripts();
  const draft = {
    home: remote.home,
    kind: "script",
    ref: { kind: "script", id: "script.hall" },
  };
  const { update, tree } = explorer(
    () => draft as ReturnType<Parameters<typeof registerExplorer>[1]["lookup"]>,
  );
  const files = [
    { entity_id: "automation.hall", labels: ["Morning"] },
    { entity_id: "script.hall", labels: ["Morning", "Evening"] },
    { entity_id: "script.kitchen", labels: [] },
  ];
  update({
    ...remote,
    client: {
      ...remote.client,
      result: {
        capabilities: [
          "automation.open",
          "script.open",
          "editor.ownership",
          "editor.change_labels",
        ],
      },
      async request(type: string) {
        if (type === "get_states")
          return files.map(({ entity_id }) => ({ entity_id, state: "off" }));
        if (type === "spook/editor/ownership")
          return files.map((file) => ({ ...file, ownership: "managed" }));
        return [];
      },
    },
  } as unknown as Remote);
  await setImmediate();
  const originalRoot = tree.getChildren()[1];
  const [hall] = tree.getChildren(originalRoot);
  assert.equal(hall.ref.id, "script.hall");
  await handlers.get("spook.pinDocument")(hall);

  async function groupBy(label: string) {
    window.showQuickPick = async (choices: { label: string }[]) =>
      choices.find((item) => item.label === label);
    await handlers.get("spook.groupHomeFiles")();
  }
  await groupBy("Labels");
  const [pins, automations, scriptsRoot] = tree.getChildren();
  assert.equal(pins.label, "Pinned");
  const [shortcut] = tree.getChildren(pins);
  assert.deepEqual(shortcut.ref, hall.ref);
  assert.equal(tree.getChildren(pins).length, 1);
  const pin = await tree.getTreeItem(shortcut);
  const ids = new Set([pin.id]);
  for (const root of [automations, scriptsRoot]) {
    const groups = tree
      .getChildren(root)
      .filter((node: object) => !("ref" in node));
    assert.deepEqual(
      groups.map((node: { label: string }) => node.label).sort(),
      root === automations ? ["Morning"] : ["Evening", "Morning"],
    );
    for (const group of groups) {
      const folder = await tree.getTreeItem(group);
      assert.equal(folder.contextValue, "spook.labelFolder");
      await handlers.get("spook.renameExplorerDocument")(group);
      assert.deepEqual(window.renames, []);
      assert.equal(tree.getParent(group), root);
      const [file] = tree.getChildren(group);
      assert.equal(tree.getParent(file), group);
      assert.equal(file.ref.id, root.kind + ".hall");
      const item = await tree.getTreeItem(file);
      if (root === scriptsRoot) {
        assert.deepEqual(item.command, pin.command);
        assert.equal(item.contextValue, "spook.document.pinned");
      }
      for (const id of [folder.id, item.id]) {
        assert.ok(id && !ids.has(id));
        ids.add(id);
      }
    }
  }
  const direct = (root: unknown) =>
    tree
      .getChildren(root)
      .flatMap((node: { ref?: { id: string } }) =>
        node.ref ? [node.ref.id] : [],
      );
  assert.deepEqual(direct(scriptsRoot), ["script.kitchen"]);
  window.activeTextEditor = { document: { uri: "script.hall" } };
  const second = tree.getChildren(tree.getChildren(scriptsRoot)[1])[0];
  window.view.selection = [second];
  window.activate();
  assert.equal(window.view.revealed, second);
  window.view.selection = [shortcut];
  window.activate();
  assert.equal(window.view.revealed, shortcut);
  window.view.selection = [second];
  await groupBy("Categories");
  const [restored, , scriptsAgain] = tree.getChildren();
  assert.notEqual(scriptsAgain, originalRoot);
  assert.equal(window.view.revealed, hall);
  window.activeTextEditor = undefined;
  assert.deepEqual(direct(restored), ["script.hall"]);
  assert.deepEqual(direct(scriptsAgain), ["script.hall", "script.kitchen"]);
});

test("label IDs remain usable when the display limit splits an emoji", async () => {
  const { update, tree } = explorer();
  const { remote } = scripts();
  const label = "x".repeat(119) + "🌙";
  update({
    ...remote,
    client: {
      ...remote.client,
      result: { capabilities: ["script.open", "editor.ownership"] },
      async request(type: string) {
        return type === "get_states"
          ? [{ entity_id: "script.hall", state: "off" }]
          : [
              {
                entity_id: "script.hall",
                ownership: "managed",
                labels: [label],
              },
            ];
      },
    },
  } as unknown as Remote);
  await setImmediate();
  window.showQuickPick = async (choices: { label: string }[]) =>
    choices.find((item) => item.label === "Labels");
  await handlers.get("spook.groupHomeFiles")();
  const [root] = tree.getChildren();
  const [group] = tree.getChildren(root);
  const [file] = tree.getChildren(group);
  for (const node of [group, file]) {
    const item = await tree.getTreeItem(node);
    assert.ok(item.id);
    assert.doesNotThrow(() => encodeURIComponent(item.id));
  }
});

test("watch actual entity IDs from managed files and pinned shortcuts, ignoring dashboards and stale rows", async () => {
  const { update, tree, watched } = explorer();
  const base = scripts().remote;
  const remote = {
    ...base,
    client: {
      ...base.client,
      result: {
        capabilities: [
          "automation.open",
          "script.open",
          "dashboard.open",
          "editor.ownership",
        ],
      },
      async request(type: string) {
        if (type === "lovelace/dashboards/list")
          return [{ url_path: "dashboard-hall", mode: "storage" }];
        const entities = ["automation.hall", "script.renamed"];
        if (type === "spook/editor/ownership")
          return entities.map((entity_id) => ({
            entity_id,
            ownership: "managed",
            script_key: entity_id === "script.renamed" ? "original" : undefined,
          }));
        if (type === "get_states")
          return entities.map((entity_id) => ({
            entity_id,
            state: "off",
            attributes: { id: "12345", friendly_name: "Hall light" },
          }));
        return [];
      },
    },
  } as unknown as Remote;
  update(remote);
  await setImmediate();
  const watch = handlers.get("spook.watchDocument");
  const [automation, script, dashboard] = tree
    .getChildren()
    .map((root: unknown) => tree.getChildren(root)[0]);
  assert.equal(dashboard.ref.kind, "dashboard");
  assert.equal(automation.savedKey, "12345");
  assert.equal(script.savedKey, "original");
  assert.equal(dashboard.savedKey, "dashboard-hall");
  const rename = handlers.get("spook.renameExplorerDocument");
  window.view.selection = [script];
  window.view.focused = automation;
  await rename();
  await rename(script);
  await rename(dashboard);
  await watch(automation);
  await watch(script);
  await watch(dashboard);
  await handlers.get("spook.pinDocument")(script);
  const [pin] = tree.getChildren(tree.getChildren()[0]);
  assert.notEqual(pin, script);
  await rename(pin);
  await rename({ ...pin });
  assert.deepEqual(
    window.renames,
    [automation, script, dashboard, pin].map((file) => [
      "spook.renameDocument",
      file,
    ]),
  );
  await watch(pin);
  assert.deepEqual(
    watched.map(({ id }) => id),
    ["automation.hall", "script.renamed", "script.renamed"],
  );
  assert.ok(watched.every((entry) => entry.remote === remote));

  // A new connection to the same URL must still invalidate the old selection.
  update({ ...remote });
  await setImmediate();
  await watch(automation);
  await watch(pin);
  assert.equal(watched.length, 3);
  await rename();
  await rename(pin);
  assert.equal(window.renames.length, 4);
});

test("watch from the active editor only for an existing draft on the connected home", async (t) => {
  const { remote } = scripts();
  const draft = {
    home: remote.home,
    isNew: false,
    kind: "script",
    key: "original",
    ref: { kind: "script", id: "script.hall" },
  };
  const uri = { scheme: "spook" };
  const { update, watched } = explorer((value) =>
    value === uri
      ? (draft as ReturnType<Parameters<typeof registerExplorer>[1]["lookup"]>)
      : undefined,
  );
  update(remote);
  await setImmediate();
  window.activeTextEditor = { document: { uri } };
  t.after(() => {
    window.activeTextEditor = undefined;
  });
  const watch = handlers.get("spook.watchDocument");
  await watch();
  await watch({ remote, ref: { kind: "dashboard", id: "dashboard-hall" } });
  draft.isNew = true;
  await watch();
  draft.isNew = false;
  draft.home = "https://other.example/";
  await watch();
  window.activeTextEditor = undefined;
  await watch();
  assert.deepEqual(watched, [{ remote, id: "script.hall" }]);
});

test("generated dashboards open in Home Assistant without managed file actions", async () => {
  const { update, tree, generated } = explorer();
  const remote = {
    home: "https://house.example/",
    address: "https://house.example/",
    name: "House",
    client: {
      result: { capabilities: ["dashboard.open", "dashboard.sources"] },
      async subscribe() {
        return () => {};
      },
      async request(type: string) {
        if (type === "spook/editor/dashboard_sources")
          return { hall: "generated", kitchen: "strategy" };
        return ["hall", "kitchen"].map((url_path) => ({
          mode: "storage",
          url_path,
          title: url_path,
        }));
      },
    },
  } as unknown as Remote;
  update(remote);
  await setImmediate();
  const [folder] = tree.getChildren();
  const [hall, kitchen] = tree.getChildren(folder);
  const item = await tree.getTreeItem(hall);
  assert.equal(item.contextValue, "spook.generatedDashboard");
  await handlers.get("spook.renameExplorerDocument")(hall);
  assert.deepEqual(window.renames, []);
  assert.match(item.accessibilityInformation.label, /Generated/);
  assert.doesNotMatch(item.accessibilityInformation.label, /yaml/);
  assert.match(
    (await tree.getTreeItem(kitchen)).description,
    /Stored strategy/,
  );
  await handlers.get(item.command.command)(...item.command.arguments);
  assert.deepEqual(generated, ["hall"]);
  update(undefined);
  await handlers.get(item.command.command)(...item.command.arguments);
  assert.deepEqual(generated, ["hall"]);
});

test("the home heading follows the connection, also without a name", () => {
  const { update } = explorer();
  const { remote } = scripts();
  update({ ...remote, name: "  " });
  assert.equal(window.view.title, "house.example");
  update(remote);
  assert.equal(window.view.title, "House");
  update();
  assert.equal(window.view.title, "Home");
});

test("The home view pauses subscriptions while hidden and resumes on return", async () => {
  const { update, tree } = explorer();
  const { remote, calls } = scripts();
  let starts = 0,
    stops = 0;
  Object.assign(remote.client, {
    async subscribe() {
      starts++;
      return () => stops++;
    },
  });
  update(remote);
  await setImmediate();
  const requests = calls.length;
  const watchers = starts;
  assert.ok(requests && watchers);
  window.showInputBox = async () => "missing";
  await handlers.get("spook.filterExplorer")();
  assert.match(window.view.message, /No matching/);
  assert.equal(window.view.title, "House");
  assert.equal(window.view.description, "missing");
  window.view.show(false);
  await setImmediate();
  assert.equal(stops, watchers);
  window.view.show(true);
  await setImmediate();
  assert.equal(starts, 2 * watchers);
  assert.equal(calls.length, 2 * requests);
  handlers.get("spook.clearExplorerFilter")();
  assert.equal(window.view.message, undefined);
  assert.deepEqual(
    tree.getChildren().map((node: { label: string }) => node.label),
    ["Scripts", "Scenes"],
  );
});

test("rows, filter and open folders survive a drop, and fresh rows take over when the home is back", async () => {
  const { update, tree, opened } = explorer(((uri: string) =>
    uri === "open"
      ? {
          home: "https://house.example/",
          ref: { kind: "script", id: "hall" },
        }
      : undefined) as unknown as Parameters<
    typeof registerExplorer
  >[1]["lookup"]);
  let starts = 0,
    state = "on",
    answer: Promise<void> | undefined;
  const calls: string[] = [];
  const remote = {
    name: "House",
    home: "https://house.example/",
    address: "https://house.example/",
    client: {
      result: { capabilities: ["editor.ownership", "script.open"] },
      async request(type: string) {
        calls.push(type);
        await answer;
        if (type === "get_states")
          return [
            { entity_id: "script.hall", state },
            { entity_id: "script.attic", state },
          ];
        return ["hall", "attic"].map((id) => ({
          entity_id: "script." + id,
          name: id,
          ownership: "managed",
          labels: [],
        }));
      },
      async subscribe() {
        starts++;
        return () => {};
      },
    },
  } as unknown as Remote;
  update(remote);
  await setImmediate();
  const [folder] = tree.getChildren();
  const [first] = folder.children;
  const before = await tree.getTreeItem(first);
  const id = (await tree.getTreeItem(folder)).id;
  const requests = calls.length;
  const watchers = starts;

  const { home, name } = remote;
  const lost = { home, name, since: 0, state: "reconnecting" } as const;
  update(undefined, undefined, lost);
  assert.equal(tree.getChildren()[0], folder);
  assert.equal(window.view.title, "House");
  const past = await tree.getTreeItem(first);
  assert.equal(past.id, before.id);
  assert.match(past.tooltip, /Was /);
  assert.match(past.accessibilityInformation.label, /Was /);

  // An open file is right here. Anything else needs the home.
  const told: string[] = [];
  window.showInformationMessage = async (message: string) => {
    told.push(message);
  };
  const shown: unknown[] = [];
  window.showTextDocument = async (doc: unknown) => shown.push(doc);
  const doc = { uri: "open" };
  workspace.textDocuments = [doc];
  const open = handlers.get("spook.openExplorerFile");
  const [expected] = before.command.arguments;
  await open(expected, { kind: "script", id: "hall" });
  assert.deepEqual(shown, [doc]);
  await open(expected, { kind: "script", id: "attic" });
  assert.equal(told.length, 1);
  assert.match(told[0], /House is not connected/);
  assert.deepEqual(opened, []);
  assert.equal(calls.length, requests, "nothing is asked while it is away");

  // The rows from before stay until the fresh ones are in.
  let finish!: () => void;
  answer = new Promise((resolve) => (finish = resolve));
  state = "unavailable";
  update({ ...remote });
  assert.equal(tree.getChildren()[0], folder);
  finish();
  await setImmediate();
  assert.equal(starts, 2 * watchers);
  const [fresh] = tree.getChildren();
  assert.equal((await tree.getTreeItem(fresh)).id, id);
  const now = await tree.getTreeItem(fresh.children[0]);
  assert.equal(now.id, before.id);
  assert.doesNotMatch(now.tooltip, /Was /);
  update();
});

test("a goodbye while the home is away empties the view", async () => {
  const { update, tree } = explorer();
  const { remote } = scripts();
  update(remote);
  await setImmediate();
  const { home, name } = remote;
  update(undefined, undefined, { home, name, since: 0, state: "unanswered" });
  assert.equal(window.view.title, "House");
  update();
  assert.equal(window.view.title, "Home");
  assert.ok(
    tree
      .getChildren()
      .every(({ children }: { children: unknown[] }) => !children.length),
  );
});

test("Scenes use the shared inventory, filter by name and inspect only on the current home", async () => {
  const { tree, update, inspected } = explorer();
  const { remote, calls } = scripts();
  const home = {
    ...remote,
    client: {
      ...remote.client,
      async request(type: string) {
        calls.push(type);
        return [
          {
            entity_id: "scene.sunset",
            attributes: { friendly_name: "Evening glow" },
          },
          { entity_id: "scene.bad/path" },
          {
            entity_id: "scene.review_movie_night",
            attributes: { friendly_name: "review_movie_night" },
          },
          { entity_id: "scene.sunrise_glow" },
          { entity_id: "scene.awake", attributes: { friendly_name: "Awake" } },
        ];
      },
    },
  } as unknown as Remote;
  update(home);
  await setImmediate();
  const scenes = tree.getChildren().at(-1);
  const group = await tree.getTreeItem(scenes);
  assert.equal(group.label, "Scenes");
  assert.equal(group.description, "4");
  assert.equal(group.iconPath.id, "symbol-color");
  const [first, second, movie, sunrise] = tree.getChildren(scenes);
  assert.equal(movie.label, "Review movie night");
  assert.equal(sunrise.label, "Sunrise glow");
  assert.equal(
    (await tree.getTreeItem(movie)).tooltip,
    "Review movie night\nscene.review_movie_night",
  );
  assert.equal(first.label, "Awake");
  assert.equal(tree.getParent(second), scenes);
  const item = await tree.getTreeItem(second);
  assert.equal(
    item.accessibilityInformation.label,
    "Evening glow, scene, scene.sunset",
  );
  const inspect = () =>
    handlers.get(item.command.command)(...item.command.arguments);
  await inspect();
  assert.deepEqual(inspected, ["scene.sunset"]);
  window.showInputBox = async () => "evening sunset";
  await handlers.get("spook.filterExplorer")();
  assert.equal(tree.getChildren().length, 1);
  assert.equal(window.view.message, undefined);
  assert.deepEqual(tree.getChildren(tree.getChildren()[0]), [second]);
  assert.deepEqual(calls, ["get_states"]);
  update({ ...home, home: "https://another.example/" });
  await setImmediate();
  await inspect();
  assert.deepEqual(inspected, ["scene.sunset"]);
});

test("both scene panes route managed, file-backed and temporary scenes separately", async () => {
  const { tree, update, opened, inspected } = explorer();
  const { remote } = scripts();
  const home = {
    ...remote,
    client: {
      ...remote.client,
      result: {
        capabilities: [
          "scene.open",
          "scene.create",
          "scene.save",
          "editor.ownership",
        ],
      },
      async request(type: string) {
        if (type === "get_states")
          return ["evening", "porch", "temporary"].map((key) => ({
            entity_id: "scene." + key,
          }));
        assert.equal(type, "spook/editor/ownership");
        return [
          {
            entity_id: "scene.evening",
            ownership: "managed",
            scene_key: "123",
          },
          { entity_id: "scene.porch", ownership: "file", scene_key: "456" },
        ];
      },
    },
  } as unknown as Remote;
  update(home);
  await setImmediate();
  {
    const provider = tree;
    const [folder] = provider.getChildren();
    assert.equal(
      (await provider.getTreeItem(folder)).contextValue,
      "spook.sceneFolder",
    );
    const descriptions = [];
    for (const node of provider.getChildren(folder)) {
      const row = await provider.getTreeItem(node);
      descriptions.push(row.description);
      assert.equal(
        row.contextValue,
        row.description === "Managed" ? "spook.sceneDocument" : undefined,
      );
      await handlers.get("spook.renameExplorerDocument")(node);
      await handlers.get(row.command.command)(...row.command.arguments);
    }
    assert.deepEqual(descriptions, ["Managed", "YAML file", "Inspect only"]);
  }
  assert.equal(window.renames.length, 1);
  assert.equal(window.renames[0][1].savedKey, "123");
  await handlers.get("spook.pinDocument")(window.renames[0][1]);
  const [pin] = tree.getChildren(tree.getChildren()[0]);
  assert.equal(
    (await tree.getTreeItem(pin)).contextValue,
    "spook.sceneDocument.pinned",
  );
  await handlers.get("spook.renameExplorerDocument")(pin);
  assert.equal(window.renames[1][1], pin);
  assert.deepEqual(opened, ["scene.evening", "scene.porch/456"]);
  assert.deepEqual(inspected, ["scene.temporary"]);
});

test("screen readers announce localized kinds and status while command targets retain the original kind", async (context) => {
  useDutch(context);
  const { tree, update } = explorer();
  const { remote } = scripts();
  update({
    ...remote,
    client: {
      ...remote.client,
      result: { capabilities: ["automation.open"] },
      async request() {
        return [
          {
            entity_id: "automation.hall",
            state: "off",
            attributes: { friendly_name: "Hall" },
          },
        ];
      },
    },
  } as unknown as Remote);
  await setImmediate();
  const [file] = tree.getChildren(tree.getChildren()[0]);
  const item = await tree.getTreeItem(file);
  assert.equal(
    item.accessibilityInformation.label,
    "Hall, automatisering, Uit, hall.yaml",
  );
  assert.equal(item.command.arguments[1].kind, "automation");
});

test("script updates patch the catalog even during initial load and preserve custom icons", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { update, tree } = explorer();
  let send!: (event: unknown) => void;
  let requests = 0;
  update({
    home: "https://house.example/",
    address: "https://house.example/",
    client: {
      result: { capabilities: ["script.open"] },
      async request(type: string) {
        requests++;
        assert.equal(type, "get_states");
        return [
          { entity_id: "script.hall", state: "off" },
          {
            entity_id: "script.other",
            state: "off",
            attributes: { icon: "mdi:script-text" },
          },
        ];
      },
      async subscribe(type: string, _: unknown, run: typeof send) {
        if (type === "subscribe_entities") send = run;
        return () => {};
      },
    },
  } as unknown as Remote);
  send({ a: { "script.hall": { s: "off" } } });
  send({
    c: {
      "script.hall": { "+": { s: "on" } },
      "script.other": { "+": { s: "on" } },
    },
  });
  await setImmediate();
  const [hall, other] = tree.getChildren(tree.getChildren()[0]);
  assert.equal(hall.icon, "mdi:script-text-play");
  assert.equal(other.icon, "mdi:script-text");
  assert.equal(other.status, "Running");
  send({ c: { "script.hall": { "+": { s: "off" } } } });
  t.mock.timers.tick(1000);
  await setImmediate();
  assert.equal(hall.status, undefined);
  assert.equal(requests, 1);
});

// A home with one automation, that can also tell about a change.
function busyHome(attributes: Record<string, unknown>, capabilities = []) {
  let send!: (event: unknown) => void;
  const remote = {
    name: "House",
    home: "https://house.example/",
    address: "https://house.example/",
    client: {
      result: { capabilities: ["automation.open", ...capabilities] },
      async request() {
        return ["hall", "attic"].map((id) => ({
          entity_id: "automation." + id,
          state: "on",
          attributes,
        }));
      },
      async subscribe(type: string, _: unknown, run: typeof send) {
        if (type === "subscribe_entities") {
          send = run;
          run({ a: {} });
        }
        return () => {};
      },
    },
  } as unknown as Remote;
  const news = (id: string, added: unknown) =>
    send({ c: { ["automation." + id]: { "+": added } } });
  return { remote, news };
}

test("a row says when it last ran, follows along, and only draws what changed", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval", "Date"], now: 3_600_000 });
  const { update, tree } = explorer();
  const { remote, news } = busyHome({
    current: 0,
    last_triggered: new Date(0).toISOString(),
  });
  update(remote);
  await setImmediate();
  const [attic, hall] = tree.getChildren(tree.getChildren()[0]);
  const describe = async (row: unknown) =>
    (await tree.getTreeItem(row)).description;
  assert.equal(await describe(hall), "1 hr. ago");
  assert.equal(await describe(attic), "1 hr. ago");
  const item = await tree.getTreeItem(hall);
  assert.match(item.tooltip, /hall\.yaml · Last ran: /);
  assert.equal(item.contextValue, "spook.document.on");

  window.fired = [];
  news("hall", { a: { current: 1, last_triggered: new Date().toISOString() } });
  assert.deepEqual(window.fired, [[hall]]);
  assert.equal(await describe(hall), "Running");
  news("hall", { a: { current: 0 } });
  assert.equal(await describe(hall), "Just now");
  // Running again within the minute looks the same.
  window.fired = [];
  news("hall", { a: { last_triggered: new Date().toISOString() } });
  assert.deepEqual(window.fired, []);

  t.mock.timers.tick(60_000);
  assert.deepEqual(window.fired, [[hall]]);
  assert.equal(await describe(hall), "1 min. ago");

  news("hall", { s: "off" });
  const off = await tree.getTreeItem(hall);
  assert.equal(off.description, "Off");
  assert.equal(off.contextValue, "spook.document.off");

  // Nobody looks, so the clock stops too.
  window.view.show(false);
  window.fired = [];
  t.mock.timers.tick(600_000);
  assert.deepEqual(window.fired, []);
});

test("pins and recent files follow the state without drawing the whole tree", async () => {
  const { update, tree, recent } = explorer();
  const { remote, news } = busyHome({ current: 0, last_triggered: null });
  await recent.setPinned(
    remote.home,
    { kind: "automation", id: "automation.hall" },
    true,
  );
  update(remote);
  await setImmediate();
  const [pins, folder] = tree.getChildren();
  const [pin] = tree.getChildren(pins);
  const row = tree
    .getChildren(folder)
    .find((file: { ref: { id: string } }) => file.ref.id === "automation.hall");
  for (const file of [pin, row])
    assert.equal((await tree.getTreeItem(file)).description, "Never ran");
  window.fired = [];
  news("hall", { s: "off" });
  assert.equal(window.fired.length, 1);
  assert.deepEqual(new Set(window.fired[0]), new Set([pin, row]));
  const item = await tree.getTreeItem(pin);
  assert.equal(item.description, "Off");
  assert.equal(item.contextValue, "spook.document.pinned.off");
});

test("a home that is away offers no switch and says when it ran", async () => {
  const { update, tree } = explorer();
  const { remote } = busyHome({ last_triggered: "2020-01-01T12:00:00Z" });
  update(remote);
  await setImmediate();
  const { home, name } = remote;
  update(undefined, undefined, { home, name, since: 0, state: "unanswered" });
  const [row] = tree.getChildren(tree.getChildren()[0]);
  const item = await tree.getTreeItem(row);
  assert.equal(item.contextValue, "spook.document");
  assert.match(item.description, /^Ran .*2020/);
});

test("looking opens a preview, and the same row again keeps the tab", async () => {
  const { update, tree, opened, previews } = explorer();
  update(busyHome({}).remote);
  await setImmediate();
  const [attic, hall] = tree.getChildren(tree.getChildren()[0]);
  const select = async (row: unknown) => {
    const { command } = await tree.getTreeItem(row);
    return handlers.get(command.command)(...command.arguments);
  };
  await select(hall);
  await select(hall);
  await select(attic);
  await select(hall);
  assert.deepEqual(previews, [true, false, true, true]);
  // Another tab came to the front, so this is a new look.
  window.activeTextEditor = { document: "something else" };
  await select(hall);
  assert.equal(previews.at(-1), true);
  // A double select does not wait for the home.
  window.activeTextEditor = { document: "something else" };
  previews.length = 0;
  await Promise.all([select(attic), select(attic)]);
  assert.deepEqual(previews, [true, false]);
  assert.equal(opened.length, 7);
});

test("recently opened files stay in place until somebody looks again", async () => {
  const { update, tree, recent } = explorer();
  const { remote } = busyHome({});
  const ref = (id: string) =>
    ({ kind: "automation", id: "automation." + id }) as const;
  await recent.record(remote.home, ref("gone"));
  await recent.record(remote.home, ref("hall"));
  update(remote);
  await setImmediate();
  const ids = () => {
    const group = tree
      .getChildren()
      .find((node: { kind?: string }) => node.kind === "recent");
    return group?.children
      .map((file: { ref: { id: string } }) => file.ref.id)
      .join();
  };
  assert.equal(ids(), "automation.hall");
  const [group] = tree.getChildren();
  const [row] = tree.getChildren(group);
  const item = await tree.getTreeItem(row);
  assert.equal(item.id, "recent/automation/automation.hall");
  assert.match(item.accessibilityInformation.label, /Recently opened/);
  assert.equal(tree.getParent(row), group);

  await recent.record(remote.home, ref("attic"));
  update(remote);
  await setImmediate();
  assert.equal(ids(), "automation.hall", "nothing moves under the mouse");
  window.view.show(false);
  window.view.show(true);
  await setImmediate();
  assert.equal(ids(), "automation.attic,automation.hall");

  // What is pinned already has a place at the top.
  await handlers.get("spook.pinDocument")(tree.getChildren()[0].children[0]);
  assert.deepEqual(
    tree.getChildren().map((node: { kind: string }) => node.kind),
    ["pinned", "recent", "automation", "scene"],
  );
  assert.equal(ids(), "automation.hall");
  window.showInputBox = async () => "hall";
  await handlers.get("spook.filterExplorer")();
  assert.equal(ids(), undefined);
  handlers.get("spook.clearExplorerFilter")();
});

test("an empty folder helps, unless reading failed or a filter hides it all", async () => {
  const { update, tree } = explorer();
  const answers = {
    get_states: [{ entity_id: "automation.hall", state: "on" }] as unknown,
    "spook/editor/ownership": [
      { entity_id: "automation.hall", ownership: "file" },
    ],
    "lovelace/dashboards/list": [] as unknown,
  };
  const remote = {
    name: "House",
    home: "https://house.example/",
    address: "https://house.example/",
    client: {
      result: {
        capabilities: [
          "editor.ownership",
          "automation.open",
          "script.open",
          "script.create",
          "script.save",
        ],
      },
      async request(type: keyof typeof answers) {
        if (!answers[type]) throw new Error("no answer");
        return answers[type];
      },
      async subscribe() {
        return () => {};
      },
    },
  } as unknown as Remote;
  update(remote);
  await setImmediate();
  const rows = async () => {
    const result: unknown[] = [];
    for (const folder of tree.getChildren())
      for (const row of tree.getChildren(folder)) {
        const item = await tree.getTreeItem(row);
        result.push([folder.kind, item.label, item.command.command]);
        assert.equal(tree.getParent(row), folder);
        assert.equal((await tree.getTreeItem(folder)).description, undefined);
      }
    return result;
  };
  assert.deepEqual(await rows(), [
    ["automation", "Your automations are in files.", "spook.openAutomation"],
    ["script", "Make your first script", "spook.newScript"],
  ]);

  window.showInputBox = async () => "missing";
  await handlers.get("spook.filterExplorer")();
  assert.deepEqual(tree.getChildren(), []);
  assert.match(window.view.message, /No matching/);
  handlers.get("spook.clearExplorerFilter")();

  answers.get_states = undefined;
  await handlers.get("spook.refreshExplorer")();
  assert.deepEqual(await rows(), []);
  const [folder] = tree.getChildren();
  assert.match((await tree.getTreeItem(folder)).description, /^Unavailable/);
});

test("the home heading follows another name, and the tree stays as it is", (t) => {
  t.after(() => knowSavedHomes([]));
  const { update } = explorer();
  const { remote, calls } = scripts();
  update(remote);
  const before = calls.length;
  knowSavedHomes([{ home: remote.home, name: "House", chosenName: "Cabin" }]);
  assert.equal(window.view.title, "Cabin");
  knowSavedHomes([
    { home: remote.home, name: "House" },
    { home: "https://second.example/", name: "House" },
  ]);
  assert.equal(window.view.title, "House (house.example)");
  assert.equal(calls.length, before);
});
