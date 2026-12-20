import { accessible } from "../../accessibility.ts";
import {
  EventEmitter,
  ThemeIcon,
  TreeItem,
  TreeItemCollapsibleState,
  window,
  type ExtensionContext,
} from "vscode";
import type { Remote } from "../../../connection/session.ts";
import type { DomainTitles } from "../../home/domain-names.ts";
import type { HomeData } from "../../home/home-data.ts";
import { targetCard } from "../../hover/hover-card.ts";
import { cardMarkdown } from "../../hover/hover-markdown.ts";
import { display } from "../inspection/attributes.ts";
import { reading, watchReading } from "../../watch/reading.ts";
import { definitionSource } from "../../navigation/entities/identity.ts";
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
  filteredCount?: number;
};
const icons = {
  floor: "layers",
  area: "location",
  device: "device-desktop",
  group: "folder",
  domain: "symbol-namespace",
  label: "tag",
};

const filterKey = "spook.entityFilters";
const filters = [
  { key: "hidden", label: "Hidden", description: "Hidden in Home Assistant" },
  {
    key: "disabled",
    label: "Disabled",
    description: "Disabled in the entity registry",
  },
  {
    key: "unavailable",
    label: "Unavailable",
    description: "Current state is unavailable",
  },
] as const;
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
function hierarchy(roots: Branch[], include?: (entry: Leaf) => boolean) {
  const nodes = new WeakSet<Node>();
  const leaves = new Map<string, Node[]>();
  // Filter counts must include collapsed branches. Keep membership separate
  // from the live-update index, which only contains rows requested by VS Code.
  const visible = new Set<string>();
  const counts = new Map<Branch, number>();
  function count(branch: Branch, accepts: (entry: Leaf) => boolean) {
    let total = 0;
    for (const child of branch.members) {
      if (child.kind !== "entity") total += count(child, accepts);
      else if (accepts(child)) {
        visible.add(child.id);
        total++;
      }
    }
    counts.set(branch, total);
    return total;
  }
  if (include) for (const root of roots) count(root, include);

  function rows(values: (Branch | Leaf)[], parent?: Node) {
    const result: Node[] = [];
    for (const value of values) {
      const total = value.kind === "entity" ? undefined : counts.get(value);
      if (
        total === 0 ||
        (include && value.kind === "entity" && !visible.has(value.id))
      )
        continue;
      const path = (parent?.path ?? "home") + "/" + value.kind + "/" + value.id;
      const node: Node = { path, value, parent };
      nodes.add(node);
      if (value.kind === "entity") {
        const copies = leaves.get(value.id);
        if (copies) copies.push(node);
        else leaves.set(value.id, [node]);
      } else if (total !== undefined) node.filteredCount = total;
      result.push(node);
    }
    return result;
  }

  const top = rows(roots);
  function children(node: Node) {
    if (node.value.kind === "entity") return [];
    return (node.children ??= rows(node.value.children, node));
  }

  // Reveal the first appearance in display order, even if a different label
  // was expanded first. Find its branch without allocating unrelated rows.
  function find(id: string) {
    if (include && !visible.has(id)) return;
    function contains(value: Branch | Leaf): boolean {
      return value.kind === "entity"
        ? value.id === id
        : value.members.some(contains);
    }
    let node = top.find((row) => contains(row.value));
    while (node && node.value.kind !== "entity")
      node = children(node).find((row) => contains(row.value));
    return node;
  }
  return { roots: top, leaves, nodes, children, find, visible };
}

// Translation responses expire independently of the entity and registry caches.
function sameTitles(before: DomainTitles, after: DomainTitles) {
  if (before === after) return true;
  if (!before || !after) return false;
  const keys = Object.keys(before);
  return (
    keys.length === Object.keys(after).length &&
    keys.every((key) => before[key] === after[key])
  );
}

export function entityTree(context: ExtensionContext) {
  const changes = new EventEmitter<Node | Node[] | undefined>();
  const excluded = context.globalState.get(filterKey);
  let exclusions = new Set(
    filters
      .filter(({ key }) => Array.isArray(excluded) && excluded.includes(key))
      .map(({ key }) => key),
  );
  const saved = context.globalState.get(groupingKey);
  let grouping: Grouping =
    groupings.find((g) => g.mode === saved)?.mode ?? "location";
  let resolveIcon = documentIcons(undefined);
  let catalog: Catalog | undefined;
  let watchRegistry: Awaited<ReturnType<HomeData["targets"]>>;
  let watchRequest: ReturnType<HomeData["targets"]> | undefined;
  let tree = hierarchy([]);
  let active: Remote | undefined;
  let data: HomeData | undefined;
  let generation = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const watched = watchList(context.globalState, redraw);
  const watchChanges = new EventEmitter<void>();
  let watchVisible = false;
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
    const integrations = watchRegistry?.lookup("entity", id)?.integrations;
    const pin: Leaf = {
      ...(item ?? { id, kind: "entity", name: id, search: id, labels: [] }),
      source: definitionSource(id, integrations),
      integrations,
    };
    const states = watched.states();
    if (!states.has(id)) return pin;
    const entity = states.get(id);
    return { ...pin, entity, name: entity?.name ?? pin.name };
  }

  // Watch can be visible without Entities. Its live feed already has the
  // pinned states, so only fetch the registry to identify YAML platforms.
  async function watchItem(node: Node, linked: boolean) {
    const id = selected(node);
    if (
      linked &&
      watchVisible &&
      data &&
      id &&
      definitionSource(id) !== "managed" &&
      !watchRegistry
    ) {
      const request = (watchRequest ??= data.targets().catch(() => undefined));
      const registry = await request;
      if (request === watchRequest) watchRegistry = registry;
    }
    return item(node);
  }

  function valid(node: Node) {
    return tree.nodes.has(node) || pins.get(node.value.id) === node;
  }

  function item(node: Node) {
    if (!valid(node)) return new TreeItem("Disconnected");
    const { value, path } = node;
    if (value.kind !== "entity") {
      const name = display(value.name);
      const root = new TreeItem(name, TreeItemCollapsibleState.Collapsed);
      root.id = path;
      if (value.kind === "device")
        root.contextValue = value.esphome
          ? "spook.esphomeDevice"
          : "spook.device";
      if (value.kind === "domain")
        root.tooltip = value.name + " (" + value.id + ")";
      root.iconPath = new ThemeIcon(icons[value.kind]);
      const count = node.filteredCount ?? value.count;
      root.description = String(count);
      root.accessibilityInformation = accessible(
        name,
        value.kind !== "group" &&
          (value.esphome ? "ESPHome device" : value.kind),
        value.kind === "domain" && name !== value.id && value.id,
        count + (count === 1 ? " entity" : " entities"),
      );
      return root;
    }
    const entry = leaf(value.id) ?? value;
    const pinned = pins.has(entry.id);
    const name = display(entry.name);
    const row = new TreeItem(name);
    row.id = path;
    row.contextValue = pinned ? "spook.watched" : "spook.entity";
    if (entry.source === "managed") row.contextValue += ".managed";
    else if (
      entry.source &&
      (entry.source !== "helper" || entry.entity?.editable === false)
    )
      row.contextValue += ".yaml";
    const state =
      pins.get(entry.id) === node ? watchReading(entry) : reading(entry);
    row.description = entry.hidden ? state + " · Hidden" : state;
    row.accessibilityInformation = accessible(
      name,
      name !== entry.id && entry.id,
      row.description,
      pinned && "Watched",
    );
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
        if (!node) return tree.roots;
        return valid(node) ? tree.children(node) : [];
      },
    },
  });

  // Refresh only watched rows during a burst of state changes. A full
  // refresh would disturb expansion, selection and drag operations.
  function redraw() {
    const ids = watched.ids();
    if (ids.length !== pins.size || ids.some((id) => !pins.has(id))) {
      pins.clear();
      for (const id of ids)
        pins.set(id, {
          path: "watch/" + id,
          value: leaf(id)!,
        });
      if (exclusions.has("unavailable") && catalog) regroup();
      else changes.fire(undefined);
      watchChanges.fire();
      return;
    }
    if (
      (!view.visible && !watchVisible && !exclusions.has("unavailable")) ||
      timer
    )
      return;
    timer = setTimeout(() => {
      timer = undefined;
      watchChanges.fire();
      if (exclusions.has("unavailable")) {
        for (const id of pins.keys()) {
          const entry = catalog?.entities.get(id);
          if (entry && include(entry) !== tree.visible.has(id))
            return regroup();
        }
      }
      if (!view.visible || !pins.size) return;
      const updated = [...pins.keys()].flatMap(
        (id) => tree.leaves.get(id) ?? [],
      );
      if (updated.length) changes.fire(updated);
    }, 150);
  }

  function matches(entry: Leaf, key: (typeof filters)[number]["key"]) {
    if (key !== "unavailable") return !!entry[key];
    const states = watched.states();
    const entity = states.has(entry.id) ? states.get(entry.id) : entry.entity;
    return entity?.state === "unavailable";
  }

  function include(entry: Leaf) {
    for (const key of exclusions) if (matches(entry, key)) return false;
    return true;
  }

  function regroup() {
    tree = hierarchy(
      catalog?.groupedBy(grouping) ?? [],
      exclusions.size ? include : undefined,
    );
    view.description =
      exclusions.size && catalog && active
        ? active.name +
          " · Filtered · " +
          tree.visible.size +
          " of " +
          catalog.entities.size
        : active?.name;
    changes.fire(undefined);
  }

  async function filter() {
    const expected = generation;
    const result = await window.showQuickPick(
      filters.map((option) => {
        // Count each entity once even when listed under several labels.
        let count = 0;
        if (catalog)
          for (const entry of catalog.entities.values())
            if (matches(entry, option.key)) count++;
        return {
          ...option,
          description: catalog
            ? count === 1
              ? "1 entity"
              : count + " entities"
            : undefined,
          detail: option.description,
          picked: exclusions.has(option.key),
        };
      }),
      {
        title: "Hide in Entity Tree",
        placeHolder:
          "Select which entities to hide. Clear all to show every entity. Watch is unchanged.",
        canPickMany: true,
      },
    );
    if (!result || expected !== generation) return;
    exclusions = new Set(result.map(({ key }) => key));
    regroup();
    await context.globalState.update(filterKey, [...exclusions]);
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

  let pending:
    { result: Promise<Catalog | undefined>; explicit: boolean } | undefined;
  let previous: Awaited<ReturnType<HomeData["entities"]>> | undefined;
  let previousRegistry: Awaited<ReturnType<HomeData["targets"]>>;
  let previousTitles: DomainTitles;
  function load(explicit: boolean) {
    const source = data;
    if (!source) return;
    if (pending) {
      // Commands such as Find Entity may need the catalog even if Home closes.
      pending.explicit ||= explicit;
      return pending.result;
    }
    const request = Promise.all([
      source.targets(),
      source.entities(),
      source.domainTitles(),
    ])
      .then(([registry, states, titles]) => {
        if (request !== pending?.result || source !== data) return;
        if (!view.visible && !pending.explicit) {
          // A reveal can join before finally runs. Never share a skipped load.
          pending = undefined;
          return;
        }
        if (
          previous !== states ||
          previousRegistry !== registry ||
          !sameTitles(previousTitles, titles)
        ) {
          watchRegistry = registry;
          watchRequest = undefined;
          previousRegistry = registry;
          previous = states;
          catalog = inventory(registry, states, titles);
          regroup();
          if (watchVisible && pins.size) watchChanges.fire();
        }
        previousTitles = titles;
        view.message = !registry?.complete
          ? "Entity registry information is incomplete."
          : undefined;
        return catalog;
      })
      .catch((error) => {
        if (request === pending?.result && view.visible)
          view.message = "Could not load entities. Refresh to try again.";
        throw error;
      })
      .finally(() => {
        if (pending?.result === request) pending = undefined;
      });
    pending = { result: request, explicit };
    return request;
  }

  async function refresh() {
    if (!view.visible || !data) return;
    // The request reports failures to the view. Explicit callers still reject.
    await load(false)?.catch(() => undefined);
  }
  function visibility() {
    if (view.visible) void refresh();
  }
  context.subscriptions.push(
    view,
    changes,
    watched,
    watchChanges,
    view.onDidChangeVisibility(visibility),
    {
      dispose() {
        clearTimeout(timer);
        data = undefined;
        active = undefined;
        pending = undefined;
        watchRequest = undefined;
        watchRegistry = undefined;
        generation++;
        tree = hierarchy([]);
        pins.clear();
      },
    },
  );
  return {
    load: () => load(true),
    group,
    filter,
    leaf,
    watched,
    watchChanges: watchChanges.event,
    watchPins: () => watched.ids().flatMap((id) => pins.get(id) ?? []),
    watchItem,
    watchVisible(value: boolean) {
      watchVisible = value;
      if (!value) watchRequest = undefined;
      watched.visible(value);
    },
    selected,
    selectedDevice(value: unknown) {
      const node = value as Node;
      if (node?.value?.kind === "device" && valid(node))
        return { id: node.value.id, name: node.value.name };
    },
    refresh() {
      pending = undefined;
      previous = undefined;
      watchRequest = undefined;
      watchRegistry = undefined;
      if (watchVisible && pins.size) watchChanges.fire();
      return refresh();
    },
    reload() {
      data?.invalidateTargets();
      pending = undefined;
      return refresh();
    },
    async reveal(id: string) {
      const entry = catalog?.entities.get(id);
      // Watch updates can precede their debounced tree refresh.
      if (entry && exclusions.size && include(entry) !== tree.visible.has(id))
        regroup();
      if (entry && exclusions.size && !tree.visible.has(id)) {
        const expected = generation;
        const reasons = filters
          .filter(({ key }) => exclusions.has(key) && matches(entry, key))
          .map(({ label }) => label);
        const choice = await window.showInformationMessage(
          id +
            " matches the " +
            new Intl.ListFormat("en").format(reasons) +
            (reasons.length === 1 ? " filter." : " filters."),
          "Filter Entities…",
        );
        if (!choice || expected !== generation) return;
        await filter();
        if (expected !== generation) return;
      }
      const node = tree.find(id);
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
      watchRequest = undefined;
      watchRegistry = undefined;
      previousRegistry = undefined;
      previousTitles = undefined;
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
