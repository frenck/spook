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
  createTreeView:(name,options)=>window.view={...options,visible:true,selection:[],async reveal(node){this.revealed=node},onDidChangeVisibility(){}},
  onDidChangeActiveTextEditor(run){window.activate=run},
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

function explorer(
  lookup: Parameters<typeof registerExplorer>[1] = () => undefined,
) {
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
  const update = registerExplorer(
    extension,
    lookup,
    async () => {},
    recent,
    undefined,
    async (remote, id) => {
      watched.push({ remote, id });
    },
    async (_, id) => {
      generated.push(id);
    },
  );
  return {
    update,
    recent,
    watched,
    generated,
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
  assert.match(
    original.accessibilityInformation.label,
    /script, Idle, Pinned, script.hall.yaml/,
  );
  assert.match(
    shortcut.accessibilityInformation.label,
    /script, Idle, Pinned shortcut, script.hall.yaml/,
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
  assert.equal(tree.getChildren().length, 1);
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
      .map((root: unknown) => tree.getTreeItem(tree.getChildren(root)[0])),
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
      ["Hall", "hall.yaml"],
      ["Hall", "script.hall.yaml"],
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
  assert.equal(tree.getChildren().length, 1);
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
    () => draft as ReturnType<Parameters<typeof registerExplorer>[1]>,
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
  await watch(automation);
  await watch(script);
  await watch(dashboard);
  await handlers.get("spook.pinDocument")(script);
  const [pin] = tree.getChildren(tree.getChildren()[0]);
  assert.notEqual(pin, script);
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
      ? (draft as ReturnType<Parameters<typeof registerExplorer>[1]>)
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
