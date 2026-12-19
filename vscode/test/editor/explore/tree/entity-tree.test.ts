import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";
import type { ExtensionContext, TreeItem } from "vscode";
import type { Remote } from "../../../../src/connection/session.ts";
import type { HomeData } from "../../../../src/editor/home/home-data.ts";
import { targetRegistry } from "../../../../src/editor/targets/target-registry.ts";

const api =
  "data:text/javascript," +
  encodeURIComponent(`
  export const window={}, languages={}, commands={}, env={}, workspace={}, Uri={parse:value=>value}, ColorThemeKind={};
  export const TreeItemCollapsibleState={Collapsed:1, Expanded:2};
  export class ThemeIcon {}
  export class DocumentDropEdit {}
  export class DataTransferItem {}
  export class TreeItem { constructor(label){ this.label=label } }
  export class MarkdownString {
    appendText(){ return this }
    appendMarkdown(){ return this }
  }
  export class EventEmitter {
    event = listener => { this.listener=listener };
    fire(value){this.listener?.(value)}
    dispose(){}
  }
`);
const { window } = await import(api);
const hooks = registerHooks({
  resolve(specifier, ctx, next) {
    return specifier === "vscode"
      ? { shortCircuit: true, url: api }
      : next(specifier, ctx);
  },
});
const { entityTree } =
  await import("../../../../src/editor/explore/tree/entity-tree.ts");
hooks.deregister();

type Provider = {
  onDidChangeTreeData(run: (change: unknown) => void): void;
  getChildren(node?: unknown): unknown[];
  getParent(node: unknown): unknown;
  getTreeItem(node: unknown): TreeItem;
};

const registry = targetRegistry({
  floors: [{ id: "north" }],
  areas: [{ id: "deck", floor_id: "north", labels: ["outside"] }],
  devices: [{ id: "panel", area_id: "deck" }],
  entities: [
    { id: "switch.one", device_id: "panel", labels: ["lights"] },
    { id: "switch.two", device_id: "panel" },
  ],
  labels: [
    { id: "outside", name: "Outdoors" },
    { id: "lights", name: "Lighting" },
  ],
});
const states = [
  { id: "switch.one", state: "off" },
  { id: "switch.two", state: "on" },
];

function host(saved = new Map<string, unknown>()) {
  let provider!: Provider;
  let visibility!: () => void;
  let revealed: unknown;
  const changes: unknown[] = [];
  const view = {
    visible: false,
    onDidChangeVisibility(run: () => void) {
      visibility = run;
    },
    reveal(node: unknown) {
      revealed = node;
    },
  };
  window.createTreeView = (
    _: string,
    options: { treeDataProvider: Provider },
  ) => {
    provider = options.treeDataProvider;
    provider.onDidChangeTreeData((value) => changes.push(value));
    return view;
  };

  const tree = entityTree({
    subscriptions: [],
    globalState: {
      get: (key: string) => saved.get(key),
      update: (key: string, value: unknown) => saved.set(key, value),
    },
  } as unknown as ExtensionContext);
  const subscriptions: { send: (event: unknown) => void; stopped: boolean }[] =
    [];
  const remote = (name: string) =>
    ({
      name,
      home: "https://" + name + ".test/",
      client: {
        async subscribe(
          _: string,
          __: unknown,
          send: (event: unknown) => void,
        ) {
          const sub = { send, stopped: false };
          subscriptions.push(sub);
          return () => {
            sub.stopped = true;
          };
        },
      },
    }) as unknown as Remote;
  const data = {
    targets: async () => registry,
    entities: async () => states,
  } as unknown as HomeData;
  return {
    tree,
    provider,
    remote,
    data,
    changes,
    subscriptions,
    revealed: () => revealed,
    visible(value: boolean) {
      view.visible = value;
      visibility();
    },
  };
}

test("reveal follows the floor, area and device path; switching homes invalidates rows and click commands", async () => {
  const h = host();
  const { provider, tree } = h;
  tree.connect(h.remote("first"), h.data);
  h.visible(true);
  await tree.load();
  await tree.reveal("switch.one");
  let leaf = h.revealed();
  assert.equal(tree.selected(leaf), "switch.one");
  const [generation, id] = provider.getTreeItem(leaf).command!.arguments!;
  assert.equal(tree.clicked(generation, id)?.id, "switch.one");
  const original = leaf;
  for (const name of ["panel", "deck", "north"]) {
    leaf = provider.getParent(leaf);
    assert.equal(provider.getTreeItem(leaf).label, name);
  }
  assert.equal(provider.getParent(leaf), undefined);
  tree.connect(h.remote("second"), h.data);
  await tree.load();
  assert.equal(tree.selected(original), undefined);
  assert.equal(tree.clicked(generation, id), undefined);
  assert.equal(provider.getTreeItem(original).command, undefined);
  assert.deepEqual(provider.getChildren(leaf), []);
});

test("hidden views defer requests and a late response from another home cannot overwrite new rows", async () => {
  const h = host();
  let requests = 0;
  let finish!: (value: typeof states) => void;
  const delayed = new Promise<typeof states>((resolve) => {
    finish = resolve;
  });
  const data = {
    ...h.data,
    entities: () => {
      requests++;
      return delayed;
    },
  };
  h.tree.connect(h.remote("slow"), data);
  await h.tree.refresh();
  assert.equal(requests, 0);
  h.visible(true);
  const pending = h.tree.load();
  assert.equal(requests, 1);
  h.tree.connect(h.remote("next"), h.data);
  await h.tree.load();
  finish([{ id: "light.old", state: "on" }]);
  await pending;
  assert.equal(h.tree.leaf("light.old"), undefined);
  assert.equal(h.tree.leaf("switch.one")?.entity?.state, "off");
});

test("a burst of watch updates refreshes both copies of each pinned entity without rebuilding the tree", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const h = host();
  const { tree, provider } = h;
  tree.connect(h.remote("house"), h.data);
  h.visible(true);
  await tree.load();
  await tree.watched.toggle("switch.one");
  await tree.watched.toggle("switch.two");
  const [watch] = provider.getChildren();
  const pins = provider.getChildren(watch);
  assert.deepEqual(pins.map(tree.selected), ["switch.one", "switch.two"]);
  assert.equal(provider.getParent(pins[0]), watch);
  await tree.reveal("switch.one");
  const leaf = h.revealed();
  assert.notEqual(leaf, pins[0]);
  h.changes.length = 0;
  const feed = h.subscriptions.at(-1)!;
  feed.send({ a: { "switch.one": { s: "off" }, "switch.two": { s: "off" } } });
  feed.send({ c: { "switch.one": { "+": { s: "on" } } } });
  t.mock.timers.tick(250);
  assert.equal(h.changes.length, 1);
  const update = h.changes[0];
  assert.ok(Array.isArray(update));
  for (const row of [leaf, ...pins]) assert.ok(update.includes(row));
  assert.equal(provider.getTreeItem(leaf).description, "on");
  assert.equal(provider.getTreeItem(pins[0]).description, "on");
  assert.equal(provider.getTreeItem(pins[1]).description, "off");
  h.visible(false);
  assert.equal(feed.stopped, true);
  await tree.watched.toggle("switch.two");
  assert.equal(tree.selected(pins[1]), undefined);
  assert.equal(provider.getChildren(watch).length, 1);
});

test("retrying a failed registry load relocates entities with cached states", async () => {
  const h = host();
  let ready = false;
  h.tree.connect(h.remote("house"), {
    ...h.data,
    targets: async () => (ready ? registry : undefined),
  });
  h.visible(true);
  await h.tree.load();
  assert.equal(h.tree.leaf("switch.one")?.area, undefined);
  h.visible(false);
  ready = true;
  h.visible(true);
  await h.tree.load();
  assert.equal(h.tree.leaf("switch.one")?.area, "deck");
});

test("returning to live after a pin change updates the watch heading", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const h = host();
  h.tree.connect(h.remote("house"), h.data);
  h.visible(true);
  await h.tree.load();
  await h.tree.watched.toggle("switch.one");
  h.subscriptions.at(-1)!.send({ a: { "switch.one": { s: "off" } } });
  t.mock.timers.tick(250);

  await h.tree.watched.toggle("switch.two");
  const [watch] = h.provider.getChildren();
  assert.match(String(h.provider.getTreeItem(watch).description), /connecting/);
  h.changes.length = 0;
  h.subscriptions
    .at(-1)!
    .send({ a: { "switch.one": { s: "off" }, "switch.two": { s: "on" } } });
  t.mock.timers.tick(250);
  const update = h.changes[0];
  assert.ok(Array.isArray(update) && update.includes(watch));
});

test("grouping by label keeps all copies selectable, revealable and live; the preference survives reopening", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const saved = new Map<string, unknown>();
  const h = host(saved);
  const { tree, provider } = h;
  tree.connect(h.remote("house"), h.data);
  h.visible(true);
  await tree.load();
  await tree.reveal("switch.one");
  const old = h.revealed();
  window.showQuickPick = (items: { mode: string }[]) =>
    items.find((x) => x.mode === "label");
  await tree.group();
  assert.equal(tree.selected(old), undefined);
  const labels = provider.getChildren();
  assert.deepEqual(
    labels.map((node) => provider.getTreeItem(node).label),
    ["Lighting", "Outdoors"],
  );
  const copies = labels.map((node) => provider.getChildren(node)[0]);
  assert.deepEqual(copies.map(tree.selected), ["switch.one", "switch.one"]);
  assert.notEqual(
    provider.getTreeItem(copies[0]).id,
    provider.getTreeItem(copies[1]).id,
  );
  await tree.reveal("switch.one");
  assert.equal(h.revealed(), copies[0]);
  await tree.watched.toggle("switch.one");
  h.changes.length = 0;
  h.subscriptions.at(-1)!.send({ a: { "switch.one": { s: "on" } } });
  t.mock.timers.tick(250);
  const updated = h.changes[0];
  assert.ok(Array.isArray(updated));
  for (const row of copies) {
    assert.ok(updated.includes(row));
    assert.equal(provider.getTreeItem(row).description, "on");
  }
  window.showQuickPick = (items: { mode: string }[]) =>
    items.find((x) => x.mode === "domain");
  await tree.group();
  assert.equal(tree.selected(copies[0]), undefined);
  const reopened = host(saved);
  reopened.tree.connect(reopened.remote("other"), reopened.data);
  await reopened.tree.load();
  const [domain] = reopened.provider.getChildren();
  assert.equal(reopened.provider.getTreeItem(domain).label, "switch");
});

test("late grouping and icon resolution cannot cross a home switch", async () => {
  const h = host();
  const { tree, provider } = h;
  tree.connect(h.remote("house"), {
    ...h.data,
    entities: async () => [{ ...states[0], icon: "custom:power" }],
    icons: async () => new Map([["custom:power", "M1 1L4 2"]]),
  });
  await tree.load();
  await tree.reveal("switch.one");
  const row = h.revealed();
  const icon = (await provider.getTreeItem(row)).iconPath;
  assert.ok(icon && typeof icon === "object" && "dark" in icon);
  assert.match(String(icon.dark), /^data:image\/svg/);
  const pending = provider.getTreeItem(row);
  window.showQuickPick = async (items: { mode: string }[]) =>
    items.find((x) => x.mode === "domain");
  const grouping = tree.group();
  tree.connect(h.remote("next"), h.data);
  await grouping;
  await tree.load();
  assert.equal((await pending).command, undefined);
  assert.equal(provider.getTreeItem(provider.getChildren()[0]).label, "north");
});
