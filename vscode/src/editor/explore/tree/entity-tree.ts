import {
  EventEmitter,
  type ExtensionContext,
  ThemeIcon,
  TreeItem,
  TreeItemCollapsibleState,
  window,
} from "vscode";

import { type Away, wasState } from "../../../connection/away.ts";
import { homeName, onHomeNames } from "../../../connection/home-name.ts";
import type { Remote } from "../../../connection/session.ts";
import { countText, locale, t } from "../../../i18n.ts";
import { accessible } from "../../accessibility.ts";
import { sidebarVoice } from "../../away-notice.ts";
import { focusedTreeItem } from "../../focused-tree-item.ts";
import type { DomainTitles } from "../../home/domain-names.ts";
import type { HomeData } from "../../home/home-data.ts";
import { targetCard } from "../../hover/hover-card.ts";
import { cardMarkdown } from "../../hover/hover-markdown.ts";
import { definitionSource } from "../../navigation/entities/identity.ts";
import {
  spokenReading,
  type StateLabel,
  watchReading,
} from "../../watch/reading.ts";
import { documentIcons } from "../../workspace/icons/document-icons.ts";
import { entityIcon } from "../entity-icon.ts";
import { display } from "../inspection/attributes.ts";
import { entityDrag, type LocationDrop } from "./entity-drop.ts";
import {
  type Branch,
  type Grouping,
  inventory,
  type Leaf,
} from "./inventory.ts";
import { liveLimit, openRows } from "./open-rows.ts";
import { rowPace } from "./row-pace.ts";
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
  {
    key: "hidden",
    label: t("Hidden"),
    description: t("Hidden in Home Assistant"),
  },
  {
    key: "disabled",
    label: t("Disabled"),
    description: t("Disabled in the entity registry"),
  },
  {
    key: "unavailable",
    label: t("Unavailable"),
    description: t("Current state is unavailable"),
  },
] as const;
const groupingKey = "spook.entityGrouping";
const groupings = [
  {
    mode: "location",
    label: t("Location"),
    description: t("Floor, area and device"),
  },
  {
    mode: "domain",
    label: t("Domain"),
    description: t("light, sensor, switch and more"),
  },
  {
    mode: "label",
    label: t("Label"),
    description: t("Includes labels inherited from devices and areas"),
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

  // What VS Code asked for and did not close since, from top to bottom.
  const open = new Set<Node>();
  function shown() {
    const ids = new Set<string>();
    function walk(rows: Node[]) {
      for (const node of rows) {
        const { value } = node;
        if (value.kind !== "entity") {
          if (open.has(node)) walk(children(node));
        } else if (!value.disabled) ids.add(value.id);
      }
    }
    walk(top);
    return ids;
  }

  return { roots: top, leaves, nodes, children, find, visible, open, shown };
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

export function entityTree(
  context: ExtensionContext,
  welcomeVisible?: (visible: boolean) => void,
  move?: LocationDrop,
  onCatalog?: (catalog: Catalog) => void,
) {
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
  // While the home is away, this is still the connection that filled the rows.
  let active: Remote | undefined;
  let away: Away | undefined;
  // The states are from before a lost connection, until fresh ones are in.
  let past = false;
  let data: HomeData | undefined;
  let generation = 0;
  let label: StateLabel | undefined;
  // What the last read of the home had to say, if anything.
  let trouble: string | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const pace = rowPace((ids) => {
    if (!view.visible) return;
    const rows = ids.flatMap((id) => tree.leaves.get(id) ?? []);
    if (rows.length) changes.fire(rows);
  });
  const rows = openRows(
    () => tree.shown(),
    (id) => catalog?.entities.get(id)?.entity,
    touch,
    tell,
  );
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

  // Rows on the screen and watched rows are newer than the last read.
  function current(id: string) {
    const states = watched.states();
    if (states.has(id)) return states.get(id);
    return rows.has(id) ? rows.entity(id) : catalog?.entities.get(id)?.entity;
  }

  function heard(id: string) {
    return watched.states().has(id) || rows.has(id);
  }

  function withState(item: Leaf): Leaf {
    if (!heard(item.id)) return item;
    const entity = current(item.id);
    return { ...item, entity, name: entity?.name ?? item.name };
  }

  function leaf(id: string): Leaf | undefined {
    const item = catalog?.entities.get(id);
    if (!watched.ids().includes(id)) return item && withState(item);
    const integrations = watchRegistry?.lookup("entity", id)?.integrations;
    return withState({
      ...(item ?? { id, kind: "entity", name: id, search: id, labels: [] }),
      source: definitionSource(id, integrations),
      integrations,
    });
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
    if (!valid(node)) return new TreeItem(t("Disconnected"));
    const { value, path } = node;
    if (value.kind !== "entity") {
      const name = display(value.name);
      const root = new TreeItem(name, TreeItemCollapsibleState.Collapsed);
      root.id = path;
      if (
        value.kind === "floor" ||
        value.kind === "area" ||
        value.kind === "label"
      )
        root.contextValue = "spook." + value.kind;
      if (value.kind === "device" && valid(node))
        root.command = {
          command: "spook.inspectTreeDevice",
          title: t("Inspect Device"),
          arguments: [node],
        };
      if (value.kind === "device")
        root.contextValue = value.esphome
          ? "spook.esphomeDevice"
          : "spook.device";
      if (value.kind === "domain")
        root.tooltip = value.name + " (" + value.id + ")";
      const count = node.filteredCount ?? value.count;
      root.description = String(count);
      root.accessibilityInformation = accessible(
        name,
        value.kind !== "group" &&
          (value.esphome ? "ESPHome device" : value.kind),
        value.kind === "domain" && name !== value.id && value.id,
        countText(count, "{0} entity", "{0} entities"),
      );
      return withIcon(node, root, value.icon, icons[value.kind]);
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
      pins.get(entry.id) === node
        ? wasState(
            watchReading(entry, label),
            !!entry.entity && watched.status() === "past",
          )
        : wasState(
            spokenReading(entry, label),
            past && !!entry.entity && !entry.disabled,
          );
    row.description = entry.hidden ? t("{0} · Hidden", state) : state;
    row.accessibilityInformation = accessible(
      name,
      name !== entry.id && entry.id,
      row.description,
      pinned && t("Watched"),
    );
    const fallback = entry.disabled
      ? "circle-slash"
      : !entry.entity || entry.entity.state === "unavailable"
        ? "warning"
        : pinned
          ? "eye"
          : "symbol-property";
    row.tooltip = cardMarkdown(targetCard("entity", entry, entry.entity));
    if (selected(node))
      row.command = {
        command: "spook.inspectTreeEntity",
        title: t("Inspect Entity"),
        arguments: [generation, entry.id, pins.get(entry.id) === node],
      };
    if (
      data?.icons &&
      !entry.disabled &&
      entry.entity &&
      entry.entity.state !== "unavailable"
    ) {
      return entityIcon(data, entry)
        .catch(() => undefined)
        .then((name) =>
          valid(node)
            ? withIcon(node, row, name, fallback)
            : new TreeItem(t("Disconnected")),
        );
    }
    return withIcon(node, row, entry.entity?.icon, fallback);
  }

  function withIcon(
    node: Node,
    row: TreeItem,
    name: string | undefined,
    fallback: string,
  ) {
    if (name && data?.icons)
      return resolveIcon(name, fallback).then((icon) => {
        if (!valid(node)) return new TreeItem(t("Disconnected"));
        row.iconPath = icon;
        return row;
      });
    row.iconPath = new ThemeIcon(fallback);
    return row;
  }

  const view = window.createTreeView<Node>("spook.entities", {
    canSelectMany: true,
    dragAndDropController: entityDrag(() => active, selected, move),
    treeDataProvider: {
      onDidChangeTreeData: changes.event,
      getTreeItem: item,
      getParent: (node) => (valid(node) ? node.parent : undefined),
      getChildren(node) {
        if (!node) return tree.roots;
        if (!valid(node)) return [];
        openBranch(node, true);
        return tree.children(node);
      },
    },
  });

  const voice = sidebarVoice(view, 1, () => tree.roots.length > 0);

  function tell() {
    const news = [
      trouble,
      rows.limited() &&
        t(
          "The first {0} open entities are live. The rest is from the last refresh.",
          liveLimit.toLocaleString(locale),
        ),
      rows.failed() &&
        t("Could not follow the states. Refresh to see new ones."),
    ];
    voice.say(news.filter(Boolean).join(" ") || undefined);
  }

  function openBranch(node: Node, open: boolean) {
    if (!tree.nodes.has(node) || node.value.kind === "entity") return;
    if (tree.open.has(node) === open) return;
    if (open) tree.open.add(node);
    else tree.open.delete(node);
    rows.moved();
  }

  // Refresh only rows that changed during a burst of state changes. A full
  // refresh would disturb expansion, selection and drag operations.
  function redraw(ids: readonly string[] = watched.ids()) {
    redrawPins();
    touch(ids);
  }

  function touch(ids: readonly string[]) {
    if (view.visible) pace.touch(ids.filter((id) => tree.leaves.has(id)));
  }

  function redrawPins() {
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
    if ((!watchVisible && !exclusions.has("unavailable")) || timer) return;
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
    }, 150);
  }

  function matches(entry: Leaf, key: (typeof filters)[number]["key"]) {
    if (key !== "unavailable") return !!entry[key];
    return current(entry.id)?.state === "unavailable";
  }

  function include(entry: Leaf) {
    for (const key of exclusions) if (matches(entry, key)) return false;
    return true;
  }

  function describe() {
    const home = active && homeName(active);
    view.description =
      exclusions.size && catalog && home
        ? t(
            "{0} · Filtered · {1} of {2}",
            home,
            tree.visible.size.toLocaleString(locale),
            catalog.entities.size.toLocaleString(locale),
          )
        : home;
  }

  function regroup() {
    tree = hierarchy(
      catalog?.groupedBy(grouping) ?? [],
      exclusions.size ? include : undefined,
    );
    describe();
    changes.fire(undefined);
    rows.moved();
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
            ? countText(count, "{0} entity", "{0} entities")
            : undefined,
          detail: option.description,
          picked: exclusions.has(option.key),
        };
      }),
      {
        title: t("Hide in Entity Tree"),
        placeHolder: t(
          "Select which entities to hide. Clear all to show every entity. Watch is unchanged.",
        ),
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
            ? t("Current · {0}", option.description)
            : option.description,
      })),
      { title: t("Group Entities By") },
    );
    if (!result || expected !== generation || result.mode === grouping) return;
    grouping = result.mode;
    regroup();
    await context.globalState.update(groupingKey, grouping);
  }

  type Load = { result: Promise<Catalog | undefined>; explicit: boolean };
  let pending: Load | undefined;
  let previous: Awaited<ReturnType<HomeData["entities"]>> | undefined;
  let previousRegistry: Awaited<ReturnType<HomeData["targets"]>>;
  let previousTitles: DomainTitles;
  function load(explicit: boolean): Load["result"] | undefined {
    const source = data;
    if (!source) return;
    if (away) return Promise.resolve(catalog);
    if (pending) {
      // Commands such as Find Entity may need the catalog even if Home closes.
      pending.explicit ||= explicit;
      return pending.result;
    }
    const request = Promise.all([
      source.targets(),
      source.entities(),
      source.domainTitles(),
      source.stateLabels?.(),
    ])
      .then(([registry, states, titles, labels]) => {
        if (source !== data) return;
        // A registry event replaced this load. A command that waits for it
        // still gets its answer, also when nothing else asks for a new one.
        if (pending !== own) return own.explicit ? load(true) : undefined;
        if (!view.visible && !own.explicit) {
          // A reveal can join before finally runs. Never share a skipped load.
          pending = undefined;
          return;
        }
        if (
          past ||
          previous !== states ||
          previousRegistry !== registry ||
          !sameTitles(previousTitles, titles)
        ) {
          watchRegistry = registry;
          watchRequest = undefined;
          previousRegistry = registry;
          previous = states;
          past = false;
          label = labels;
          catalog = inventory(registry, states, titles);
          rows.reread();
          regroup();
          if (registry?.complete) onCatalog?.(catalog);
          if (watchVisible && pins.size) watchChanges.fire();
        }
        previousTitles = titles;
        trouble = registry?.complete
          ? undefined
          : t("Entity registry information is incomplete.");
        tell();
        return catalog;
      })
      .catch((error) => {
        if (pending === own && view.visible) {
          trouble = t("Could not load entities. Refresh to try again.");
          tell();
        }
        throw error;
      })
      .finally(() => {
        if (pending === own) pending = undefined;
      });
    const own: Load = { result: request, explicit };
    pending = own;
    return request;
  }

  async function refresh(explicit = false) {
    if ((!view.visible && !explicit) || !data || away) return;
    // The request reports failures to the view. Explicit callers still reject.
    await load(explicit)?.catch(() => undefined);
  }
  function visibility() {
    welcomeVisible?.(view.visible);
    rows.show(view.visible);
    if (view.visible) void refresh();
  }
  context.subscriptions.push(
    view,
    voice,
    onHomeNames(describe),
    changes,
    watched,
    watchChanges,
    view.onDidChangeVisibility(visibility),
    view.onDidExpandElement(({ element }) => openBranch(element, true)),
    view.onDidCollapseElement(({ element }) => openBranch(element, false)),
    {
      dispose() {
        clearTimeout(timer);
        pace.clear();
        rows.connect(undefined, false);
        data = undefined;
        active = away = undefined;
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
    async renameTarget(value?: unknown) {
      // Watch supplies its own pin even if Devices and Entities is collapsed.
      const id = selected(value);
      if (id && watchVisible && pins.get(id) === value) {
        const pin = pins.get(id)!;
        // A pin can outlive its original state and friendly name.
        pin.value = leaf(id) ?? pin.value;
        return pin;
      }
      // A context menu supplies its node. F2 must follow keyboard focus.
      if (!view.visible || view.selection.length > 1) return;
      const node =
        value === undefined ? await focusedTreeItem(view) : (value as Node);
      if (
        node &&
        tree.nodes.has(node) &&
        view.visible &&
        view.selection.length <= 1
      )
        return node;
    },
    location(value: unknown, includePins = false) {
      const node = value as Node;
      if (
        tree.nodes.has(node) ||
        (includePins && watchVisible && selected(node))
      )
        return node.value;
    },
    homeData: () => data,
    selectedDevice(value: unknown) {
      const node = value as Node;
      if (node?.value?.kind === "device" && valid(node))
        return { id: node.value.id, name: node.value.name };
    },
    refresh(explicit = false) {
      // A local registry write also schedules a delayed event refresh. The
      // immediate reload may already have the same snapshot. Keep node
      // identities in that case so a new move is not cancelled mid-picker.
      pending = undefined;
      watchRequest = undefined;
      watchRegistry = undefined;
      if (watchVisible && pins.size) watchChanges.fire();
      return refresh(explicit);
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
          t(
            reasons.length === 1
              ? "{0} matches the {1} filter."
              : "{0} matches the {1} filters.",
            id,
            new Intl.ListFormat(locale).format(reasons),
          ),
          t("Filter Entities…"),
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
    connect(remote?: Remote, source?: HomeData, lost?: Away) {
      if (lost && active?.home === lost.home) {
        away = lost;
        past = true;
        pending = undefined;
        watchRequest = undefined;
        watched.lose();
        rows.lose();
        // Only the text of the states changes. The rows stay where they are.
        changes.fire(undefined);
        watchChanges.fire();
        return;
      }
      if (remote === active) return;
      const returned = !!remote && remote.home === active?.home;
      away = undefined;
      active = remote;
      data = source;
      resolveIcon = documentIcons(source?.icons);
      watchRequest = undefined;
      watchRegistry = undefined;
      previousRegistry = undefined;
      previousTitles = undefined;
      previous = undefined;
      pending = undefined;
      if (returned) {
        // The rows wait for the fresh ones to take over.
        past = true;
        watched.connect(remote);
        rows.connect(remote, true);
        void refresh();
        return;
      }
      past = false;
      generation++;
      pace.clear();
      rows.connect(remote, false);
      label = trouble = undefined;
      catalog = undefined;
      tree = hierarchy([]);
      pins.clear();
      describe();
      voice.say();
      watched.connect(remote);
      changes.fire(undefined);
      visibility();
    },
  };
}
