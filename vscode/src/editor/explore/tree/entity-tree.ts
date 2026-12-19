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
import { documentIcons } from "../../workspace/icons/document-icons.ts";
import {
  inventory,
  type Branch,
  type Leaf,
  type Grouping,
} from "./inventory.ts";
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
  domain: "symbol-namespace",
  label: "tag",
};

const groupingKey = "spook.entityGrouping";
const groupings = [
  {
    mode: "location",
    label: "Location",
    description: "Floor, area and device",
  },
  {
    mode: "domain",
    label: "Domain",
    description: "light, sensor, switch and more",
  },
  {
    mode: "label",
    label: "Label",
    description: "Includes labels inherited from devices and areas",
  },
] as const;

// A device may span several areas, and an entity can appear under many labels.
// Each appearance needs a stable path and must receive watch updates.
function hierarchy(roots: Branch[]) {
  const nodes = new WeakSet<Node>();
  const leaves = new Map<string, Node[]>();
  function visit(value: Branch | Leaf, parent?: Node): Node {
    const path = (parent?.path ?? "home") + "/" + value.kind + "/" + value.id;
    const node: Node = { path, value, parent };
    nodes.add(node);
    if (value.kind === "entity") {
      const rows = leaves.get(value.id);
      if (rows) rows.push(node);
      else leaves.set(value.id, [node]);
    } else node.children = value.children.map((child) => visit(child, node));
    return node;
  }
  return { roots: roots.map((root) => visit(root)), leaves, nodes };
}

export function entityTree(context: ExtensionContext) {
  const changes = new EventEmitter<Node | Node[] | undefined>();
  const saved = context.globalState.get(groupingKey);
  let grouping: Grouping =
    groupings.find((g) => g.mode === saved)?.mode ?? "location";
  let resolveIcon = documentIcons(undefined);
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
    if (valid(node)) return id;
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
    const fallback = entry.disabled
      ? "circle-slash"
      : !entry.entity || entry.entity.state === "unavailable"
        ? "warning"
        : pinned
          ? "pinned"
          : "symbol-property";
    row.tooltip = cardMarkdown(targetCard("entity", entry, entry.entity));
    if (selected(node))
      row.command = {
        command: "spook.inspectTreeEntity",
        title: "Inspect Entity",
        arguments: [generation, entry.id],
      };
    if (entry.entity?.icon && data?.icons)
      return resolveIcon(entry.entity.icon, fallback).then((icon) => {
        if (!valid(node)) return new TreeItem("Disconnected");
        row.iconPath = icon;
        return row;
      });
    row.iconPath = new ThemeIcon(fallback);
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
        for (const row of tree.leaves.get(id) ?? []) updated.push(row);
      }
      changes.fire(updated);
    }, 150);
  }

  function regroup() {
    tree = hierarchy(catalog?.groupedBy(grouping) ?? []);
    changes.fire(undefined);
  }

  async function group() {
    const expected = generation;
    const result = await window.showQuickPick(
      groupings.map((option) => ({
        ...option,
        description:
          option.mode === grouping
            ? "Current · " + option.description
            : option.description,
      })),
      { title: "Group Entities By" },
    );
    if (!result || expected !== generation || result.mode === grouping) return;
    grouping = result.mode;
    regroup();
    await context.globalState.update(groupingKey, grouping);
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
          regroup();
        }
        view.message = !registry?.complete
          ? "Entity registry information is incomplete."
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
        generation++;
        tree = hierarchy([]);
        pins.clear();
      },
    },
  );
  return {
    load,
    group,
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
      const node = tree.leaves.get(id)?.[0] ?? pins.get(id);
      if (node) await view.reveal(node, { select: true, focus: true });
    },
    clicked(expected: number, id: string) {
      return generation === expected ? leaf(id) : undefined;
    },
    connect(remote?: Remote, source?: HomeData) {
      if (remote === active) return;
      active = remote;
      data = source;
      resolveIcon = documentIcons(source?.icons);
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
