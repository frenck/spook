import {
  type Event,
  EventEmitter,
  type ExtensionContext,
  ThemeIcon,
  type TreeItem,
  type TreeView,
  window,
} from "vscode";

import { type Away, wasState } from "../../../connection/away.ts";
import { homeName, onHomeNames } from "../../../connection/home-name.ts";
import type { Remote } from "../../../connection/session.ts";
import { listText, locale, t } from "../../../i18n.ts";
import { sidebarVoice } from "../../away-notice.ts";
import { focusedTreeItem } from "../../focused-tree-item.ts";
import type { HomeData } from "../../home/home-data.ts";
import { definitionSource } from "../../navigation/entities/identity.ts";
import { spokenReading, watchReading } from "../../watch/reading.ts";
import { documentIcons } from "../../workspace/icons/document-icons.ts";
import { entityIcon } from "../entity-icon.ts";
import { CatalogLoader, type Registry } from "./catalog-loader.ts";
import { entityDrag, type LocationDrop } from "./entity-drop.ts";
import {
  branchIcons,
  branchItem,
  entityFallbackIcon,
  entityItem,
  goneItem,
} from "./entity-items.ts";
import { hierarchy, type TreeNode } from "./hierarchy.ts";
import type { Branch, Catalog, Leaf } from "./inventory.ts";
import { liveLimit, openRows } from "./open-rows.ts";
import { rowPace } from "./row-pace.ts";
import { type Filter, TreeSettings } from "./tree-settings.ts";
import { watchList } from "./watch.ts";

type Listeners = {
  visible: ((visible: boolean) => void) | undefined;
  move: LocationDrop;
  loaded: (catalog: Catalog) => void;
};

// The view Devices and Entities, and the rows of entities in Watch.
export class EntityTree {
  readonly watched: ReturnType<typeof watchList>;
  readonly watchChanges: Event<void>;
  private readonly listeners: Listeners;
  private readonly settings: TreeSettings;
  private readonly view: TreeView<TreeNode>;
  private readonly voice: ReturnType<typeof sidebarVoice>;
  private readonly changes = new EventEmitter<
    TreeNode | TreeNode[] | undefined
  >();
  private readonly loader = new CatalogLoader({
    visible: () => this.view.visible,
    loaded: (catalog, registry) => this.replace(catalog, registry),
    settled: () => this.tellNews(),
  });
  private readonly pace = rowPace((ids) => {
    if (!this.view.visible) return;
    const rows = ids.flatMap((id) => this.tree.leaves.get(id) ?? []);
    if (rows.length) this.changes.fire(rows);
  });
  private readonly rows = openRows(
    () => this.tree.shown(),
    (id) => this.loader.catalog?.entities.get(id)?.entity,
    (ids) => this.touch(ids),
    () => this.tellNews(),
  );
  private tree = hierarchy([]);
  private resolveIcon = documentIcons(undefined);
  // While the home is away, this is still the connection that filled the rows.
  private active?: Remote;
  private data?: HomeData;
  // Rows of another home, or a question about them, are from an older one.
  private generation = 0;

  private readonly pins = new Map<string, TreeNode>();
  private readonly pinChanges = new EventEmitter<void>();
  private pinTimer?: ReturnType<typeof setTimeout>;
  private pinsVisible = false;
  private pinRegistry: Registry;
  private pinRequest?: ReturnType<HomeData["targets"]>;

  constructor(context: ExtensionContext, listeners: Listeners) {
    this.listeners = listeners;
    this.settings = new TreeSettings(context.globalState);
    this.watched = watchList(context.globalState, (ids) => this.redraw(ids));
    this.watchChanges = this.pinChanges.event;
    this.view = window.createTreeView<TreeNode>("spook.entities", {
      canSelectMany: true,
      dragAndDropController: entityDrag(
        () => this.active,
        this.selected,
        listeners.move,
      ),
      treeDataProvider: {
        onDidChangeTreeData: this.changes.event,
        getTreeItem: (node) => this.item(node),
        getParent: (node) => (this.valid(node) ? node.parent : undefined),
        getChildren: (node) => {
          if (!node) return this.tree.roots;
          if (!this.valid(node)) return [];
          this.openBranch(node, true);
          return this.tree.children(node);
        },
      },
    });
    this.voice = sidebarVoice(this.view, 1, () => this.tree.roots.length > 0);

    context.subscriptions.push(
      this.view,
      this.voice,
      onHomeNames(() => this.describe()),
      this.changes,
      this.watched,
      this.pinChanges,
      this.view.onDidChangeVisibility(() => this.visibilityChanged()),
      this.view.onDidExpandElement(({ element }) =>
        this.openBranch(element, true),
      ),
      this.view.onDidCollapseElement(({ element }) =>
        this.openBranch(element, false),
      ),
      this,
    );
  }

  load() {
    return this.loader.load(true);
  }

  // Also of a row in Watch. Commands get it from VS Code, so it can be anything.
  readonly selected = (value: unknown) => {
    const node = value as TreeNode | undefined;
    if (node?.value?.kind === "entity" && this.valid(node))
      return node.value.id;
  };

  selectedDevice(value: unknown) {
    const node = value as TreeNode | undefined;
    if (node?.value?.kind === "device" && this.valid(node))
      return { id: node.value.id, name: node.value.name };
  }

  location(value: unknown, includePins = false) {
    const node = value as TreeNode;
    if (
      this.tree.nodes.has(node) ||
      (includePins && this.pinsVisible && this.selected(node))
    )
      return node.value;
  }

  homeData() {
    return this.data;
  }

  leaf(id: string): Leaf | undefined {
    const entry = this.loader.catalog?.entities.get(id);
    if (!this.watched.ids().includes(id)) return entry && this.withState(entry);
    return this.watchedLeaf(id, entry);
  }

  clicked(expected: number, id: string) {
    return this.generation === expected ? this.leaf(id) : undefined;
  }

  async renameTarget(value?: unknown) {
    // Watch supplies its own pin even if Devices and Entities is collapsed.
    const id = this.selected(value);
    const pin = id && this.pinsVisible ? this.pins.get(id) : undefined;
    if (id && pin && pin === value) {
      // A pin can outlive its original state and friendly name.
      pin.value = this.leaf(id) ?? pin.value;
      return pin;
    }

    // A context menu supplies its node. F2 must follow keyboard focus.
    const { view } = this;
    if (!view.visible || view.selection.length > 1) return;
    const node =
      value === undefined ? await focusedTreeItem(view) : (value as TreeNode);
    if (
      node &&
      this.tree.nodes.has(node) &&
      view.visible &&
      view.selection.length <= 1
    )
      return node;
  }

  // A local registry write also schedules a delayed event refresh. The
  // immediate reload may already have the same snapshot. Keep node
  // identities in that case so a new move is not cancelled mid-picker.
  async refresh(explicit = false) {
    this.loader.startOver();
    this.pinRequest = undefined;
    this.pinRegistry = undefined;
    if (this.pinsVisible && this.pins.size) this.pinChanges.fire();
    await this.read(explicit);
  }

  async reload() {
    this.data?.invalidateTargets();
    this.loader.startOver();
    await this.read();
  }

  async filter() {
    const { generation, settings } = this;
    const entities = this.loader.catalog?.entities;
    const hidden = await settings.askHidden((filter) => {
      if (!entities) return;
      // Count each entity once even when listed under several labels.
      let count = 0;
      for (const entry of entities.values())
        if (this.matches(entry, filter)) count++;
      return count;
    });
    if (!hidden || generation !== this.generation) return;
    settings.hidden = hidden;
    this.regroup();
    await settings.storeHidden();
  }

  async group() {
    const { generation, settings } = this;
    const grouping = await settings.askGrouping();
    if (
      !grouping ||
      generation !== this.generation ||
      grouping === settings.grouping
    )
      return;
    settings.grouping = grouping;
    this.regroup();
    await settings.storeGrouping();
  }

  async reveal(id: string) {
    const entry = this.loader.catalog?.entities.get(id);
    const filtered = this.settings.hidden.size > 0;
    // Watch updates can precede their debounced tree refresh.
    if (entry && filtered && this.include(entry) !== this.tree.visible.has(id))
      this.regroup();
    if (entry && filtered && !this.tree.visible.has(id)) {
      const { generation } = this;
      const reasons = this.settings.labels((filter) =>
        this.matches(entry, filter),
      );
      const choice = await window.showInformationMessage(
        t(
          reasons.length === 1
            ? "{0} matches the {1} filter."
            : "{0} matches the {1} filters.",
          id,
          listText(reasons),
        ),
        t("Filter Entities…"),
      );
      if (!choice || generation !== this.generation) return;
      await this.filter();
      if (generation !== this.generation) return;
    }
    const node = this.tree.find(id);
    if (node) await this.view.reveal(node, { select: true, focus: true });
  }

  watchPins() {
    return this.watched.ids().flatMap((id) => this.pins.get(id) ?? []);
  }

  watchVisible(visible: boolean) {
    this.pinsVisible = visible;
    if (!visible) this.pinRequest = undefined;
    this.watched.visible(visible);
  }

  // Watch can be visible without Entities. Its live feed already has the
  // pinned states, so only fetch the registry to identify YAML platforms.
  async watchItem(node: TreeNode, linked: boolean) {
    const id = this.selected(node);
    if (
      linked &&
      this.pinsVisible &&
      this.data &&
      id &&
      definitionSource(id) !== "managed" &&
      !this.pinRegistry
    ) {
      // Only for which integration an entity is from. The row does without it.
      const request = (this.pinRequest ??= this.data
        .targets()
        .catch(() => undefined));
      const registry = await request;
      if (request === this.pinRequest) this.pinRegistry = registry;
    }
    return this.item(node);
  }

  connect(remote?: Remote, source?: HomeData, lost?: Away) {
    if (lost && this.active?.home === lost.home) return this.lose();
    if (remote === this.active) return;

    const returned = !!remote && remote.home === this.active?.home;
    this.active = remote;
    this.data = source;
    this.resolveIcon = documentIcons(source?.icons);
    this.pinRequest = undefined;
    this.pinRegistry = undefined;
    this.loader.connect(source, returned);
    if (returned) {
      this.watched.connect(remote);
      this.rows.connect(remote, true);
      void this.read();
      return;
    }

    this.generation++;
    this.pace.clear();
    this.rows.connect(remote, false);
    this.tree = hierarchy([]);
    this.pins.clear();
    this.describe();
    this.voice.say();
    this.watched.connect(remote);
    this.changes.fire(undefined);
    this.visibilityChanged();
  }

  dispose() {
    clearTimeout(this.pinTimer);
    this.pace.clear();
    this.rows.connect(undefined, false);
    this.loader.dispose();
    this.data = undefined;
    this.active = undefined;
    this.pinRequest = undefined;
    this.pinRegistry = undefined;
    this.generation++;
    this.tree = hierarchy([]);
    this.pins.clear();
  }

  private lose() {
    this.loader.lose();
    this.pinRequest = undefined;
    this.watched.lose();
    this.rows.lose();
    // Only the text of the states changes. The rows stay where they are.
    this.changes.fire(undefined);
    this.pinChanges.fire();
  }

  private valid(node: TreeNode) {
    return this.tree.nodes.has(node) || this.pins.get(node.value.id) === node;
  }

  // Rows on the screen and watched rows are newer than the last read.
  private heard(id: string) {
    return this.watched.states().has(id) || this.rows.has(id);
  }

  private newest(id: string) {
    const states = this.watched.states();
    if (states.has(id)) return states.get(id);
    return this.rows.has(id)
      ? this.rows.entity(id)
      : this.loader.catalog?.entities.get(id)?.entity;
  }

  private withState(entry: Leaf): Leaf {
    if (!this.heard(entry.id)) return entry;
    const entity = this.newest(entry.id);
    return { ...entry, entity, name: entity?.name ?? entry.name };
  }

  private watchedLeaf(id: string, entry?: Leaf) {
    const integrations = this.pinRegistry?.lookup("entity", id)?.integrations;
    return this.withState({
      ...(entry ?? { id, kind: "entity", name: id, search: id, labels: [] }),
      source: definitionSource(id, integrations),
      integrations,
    });
  }

  private item(node: TreeNode): TreeItem | Promise<TreeItem> {
    if (!this.valid(node)) return goneItem();
    const { value } = node;
    return value.kind === "entity"
      ? this.entityRow(node, this.leaf(value.id) ?? value)
      : this.branchRow(node, value);
  }

  private branchRow(node: TreeNode, branch: Branch) {
    return this.withIcon(
      node,
      branchItem(node, branch),
      branch.icon,
      branchIcons[branch.kind],
    );
  }

  private entityRow(node: TreeNode, entry: Leaf) {
    const { id, entity } = entry;
    const { data } = this;
    const watched = this.pins.has(id);
    const inWatch = this.pins.get(id) === node;
    const row = entityItem(node.path, entry, {
      state: this.stateText(entry, inWatch),
      watched,
    });
    row.command = {
      command: "spook.inspectTreeEntity",
      title: t("Inspect Entity"),
      arguments: [this.generation, id, inWatch],
    };

    const fallback = entityFallbackIcon(entry, watched);
    if (
      !data?.icons ||
      entry.disabled ||
      !entity ||
      entity.state === "unavailable"
    )
      return this.withIcon(node, row, entity?.icon, fallback);
    // Without an answer the row keeps the icon of its domain.
    return entityIcon(data, entry)
      .catch(() => undefined)
      .then((icon) =>
        this.valid(node)
          ? this.withIcon(node, row, icon, fallback)
          : goneItem(),
      );
  }

  private stateText(entry: Leaf, inWatch: boolean) {
    const { label, past } = this.loader;
    if (inWatch)
      return wasState(
        watchReading(entry, label),
        !!entry.entity && this.watched.status() === "past",
      );
    return wasState(
      spokenReading(entry, label),
      past && !!entry.entity && !entry.disabled,
    );
  }

  private withIcon(
    node: TreeNode,
    row: TreeItem,
    name: string | undefined,
    fallback: string,
  ) {
    if (name && this.data?.icons)
      return this.resolveIcon(name, fallback).then((icon) => {
        if (!this.valid(node)) return goneItem();
        row.iconPath = icon;
        return row;
      });
    row.iconPath = new ThemeIcon(fallback);
    return row;
  }

  private tellNews() {
    const news = [
      this.loader.trouble,
      this.rows.limited() &&
        t(
          "The first {0} open entities are live. The rest is from the last refresh.",
          liveLimit.toLocaleString(locale),
        ),
      this.rows.failed() &&
        t("Could not follow the states. Refresh to see new ones."),
    ];
    this.voice.say(news.filter(Boolean).join(" ") || undefined);
  }

  private describe() {
    const { catalog } = this.loader;
    const home = this.active && homeName(this.active);
    this.view.description =
      this.settings.hidden.size && catalog && home
        ? t(
            "{0} · Filtered · {1} of {2}",
            home,
            this.tree.visible.size.toLocaleString(locale),
            catalog.entities.size.toLocaleString(locale),
          )
        : home;
  }

  private openBranch(node: TreeNode, open: boolean) {
    const { nodes, open: opened } = this.tree;
    if (!nodes.has(node) || node.value.kind === "entity") return;
    if (opened.has(node) === open) return;
    if (open) opened.add(node);
    else opened.delete(node);
    this.rows.moved();
  }

  // Refresh only rows that changed during a burst of state changes. A full
  // refresh would disturb expansion, selection and drag operations.
  private redraw(ids: readonly string[] = this.watched.ids()) {
    this.redrawPins();
    this.touch(ids);
  }

  private touch(ids: readonly string[]) {
    if (this.view.visible)
      this.pace.touch(ids.filter((id) => this.tree.leaves.has(id)));
  }

  private redrawPins() {
    const { pins } = this;
    const { catalog } = this.loader;
    const hidesUnavailable = this.settings.hidden.has("unavailable");
    const ids = this.watched.ids();
    if (ids.length !== pins.size || ids.some((id) => !pins.has(id))) {
      pins.clear();
      for (const id of ids) {
        const value = this.watchedLeaf(id, catalog?.entities.get(id));
        pins.set(id, { path: "watch/" + id, value });
      }
      if (hidesUnavailable && catalog) this.regroup();
      else this.changes.fire(undefined);
      this.pinChanges.fire();
      return;
    }

    if ((!this.pinsVisible && !hidesUnavailable) || this.pinTimer) return;
    this.pinTimer = setTimeout(() => {
      this.pinTimer = undefined;
      this.pinChanges.fire();
      this.refilterPins();
    }, 150);
  }

  // A watched entity can become unavailable, or come back.
  private refilterPins() {
    if (!this.settings.hidden.has("unavailable")) return;
    const entities = this.loader.catalog?.entities;
    for (const id of this.pins.keys()) {
      const entry = entities?.get(id);
      if (entry && this.include(entry) !== this.tree.visible.has(id))
        return this.regroup();
    }
  }

  private matches(entry: Leaf, filter: Filter) {
    if (filter !== "unavailable") return !!entry[filter];
    return this.newest(entry.id)?.state === "unavailable";
  }

  private include(entry: Leaf) {
    for (const filter of this.settings.hidden)
      if (this.matches(entry, filter)) return false;
    return true;
  }

  private regroup() {
    const { hidden, grouping } = this.settings;
    this.tree = hierarchy(
      this.loader.catalog?.groupedBy(grouping) ?? [],
      hidden.size ? (entry) => this.include(entry) : undefined,
    );
    this.describe();
    this.changes.fire(undefined);
    this.rows.moved();
  }

  private replace(catalog: Catalog, registry: Registry) {
    this.pinRegistry = registry;
    this.pinRequest = undefined;
    this.rows.reread();
    this.regroup();
    if (registry?.complete) this.listeners.loaded(catalog);
    if (this.pinsVisible && this.pins.size) this.pinChanges.fire();
  }

  private async read(explicit = false) {
    if (!this.view.visible && !explicit) return;
    // The request reports failures to the view. Explicit callers still reject.
    await this.loader.load(explicit)?.catch(() => undefined);
  }

  private visibilityChanged() {
    this.listeners.visible?.(this.view.visible);
    this.rows.show(this.view.visible);
    if (this.view.visible) void this.read();
  }
}
