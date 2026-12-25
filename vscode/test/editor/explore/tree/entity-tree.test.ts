import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test, { type TestContext } from "node:test";

import type { ExtensionContext, TreeItem } from "vscode";

import type { Remote } from "../../../../src/connection/session.ts";
import type { HomeData } from "../../../../src/editor/home/home-data.ts";
import { targetRegistry } from "../../../../src/editor/targets/target-registry.ts";

const api =
  "data:text/javascript," +
  encodeURIComponent(`
  export const window={}, languages={}, commands={}, env={}, workspace={}, Uri={parse:value=>value}, ColorThemeKind={};
  export const focusedTreeItem=async view=>view.focus;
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
    return specifier === "vscode" || specifier.endsWith("/focused-tree-item.ts")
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
  floors: [{ id: "north", icon: "mdi:home-floor-1" }],
  areas: [
    { id: "deck", icon: "mdi:sofa", floor_id: "north", labels: ["outside"] },
  ],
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

function host(
  saved = new Map<string, unknown>(),
  onCatalog?: Parameters<typeof entityTree>[3],
) {
  let provider!: Provider;
  let visibility!: () => void;
  let revealed: unknown;
  const changes: unknown[] = [];
  const branches: Record<string, (event: { element: unknown }) => void> = {};
  const view = {
    onDidExpandElement(run: (event: { element: unknown }) => void) {
      branches.expand = run;
    },
    onDidCollapseElement(run: (event: { element: unknown }) => void) {
      branches.collapse = run;
    },
    focus: undefined as unknown,
    selection: [] as unknown[],
    visible: false,
    description: undefined as string | undefined,
    message: undefined as string | undefined,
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

  const tree = entityTree(
    {
      subscriptions: [],
      globalState: {
        get: (key: string) => saved.get(key),
        update: (key: string, value: unknown) => saved.set(key, value),
      },
    } as unknown as ExtensionContext,
    undefined,
    undefined,
    onCatalog,
  );
  const subscriptions: {
    ids: string[];
    send: (event: unknown) => void;
    stopped: boolean;
  }[] = [];
  const remote = (name: string) =>
    ({
      name,
      home: "https://" + name + ".test/",
      address: "https://" + name + ".test/",
      client: {
        async subscribe(
          _: string,
          { entity_ids: ids }: { entity_ids: string[] },
          send: (event: unknown) => void,
        ) {
          const sub = { ids, send, stopped: false };
          subscriptions.push(sub);
          return () => {
            sub.stopped = true;
          };
        },
      },
    }) as unknown as Remote;
  const data = {
    domainTitles: async () => ({ "component.switch.title": "Schakelaar" }),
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
    branches,
    view,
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
  const device = provider.getParent(leaf);
  assert.equal(
    provider.getTreeItem(device).command?.command,
    "spook.inspectTreeDevice",
  );
  assert.deepEqual(tree.selectedDevice(device), { id: "panel", name: "panel" });
  assert.equal(tree.selectedDevice(leaf), undefined);
  for (const name of ["panel", "deck", "north"]) {
    leaf = provider.getParent(leaf);
    assert.equal(provider.getTreeItem(leaf).label, name);
  }
  assert.equal(provider.getParent(leaf), undefined);
  tree.connect(h.remote("second"), h.data);
  await tree.load();
  assert.equal(tree.selected(original), undefined);
  assert.equal(tree.selectedDevice(device), undefined);
  assert.equal(tree.clicked(generation, id), undefined);
  assert.equal(provider.getTreeItem(original).command, undefined);
  assert.deepEqual(provider.getChildren(leaf), []);
});

test("a drop keeps the rows and what is open, marks the states as past and refreshes in place", async () => {
  const h = host();
  const remote = h.remote("first");
  let requests = 0;
  let current = states;
  const data = {
    ...h.data,
    entities: async () => {
      requests++;
      return current;
    },
  };
  h.tree.connect(remote, data);
  h.visible(true);
  await h.tree.load();
  await h.tree.reveal("switch.one");
  const leaf = h.revealed();
  const row = h.provider.getTreeItem(leaf);
  const roots = h.provider.getChildren();
  assert.match(String(row.description), /^off/);
  const asked = requests;

  const { home, name } = remote;
  const lost = { home, name, since: 0, state: "reconnecting" } as const;
  h.tree.connect(undefined, undefined, lost);
  assert.deepEqual(h.provider.getChildren(), roots);
  const past = h.provider.getTreeItem(leaf);
  assert.equal(past.id, row.id);
  assert.match(String(past.description), /^Was off/);
  assert.match(String(past.accessibilityInformation?.label), /Was off/);
  assert.equal(h.tree.selected(leaf), "switch.one");
  await h.tree.refresh(true);
  assert.equal(requests, asked, "nothing is asked while it is away");

  current = [{ id: "switch.one", state: "on" }, states[1]];
  h.tree.connect({ ...remote }, data);
  assert.deepEqual(h.provider.getChildren(), roots);
  assert.match(
    String(h.provider.getTreeItem(leaf).description),
    /^Was off/,
    "until the home answers, this is still the old state",
  );
  await h.tree.load();
  await h.tree.reveal("switch.one");
  const now = h.provider.getTreeItem(h.revealed());
  assert.equal(now.id, row.id, "the same row, so it stays open and selected");
  assert.match(String(now.description), /^on/);
});

test("a goodbye while the home is away empties the tree", async () => {
  const h = host();
  const remote = h.remote("first");
  h.tree.connect(remote, h.data);
  h.visible(true);
  await h.tree.load();
  const { home, name } = remote;
  h.tree.connect(undefined, undefined, {
    home,
    name,
    since: 0,
    state: "stopped",
  });
  assert.ok(h.provider.getChildren().length);
  h.tree.connect();
  assert.deepEqual(h.provider.getChildren(), []);
  assert.equal(h.tree.leaf("switch.one"), undefined);
  assert.equal(h.view.description, undefined);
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

test("a stale failure cannot replace a newer refresh result on the same home", async () => {
  const h = host();
  let rejectOlder!: (error: Error) => void;
  let request = Promise.resolve(states);
  h.tree.connect(h.remote("house"), { ...h.data, entities: () => request });
  h.visible(true);
  await h.tree.load();
  request = new Promise((_, reject) => {
    rejectOlder = reject;
  });
  const older = h.tree.refresh();
  request = Promise.resolve(states);
  await h.tree.refresh();
  const message = h.view.message;
  rejectOlder(new Error("stale"));
  await older;
  assert.equal(h.view.message, message);
  request = Promise.reject(new Error("current"));
  await h.tree.refresh();
  assert.match(h.view.message ?? "", /Could not load entities/);
});

for (const visible of [false, true]) {
  test(`a command gets the newer entities when the home changes while it loads, ${visible ? "visible" : "hidden"}`, async () => {
    const h = host();
    let finish!: (value: typeof states) => void;
    let request = new Promise<typeof states>((resolve) => {
      finish = resolve;
    });
    h.tree.connect(h.remote("house"), { ...h.data, entities: () => request });
    h.visible(visible);
    const command = h.tree.load();

    request = Promise.resolve([{ id: "light.new", state: "on" }]);
    const event = h.tree.refresh();
    finish(states);
    await event;

    const catalog = await command;
    assert.ok(catalog?.entities.has("light.new"));
    assert.equal(h.tree.leaf("light.new")?.entity?.state, "on");
  });
}

test("a command that waits for entities gets none from another home", async () => {
  const h = host();
  let finish!: (value: typeof states) => void;
  const request = new Promise<typeof states>((resolve) => {
    finish = resolve;
  });
  h.tree.connect(h.remote("house"), { ...h.data, entities: () => request });
  const command = h.tree.load();
  h.tree.connect(h.remote("next"), { ...h.data });
  finish(states);
  assert.equal(await command, undefined);
});

test("hiding the tree skips background inventory work unless an explicit load joined", async () => {
  for (const reveal of [false, true]) {
    const h = host();
    let requests = 0;
    h.visible(true);
    h.tree.connect(h.remote("house"), {
      ...h.data,
      entities: async () => (++requests === 1 ? [] : states),
    });
    await h.tree.load();
    h.changes.length = 0;
    const background = h.tree.refresh();
    h.visible(false);
    const explicit = reveal ? h.tree.load() : undefined;
    await background;
    assert.equal(requests, 2);
    if (reveal) {
      assert.ok(await explicit);
      await h.tree.reveal("switch.one");
      assert.equal(h.tree.selected(h.revealed()), "switch.one");
    } else {
      assert.deepEqual(h.changes, []);
      h.visible(true);
      await h.tree.load();
      assert.equal(h.tree.leaf("switch.one")?.entity?.state, "off");
    }
  }
});

test("reopening between skipping a hidden load and its cleanup still loads the tree", async () => {
  const h = host();
  h.tree.connect(h.remote("house"), h.data);
  h.visible(true);
  h.visible(false);
  // Let Promise.all settle and its hidden-view handler run before finally.
  await Promise.resolve();
  await Promise.resolve();
  h.visible(true);
  assert.ok(await h.tree.load());
  assert.equal(h.tree.leaf("switch.one")?.entity?.state, "off");
});

test("refresh domain names only when the translated titles change", async () => {
  const h = host(new Map([["spook.entityGrouping", "domain"]]));
  let title = "Switch";
  h.tree.connect(h.remote("house"), {
    ...h.data,
    domainTitles: async () => ({ "component.switch.title": title }),
  });
  const first = await h.tree.load();
  assert.equal(await h.tree.load(), first);
  title = "Schakelaar";
  await h.tree.load();
  const [domain] = h.provider.getChildren();
  assert.equal(h.provider.getTreeItem(domain).label, title);
});

test("a burst of watch updates refreshes both copies of each pinned entity without rebuilding the tree", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const h = host();
  const { tree, provider } = h;
  tree.connect(h.remote("house"), h.data);
  h.visible(true);
  await tree.load();
  tree.watchVisible(true);
  await tree.watched.toggle("switch.one");
  await tree.watched.toggle("switch.two");
  const pins = tree.watchPins();
  assert.deepEqual(pins.map(tree.selected), ["switch.one", "switch.two"]);
  assert.equal(provider.getParent(pins[0]), undefined);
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
  assert.ok(update.includes(leaf));
  assert.equal(provider.getTreeItem(leaf).description, "on");
  assert.equal(
    provider.getTreeItem(leaf).accessibilityInformation?.label,
    "switch.one, on, Watched",
  );
  assert.equal(provider.getTreeItem(pins[0]).description, "on");
  assert.equal(provider.getTreeItem(pins[1]).description, "off");
  tree.watchVisible(false);
  assert.equal(feed.stopped, true);
  await tree.watched.toggle("switch.two");
  assert.equal(tree.selected(pins[1]), undefined);
  assert.equal(tree.watchPins().length, 1);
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
  tree.watchVisible(true);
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
  assert.equal(reopened.provider.getTreeItem(domain).label, "Schakelaar");
  assert.match(
    reopened.provider.getTreeItem(domain).accessibilityInformation!.label,
    /^Schakelaar, domain, switch, \d+ entit/,
  );
});

test("floor and area use the configured registry icons", async () => {
  const h = host();
  h.tree.connect(h.remote("house"), {
    ...h.data,
    icons: async () =>
      new Map([
        ["mdi:home-floor-1", "M1 1L4 2"],
        ["mdi:sofa", "M2 2L5 3"],
      ]),
  });
  await h.tree.load();
  const [floor] = h.provider.getChildren();
  const [area] = h.provider.getChildren(floor);
  const icons = await Promise.all(
    [floor, area].map(async (node) => {
      const icon = (await h.provider.getTreeItem(node)).iconPath;
      assert.ok(icon && typeof icon === "object" && "dark" in icon);
      return String(icon.dark);
    }),
  );
  assert.notEqual(icons[0], icons[1]);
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

function chooseFilters(...keys: string[]) {
  window.showQuickPick = (
    items: { key: string }[],
    options: { canPickMany: boolean },
  ) => {
    assert.equal(options.canPickMany, true);
    return items.filter(({ key }) => keys.includes(key));
  };
}

test("filters prune empty branches, count visible rows and leave the full inventory available", async () => {
  const saved = new Map<string, unknown>();
  const h = host(saved);
  const { tree, provider } = h;
  const data = {
    ...h.data,
    targets: async () =>
      targetRegistry({
        floors: [{ id: "north" }],
        areas: [{ id: "deck", floor_id: "north", labels: ["outside"] }],
        devices: [{ id: "panel", area_id: "deck" }],
        entities: [
          {
            id: "switch.one",
            device_id: "panel",
            hidden: true,
            labels: ["lights"],
          },
          { id: "switch.two", device_id: "panel", disabled: true },
          { id: "light.three", device_id: "panel" },
          { id: "sensor.four", device_id: "panel" },
        ],
        labels: [{ id: "lights" }, { id: "outside" }],
      }),
    entities: async () => [
      states[0],
      { id: "light.three", state: "unavailable" },
      { id: "sensor.four", state: "unknown" },
    ],
  };
  tree.connect(h.remote("house"), data);
  const catalog = await tree.load();
  function counts() {
    return provider
      .getChildren()
      .map((node) => provider.getTreeItem(node).description);
  }
  assert.deepEqual(counts(), ["4"]);
  await tree.reveal("switch.one");
  assert.equal(provider.getTreeItem(h.revealed()).description, "off · Hidden");
  assert.match(
    provider.getTreeItem(h.revealed()).accessibilityInformation!.label,
    /switch.one, off, Hidden$/,
  );
  chooseFilters("hidden");
  await tree.filter();
  assert.equal(tree.selected(h.revealed()), undefined);
  assert.deepEqual(counts(), ["3"]);
  assert.equal(tree.leaf("switch.one")?.hidden, true);
  chooseFilters("hidden", "disabled", "unavailable");
  await tree.filter();
  assert.equal(h.view.description, "house · Filtered · 1 of 4");
  let [node] = provider.getChildren();
  for (const name of ["north", "deck", "panel"]) {
    assert.equal(provider.getTreeItem(node).label, name);
    assert.equal(provider.getTreeItem(node).description, "1");
    [node] = provider.getChildren(node);
  }
  assert.equal(tree.selected(node), "sensor.four");
  assert.equal(catalog?.roots[0].count, 4);
  for (const mode of ["label", "domain"]) {
    window.showQuickPick = (items: { mode: string }[]) =>
      items.find((x) => x.mode === mode);
    await tree.group();
    assert.deepEqual(counts(), ["1"]);
  }
  const reopened = host(saved);
  reopened.tree.connect(reopened.remote("house"), data);
  await reopened.tree.load();
  assert.equal(reopened.view.description, "house · Filtered · 1 of 4");
  window.showQuickPick = (items: { picked: boolean }[]) => {
    assert.ok(items.every((item) => item.picked));
    return undefined;
  };
  await tree.filter();
  assert.deepEqual(counts(), ["1"]);
  chooseFilters();
  await tree.filter();
  assert.equal(h.view.description, "house");
  assert.deepEqual(counts().sort(), ["1", "1", "2"]);
});

test("filtering unavailable entities tracks live Watch changes without removing pins or subscriptions", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const h = host();
  const { tree, provider } = h;
  tree.connect(h.remote("house"), h.data);
  h.visible(true);
  await tree.load();
  tree.watchVisible(true);
  await tree.watched.toggle("switch.one");
  const [pin] = tree.watchPins();
  const feed = h.subscriptions[0];
  chooseFilters("unavailable");
  await tree.filter();
  feed.send({ a: { "switch.one": { s: "unavailable" } } });
  t.mock.timers.tick(250);
  assert.equal(
    provider.getTreeItem(provider.getChildren()[0]).description,
    "1",
  );
  assert.equal(tree.selected(pin), "switch.one");
  assert.equal(provider.getTreeItem(pin).description, "Unavailable");
  assert.equal(feed.stopped, false);
  feed.send({ c: { "switch.one": { "+": { s: "on" } } } });
  t.mock.timers.tick(250);
  assert.equal(
    provider.getTreeItem(provider.getChildren()[0]).description,
    "2",
  );
  assert.equal(provider.getTreeItem(pin).description, "on");
  assert.equal(h.subscriptions.length, 1);
});

test("a late filter choice cannot cross a home switch", async () => {
  const h = host();
  h.tree.connect(h.remote("first"), h.data);
  await h.tree.load();
  chooseFilters("disabled");
  const pending = h.tree.filter();
  h.tree.connect(h.remote("next"), h.data);
  await pending;
  await h.tree.load();
  assert.equal(h.view.description, "next");
});

test("revealing a filtered entity offers a way back from an empty tree", async () => {
  const h = host();
  h.tree.connect(h.remote("house"), {
    ...h.data,
    entities: async () =>
      states.map(({ id }) => ({ id, state: "unavailable" })),
  });
  await h.tree.load();
  chooseFilters("unavailable");
  await h.tree.filter();
  assert.deepEqual(h.provider.getChildren(), []);
  assert.equal(h.view.description, "house · Filtered · 0 of 2");
  window.showInformationMessage = (message: string, choice: string) => {
    assert.match(message, /switch.one/);
    return choice;
  };
  chooseFilters();
  await h.tree.reveal("switch.one");
  assert.equal(h.tree.selected(h.revealed()), "switch.one");
});

test("ESPHome device rows keep their registry identity for browser navigation", async () => {
  const h = host();
  const id = "b".repeat(32);
  h.tree.connect(h.remote("first"), {
    ...h.data,
    targets: async () =>
      targetRegistry({
        devices: [{ id, name: "Porch", integrations: ["esphome"] }],
        entities: [{ id: "switch.one", device_id: id }],
      }),
  });
  h.visible(true);
  await h.tree.load();
  await h.tree.reveal("switch.one");
  const row = h.provider.getParent(h.revealed());
  assert.equal(h.provider.getTreeItem(row).contextValue, "spook.esphomeDevice");
  assert.deepEqual(h.tree.selectedDevice(row), { id, name: "Porch" });
});

test("filter counts and reveal reasons use distinct entities and current Watch states", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const h = host(
    new Map<string, unknown>([
      ["spook.entityGrouping", "label"],
      ["spook.entityFilters", ["hidden", "unavailable"]],
    ]),
  );
  h.tree.connect(h.remote("house"), {
    ...h.data,
    targets: async () =>
      targetRegistry({
        entities: [
          {
            id: "switch.one",
            labels: ["a", "b"],
            hidden: true,
            disabled: true,
          },
          { id: "switch.two" },
        ],
        labels: [{ id: "a" }, { id: "b" }],
      }),
  });
  await h.tree.load();
  h.tree.watchVisible(true);
  await h.tree.watched.toggle("switch.one");
  h.subscriptions[0].send({ a: { "switch.one": { s: "unavailable" } } });
  t.mock.timers.tick(250);
  const notices: string[] = [];
  window.showInformationMessage = (message: string, choice: string) => {
    notices.push(message);
    return choice;
  };
  const counts: string[][] = [];
  window.showQuickPick = (items: { description: string }[]) => {
    counts.push(items.map((item) => item.description));
    return undefined;
  };
  await h.tree.reveal("switch.one");
  assert.match(notices[0], /switch.one.*Hidden.*Unavailable/);
  assert.doesNotMatch(notices[0], /Disabled/);
  assert.deepEqual(counts[0], ["1 entity", "1 entity", "1 entity"]);
  assert.equal(h.revealed(), undefined);

  h.subscriptions[0].send({ c: { "switch.one": { "+": { s: "unknown" } } } });
  t.mock.timers.tick(250);
  await h.tree.reveal("switch.one");
  assert.match(notices[1], /switch.one.*Hidden/);
  assert.doesNotMatch(notices[1], /Unavailable|Disabled/);
  assert.deepEqual(counts[1], ["1 entity", "1 entity", "0 entities"]);
  assert.equal(h.subscriptions.length, 1);
});

test("reveal uses Watch changes before the debounced tree redraw", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const h = host(new Map([["spook.entityFilters", ["unavailable"]]]));
  h.tree.connect(h.remote("house"), h.data);
  await h.tree.load();
  h.tree.watchVisible(true);
  await h.tree.watched.toggle("switch.one");
  const notices: string[] = [];
  window.showInformationMessage = (message: string) => {
    notices.push(message);
  };
  const feed = h.subscriptions[0];
  feed.send({ a: { "switch.one": { s: "unavailable" } } });
  await h.tree.reveal("switch.one");
  assert.equal(h.revealed(), undefined);
  assert.match(notices[0], /Unavailable/);
  feed.send({ c: { "switch.one": { "+": { s: "on" } } } });
  await h.tree.reveal("switch.one");
  assert.equal(h.tree.selected(h.revealed()), "switch.one");
  assert.equal(notices.length, 1);
});

test("live updates only invalidate expanded label copies and reveal follows display order", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const h = host(new Map([["spook.entityGrouping", "label"]]));
  const { tree, provider } = h;
  tree.connect(h.remote("house"), h.data);
  h.visible(true);
  await tree.load();
  tree.watchVisible(true);
  await tree.watched.add("switch.one");
  const [lighting, outdoors] = provider.getChildren();
  const [feed] = h.subscriptions;
  h.changes.length = 0;
  feed.send({ a: { "switch.one": { s: "on" } } });
  t.mock.timers.tick(250);
  assert.deepEqual(h.changes, []);

  const [second] = provider.getChildren(outdoors);
  assert.equal(provider.getTreeItem(second).description, "on");
  assert.equal(provider.getChildren(outdoors)[0], second);
  feed.send({ c: { "switch.one": { "+": { s: "off" } } } });
  t.mock.timers.tick(250);
  assert.deepEqual(h.changes, [[second]]);

  await tree.reveal("switch.one");
  const first = h.revealed();
  assert.equal(provider.getParent(first), lighting);
  assert.equal(provider.getChildren(lighting)[0], first);
  assert.equal(provider.getTreeItem(first).description, "off");
  const before = h.changes.at(-1);
  feed.send({ c: { "switch.one": { "+": { s: "on" } } } });
  t.mock.timers.tick(250);
  assert.equal(h.changes.at(-1), before, "a row rests before the next change");
  t.mock.timers.tick(2000);
  assert.deepEqual(h.changes.at(-1), [second, first]);
});

test("filtered counts include collapsed labels without expanding or reloading them", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const h = host(
    new Map<string, unknown>([
      ["spook.entityGrouping", "label"],
      ["spook.entityFilters", ["unavailable"]],
    ]),
  );
  const { tree, provider } = h;
  tree.connect(h.remote("house"), h.data);
  h.visible(true);
  await tree.load();
  tree.watchVisible(true);
  await tree.watched.add("switch.one");
  const [lighting, outdoors] = provider.getChildren();
  assert.equal(h.view.description, "house · Filtered · 2 of 2");
  assert.equal(provider.getTreeItem(lighting).description, "1");
  assert.equal(provider.getTreeItem(outdoors).description, "2");
  const [feed] = h.subscriptions;
  h.changes.length = 0;
  feed.send({ a: { "switch.one": { s: "on" } } });
  t.mock.timers.tick(250);
  assert.deepEqual(h.changes, []);
  assert.equal(provider.getChildren()[0], lighting);
  feed.send({ c: { "switch.one": { "+": { s: "unavailable" } } } });
  t.mock.timers.tick(250);
  assert.deepEqual(h.changes, [undefined]);
  assert.deepEqual(provider.getChildren(lighting), []);
  assert.deepEqual(provider.getChildren(outdoors), []);
  assert.equal(h.view.description, "house · Filtered · 1 of 2");
  const [remaining] = provider.getChildren();
  assert.equal(provider.getTreeItem(remaining).label, "Outdoors");
  assert.deepEqual(provider.getChildren(remaining).map(tree.selected), [
    "switch.two",
  ]);
  assert.equal(h.subscriptions.length, 1);
});

test("filtering and revealing a later domain leave earlier collapsed branches unsorted", async () => {
  const h = host(
    new Map<string, unknown>([
      ["spook.entityGrouping", "domain"],
      ["spook.entityFilters", ["unavailable"]],
    ]),
  );
  const readings = [
    { id: "light.ten", name: "Light 10", state: "on" },
    { id: "light.two", name: "Light 2", state: "on" },
    { id: "light.one", name: "Light 1", state: "unavailable" },
    { id: "sensor.ten", name: "Sensor 10", state: "1" },
    { id: "sensor.two", name: "Sensor 2", state: "2" },
  ];
  h.data.entities = async () => readings;
  h.data.targets = async () => undefined;
  h.tree.connect(h.remote("house"), h.data);
  h.visible(true);
  const catalog = await h.tree.load();
  assert.ok(catalog);
  const [light, sensor] = catalog.groupedBy("domain");
  const [first, second] = h.provider.getChildren();
  assert.equal(h.provider.getTreeItem(first).description, "2");
  assert.equal(light.members[0].id, "light.ten");
  assert.equal(sensor.members[0].id, "sensor.ten");
  await h.tree.reveal("sensor.two");
  assert.equal(h.revealed(), h.provider.getChildren(second)[0]);
  assert.equal(light.members[0].id, "light.ten");
  assert.equal(await h.tree.load(), catalog);
  assert.deepEqual(h.provider.getChildren(first).map(h.tree.selected), [
    "light.two",
    "light.ten",
  ]);
});

test("the delayed registry event keeps the current move target after a local reload", async () => {
  const h = host();
  h.tree.connect(h.remote("first"), h.data);
  h.visible(true);
  await h.tree.load();
  await h.tree.reveal("switch.one");
  const source = h.revealed();
  const original = h.tree.location(source);
  assert.equal(original?.id, "switch.one");
  await h.tree.refresh();
  assert.equal(h.tree.location(source), original);
  h.tree.connect(h.remote("second"), h.data);
  assert.equal(h.tree.location(source), undefined);
});

test("rename follows a single tree selection and rejects stale or ambiguous targets", async () => {
  const h = host();
  h.tree.connect(h.remote("first"), h.data);
  h.visible(true);
  await h.tree.load();
  await h.tree.reveal("switch.one");
  const leaf = h.revealed();
  const device = h.provider.getParent(leaf);
  const area = h.provider.getParent(device);
  assert.equal(h.provider.getTreeItem(area).contextValue, "spook.area");
  assert.equal(await h.tree.renameTarget(), undefined);
  assert.equal(await h.tree.renameTarget(area), area);
  h.view.selection = [device];
  h.view.focus = leaf;
  assert.equal(await h.tree.renameTarget(), leaf);
  h.view.selection = [leaf, device];
  assert.equal(await h.tree.renameTarget(), undefined);
  assert.equal(await h.tree.renameTarget(leaf), undefined);
  h.view.selection = [leaf];
  h.tree.connect(h.remote("second"), h.data);
  await h.tree.load();
  assert.equal(await h.tree.renameTarget(), undefined);
  assert.equal(await h.tree.renameTarget(leaf), undefined);
});

test("rename accepts only current Watch pins while Devices and Entities is collapsed", async () => {
  const h = host();
  const { tree } = h;
  tree.connect(h.remote("first"), h.data);
  tree.watchVisible(true);
  await tree.watched.toggle("switch.one");
  const [pin] = tree.watchPins();
  assert.equal(await tree.renameTarget(pin), pin);
  assert.equal(tree.location(pin, true)?.id, "switch.one");
  assert.equal(tree.location(pin), undefined);
  await tree.watched.toggle("switch.one");
  assert.equal(await tree.renameTarget(pin), undefined);
  assert.equal(tree.location(pin, true), undefined);
});

test("open detail tabs can refresh a hidden tree without accepting partial registries", async () => {
  const members: string[][] = [];
  const h = host(undefined, (catalog) =>
    members.push(
      catalog.deviceDetails("panel")?.leaves.map((leaf) => leaf.id) ?? [],
    ),
  );
  let snapshot = registry;
  h.tree.connect(h.remote("first"), {
    ...h.data,
    targets: async () => snapshot,
  });
  await h.tree.refresh();
  assert.deepEqual(members, []);
  await h.tree.refresh(true);
  assert.deepEqual(members, [["switch.one", "switch.two"]]);
  snapshot = targetRegistry({ devices: [] });
  await h.tree.refresh(true);
  assert.equal(members.length, 1);
});

test("entity rows use Home Assistant domain and state icons when there is no override", async () => {
  const h = host();
  h.tree.connect(h.remote("house"), {
    ...h.data,
    domainIcon: async (source) => {
      assert.equal(typeof source !== "string" && source.state, "off");
      return "mdi:toggle-switch-off";
    },
    icons: async (names) => {
      assert.deepEqual(names, ["mdi:toggle-switch-off"]);
      return new Map([["mdi:toggle-switch-off", "M1 1L4 2"]]);
    },
  });
  await h.tree.load();
  await h.tree.reveal("switch.one");
  const icon = (await h.provider.getTreeItem(h.revealed())).iconPath;
  assert.ok(icon && typeof icon === "object" && "dark" in icon);
});

async function openedPanel(t: TestContext) {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const h = host();
  const { tree, provider } = h;
  tree.connect(h.remote("house"), {
    ...h.data,
    stateLabels: async () => (_, state) =>
      ({ on: "Aan", off: "Uit" })[state as "on"],
  });
  h.visible(true);
  await tree.load();
  const [floor] = provider.getChildren();
  const [area] = provider.getChildren(floor);
  const [device] = provider.getChildren(area);
  const [one, two] = provider.getChildren(device);
  h.changes.length = 0;
  t.mock.timers.tick(250);
  await Promise.resolve();
  return { ...h, floor, area, device, one, two };
}

test("only rows in open branches of a visible tree are live, in the words of the home", async (t) => {
  const h = await openedPanel(t);
  const { provider, subscriptions, one, two } = h;
  const text = (node: unknown) => provider.getTreeItem(node).description;
  assert.equal(subscriptions.length, 1, "one subscription for all of them");
  assert.deepEqual(subscriptions[0].ids, ["switch.one", "switch.two"]);
  assert.equal(text(one), "Uit");

  subscriptions[0].send({
    a: { "switch.one": { s: "off" }, "switch.two": { s: "off" } },
  });
  t.mock.timers.tick(150);
  assert.deepEqual(h.changes, [[two]], "only the row that changed is drawn");
  assert.equal(text(two), "Uit");
  assert.equal(h.tree.leaf("switch.two")?.entity?.state, "off");

  h.branches.collapse({ element: h.area });
  t.mock.timers.tick(250);
  assert.equal(subscriptions[0].stopped, true);
  assert.equal(subscriptions.length, 1, "nothing is open, so nothing is asked");
  assert.equal(text(two), "Uit", "what was heard last is not taken back");

  h.branches.expand({ element: h.area });
  t.mock.timers.tick(250);
  await Promise.resolve();
  assert.equal(subscriptions.length, 2);
  h.visible(false);
  assert.equal(subscriptions[1].stopped, true);
});

test("a busy row is drawn at most every two seconds, and always ends up right", async (t) => {
  const h = await openedPanel(t);
  const [feed] = h.subscriptions;
  feed.send({ a: { "switch.one": { s: "off" }, "switch.two": { s: "on" } } });
  t.mock.timers.tick(150);
  h.changes.length = 0;
  for (let i = 0; i < 40; i++) {
    feed.send({
      c: { "switch.one": { "+": { s: i % 2 ? "off" : "on", lc: i } } },
    });
    t.mock.timers.tick(100);
  }
  assert.equal(h.changes.length, 2);
  assert.ok(h.changes.every((rows) => Array.isArray(rows)));
  t.mock.timers.tick(2000);
  assert.equal(h.changes.length, 3);
  assert.equal(h.provider.getTreeItem(h.one).description, "Uit");
});

test("live rows say what was when the home is away, and follow again when it is back", async (t) => {
  const h = await openedPanel(t);
  const { tree, provider } = h;
  h.subscriptions[0].send({
    a: { "switch.one": { s: "on" }, "switch.two": { s: "on" } },
  });
  const home = "https://house.test/";
  tree.connect(undefined, undefined, {
    home,
    name: "house",
    since: 0,
    state: "reconnecting",
  });
  assert.equal(provider.getTreeItem(h.one).description, "Was Aan");
  t.mock.timers.tick(5000);
  assert.equal(h.subscriptions.length, 1);

  tree.connect(h.remote("house"), h.data);
  assert.equal(provider.getTreeItem(h.one).description, "Was Aan");
  await tree.load();
  assert.equal(provider.getTreeItem(h.one).description, undefined);
  let node = provider.getChildren()[0];
  for (let depth = 0; depth < 3; depth++) [node] = provider.getChildren(node);
  assert.equal(provider.getTreeItem(node).description, "off");
  t.mock.timers.tick(250);
  assert.equal(h.subscriptions.length, 2);

  tree.connect();
  assert.equal(tree.leaf("switch.one"), undefined);
});
