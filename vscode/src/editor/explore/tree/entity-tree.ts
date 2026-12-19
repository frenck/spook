import {
  EventEmitter,
  ThemeIcon,
  TreeItem,
  TreeItemCollapsibleState,
  window,
  type ExtensionContext,
} from "vscode";
import type { Remote } from "../../../connection/session.ts";
import type { HomeData } from "../../home/home-data.ts";
import { targetCard } from "../../hover/hover-card.ts";
import { cardMarkdown } from "../../hover/hover-markdown.ts";
import { display } from "../inspection/attributes.ts";
import { reading } from "../entity-picker.ts";
import { inventory, type Branch, type Leaf } from "./inventory.ts";
import { entityDrag } from "./entity-drop.ts";
import { watchList } from "./watch.ts";

type Catalog = ReturnType<typeof inventory>;
type Node = {
  path: string;
  value: Branch | Leaf;
  parent?: Node;
  children?: Node[];
};
const icons = {
  floor: "layers",
  area: "location",
  device: "device-desktop",
  group: "folder",
};

// Tree item IDs include the parent. A device can appear in several areas
// when individual entities override their device's area.
function hierarchy(roots: Branch[]) {
  const nodes = new WeakSet<Node>();
  const leaves = new Map<string, Node>();
  function visit(value: Branch | Leaf, parent?: Node): Node {
    const path = (parent?.path ?? "home") + "/" + value.kind + "/" + value.id;
    const node: Node = { path, value, parent };
    nodes.add(node);
    if (value.kind === "entity") leaves.set(value.id, node);
    else node.children = value.children.map((child) => visit(child, node));
    return node;
  }
  return { roots: roots.map((root) => visit(root)), leaves, nodes };
}

export function entityTree(context: ExtensionContext) {
  const changes = new EventEmitter<Node | Node[] | undefined>();
  let catalog: Catalog | undefined;
  let tree = hierarchy([]);
  let active: Remote | undefined;
  let data: HomeData | undefined;
  let generation = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const watched = watchList(context.globalState, redraw);
  const watchRoot: Node = {
    path: "watch",
    value: {
      kind: "group",
      id: "watch",
      name: "Watching",
      children: [],
      count: 0,
    },
  };
  const pins = new Map<string, Node>();

  function selected(value: unknown) {
    const node = value as Node;
    if (node?.value?.kind !== "entity") return;
    const id = node.value.id;
    if (pins.get(id) === node || tree.leaves.get(id) === node) return id;
  }

  function leaf(id: string): Leaf | undefined {
    const item = catalog?.entities.get(id);
    if (!watched.ids().includes(id)) return item;
    const fallback: Leaf = item ?? {
      id,
      kind: "entity",
      name: id,
      search: id,
      labels: [],
    };
    const states = watched.states();
    if (!states.has(id)) return fallback;
    const entity = states.get(id);
    return { ...fallback, entity, name: entity?.name ?? fallback.name };
  }

  function valid(node: Node) {
    return (
      node === watchRoot ||
      tree.nodes.has(node) ||
      pins.get(node.value.id) === node
    );
  }

  function item(node: Node) {
    if (!valid(node)) return new TreeItem("Disconnected");
    const { value, path } = node;
    if (node === watchRoot) {
      const root = new TreeItem("Watching", TreeItemCollapsibleState.Expanded);
      root.id = path;
      root.iconPath = new ThemeIcon("eye");
      root.description = watched.ids().length + " · " + watched.status();
      return root;
    }
    if (value.kind !== "entity") {
      const root = new TreeItem(
        display(value.name),
        TreeItemCollapsibleState.Collapsed,
      );
      root.id = path;
      root.iconPath = new ThemeIcon(icons[value.kind]);
      root.description = String(value.count);
      return root;
    }
    const entry = leaf(value.id) ?? value;
    const pinned = pins.has(entry.id);
    const row = new TreeItem(display(entry.name));
    row.id = path;
    row.contextValue = pinned ? "spook.watched" : "spook.entity";
    row.description = reading(entry);
    row.iconPath = new ThemeIcon(
      entry.disabled
        ? "circle-slash"
        : !entry.entity || entry.entity.state === "unavailable"
          ? "warning"
          : pinned
            ? "pinned"
            : "symbol-property",
    );
    row.tooltip = cardMarkdown(targetCard("entity", entry, entry.entity));
    if (selected(node))
      row.command = {
        command: "spook.inspectTreeEntity",
        title: "Inspect Entity",
        arguments: [generation, entry.id],
      };
    return row;
  }

  const view = window.createTreeView<Node>("spook.entities", {
    canSelectMany: true,
    dragAndDropController: entityDrag(() => active, selected),
    treeDataProvider: {
      onDidChangeTreeData: changes.event,
      getTreeItem: item,
      getParent: (node) => (valid(node) ? node.parent : undefined),
      getChildren(node) {
        if (!node) return pins.size ? [watchRoot, ...tree.roots] : tree.roots;
        if (!valid(node)) return [];
        return node === watchRoot ? [...pins.values()] : (node.children ?? []);
      },
    },
  });

  // Refresh only watched rows during a burst of state changes. A full
  // refresh would disturb expansion, selection and drag operations.
  let previousStatus = watched.status();
  function redraw() {
    const ids = watched.ids();
    if (ids.length !== pins.size || ids.some((id) => !pins.has(id))) {
      previousStatus = watched.status();
      pins.clear();
      for (const id of ids)
        pins.set(id, {
          path: "watch/" + id,
          value: leaf(id)!,
          parent: watchRoot,
        });
      changes.fire(undefined);
      return;
    }
    if (!view.visible || timer) return;
    timer = setTimeout(() => {
      timer = undefined;
      if (!view.visible || !pins.size) return;
      const updated: Node[] = [];
      if (previousStatus !== watched.status()) updated.push(watchRoot);
      previousStatus = watched.status();
      for (const [id, pin] of pins) {
        updated.push(pin);
        const row = tree.leaves.get(id);
        if (row) updated.push(row);
      }
      changes.fire(updated);
    }, 150);
  }

  let pending: Promise<Catalog | undefined> | undefined;
  let previous: Awaited<ReturnType<HomeData["entities"]>> | undefined;
  let previousRegistry: Awaited<ReturnType<HomeData["targets"]>>;
  function load() {
    const source = data;
    if (!source) return;
    if (pending) return pending;
    const request = Promise.all([source.targets(), source.entities()])
      .then(([registry, states]) => {
        if (request !== pending || source !== data) return;
        if (previous !== states || previousRegistry !== registry) {
          previousRegistry = registry;
          previous = states;
          catalog = inventory(registry, states);
          tree = hierarchy(catalog.roots);
          changes.fire(undefined);
        }
        view.message = !registry?.complete
          ? "Location information is incomplete."
          : undefined;
        return catalog;
      })
      .finally(() => {
        if (pending === request) pending = undefined;
      });
    pending = request;
    return request;
  }

  async function refresh() {
    if (!view.visible || !data) return;
    const source = data;
    try {
      await load();
    } catch {
      if (source === data)
        view.message = "Could not load entities. Refresh to try again.";
    }
  }
  function visibility() {
    watched.visible(view.visible);
    if (view.visible) void refresh();
  }
  context.subscriptions.push(
    view,
    changes,
    watched,
    view.onDidChangeVisibility(visibility),
    {
      dispose() {
        clearTimeout(timer);
        data = undefined;
        active = undefined;
        pending = undefined;
      },
    },
  );
  return {
    load,
    leaf,
    watched,
    selected,
    refresh() {
      pending = undefined;
      previous = undefined;
      return refresh();
    },
    reload() {
      data?.invalidateTargets();
      pending = undefined;
      return refresh();
    },
    async reveal(id: string) {
      const node = tree.leaves.get(id) ?? pins.get(id);
      if (node) await view.reveal(node, { select: true, focus: true });
    },
    clicked(expected: number, id: string) {
      return generation === expected ? leaf(id) : undefined;
    },
    connect(remote?: Remote, source?: HomeData) {
      if (remote === active) return;
      active = remote;
      data = source;
      generation++;
      catalog = undefined;
      previousRegistry = undefined;
      previous = undefined;
      pending = undefined;
      tree = hierarchy([]);
      pins.clear();
      view.description = remote?.name;
      view.message = undefined;
      watched.connect(remote);
      changes.fire(undefined);
      visibility();
    },
  };
}
