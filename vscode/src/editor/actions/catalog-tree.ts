import {
  type CancellationToken,
  EventEmitter,
  ThemeIcon,
  type TreeDataProvider,
  TreeItem,
  TreeItemCollapsibleState,
  type TreeView,
  window,
} from "vscode";

import type { Remote } from "../../connection/session.ts";
import { setContext } from "../../context-key.ts";
import { countText, t } from "../../i18n.ts";
import { accessible } from "../accessibility.ts";
import type { ResolveSource } from "../completion/source.ts";
import { readableKey } from "../home/domain-names.ts";
import type { HomeData } from "../home/home-data.ts";
import { compact } from "../hover/hover-card.ts";
import { cardMarkdown, hoverImage } from "../hover/hover-markdown.ts";
import { documentIcons } from "../workspace/icons/document-icons.ts";
import {
  catalog,
  detailsFor,
  type Entry,
  type Group,
  key,
  type Kind,
  labels,
  type Section,
  sectionName,
} from "./catalog.ts";
import { catalogDragAndDrop } from "./catalog-drop.ts";

type Node = Entry | Group | Section;

const sectionIcons = { trigger: "zap", condition: "checklist", action: "play" };

const connectFirst = () =>
  t("Connect to Home Assistant to browse the Catalog.");

function groupCount({ scope, actions }: Group) {
  switch (scope) {
    case "trigger":
      return countText(actions.length, "{0} trigger", "{0} triggers");
    case "condition":
      return countText(actions.length, "{0} condition", "{0} conditions");
    case "action":
      return countText(actions.length, "{0} action", "{0} actions");
  }
}

// The Catalog view. Rows stay in VS Code after the catalog changed, so what
// comes back from a row only counts while that row is still in the tree.
export class CatalogTree implements TreeDataProvider<Node> {
  private readonly changes = new EventEmitter<void>();
  readonly onDidChangeTreeData = this.changes.event;
  private readonly view: TreeView<Node>;
  private readonly drop: ReturnType<typeof catalogDragAndDrop>;
  private currentHome: HomeData | undefined;
  private address: string | undefined;
  private currentGeneration = 0;
  private currentFilter = "";
  private timer: ReturnType<typeof setTimeout> | undefined;
  private resolveIcon = documentIcons(undefined);
  private sections = new Set<Section>();
  private groups = new Set<Group>();
  private readonly entries = new Map<string, Entry>();

  constructor(resolve: ResolveSource) {
    this.drop = catalogDragAndDrop((node) => this.homeOf(node), resolve);
    this.view = window.createTreeView<Node>("spook.actions", {
      dragAndDropController: this.drop.controller,
      treeDataProvider: this,
    });
    this.view.message = connectFirst();
  }

  get home() {
    return this.currentHome;
  }

  get filter() {
    return this.currentFilter;
  }

  // Another number for every change of what the tree shows.
  get generation() {
    return this.currentGeneration;
  }

  // The home of a row that is still in the tree.
  homeOf(node: Entry) {
    return this.has(node) ? this.currentHome : undefined;
  }

  has(node: Entry) {
    return this.entries.get(key(node)) === node;
  }

  find(scope: Kind, id: string) {
    return this.entries.get(scope + ":" + id);
  }

  registerDrop() {
    return this.drop.register();
  }

  connect(remote: Remote | undefined, data: HomeData | undefined) {
    const returned = !!remote && remote.home === this.address;
    this.address = remote?.home;
    this.currentHome = remote && data;
    this.drop.reset();
    this.resolveIcon = documentIcons(this.currentHome?.icons);
    this.view.message = this.currentHome ? undefined : connectFirst();
    this.redraw(returned ? this.currentFilter : "");
  }

  redraw(filter: string, delay = 0) {
    ++this.currentGeneration;
    clearTimeout(this.timer);
    this.forgetRows();
    this.currentFilter = filter;
    this.view.description = filter || undefined;
    void setContext("spook.actionsFiltered", !!filter);
    if (delay) this.timer = setTimeout(() => this.changes.fire(), delay);
    else this.changes.fire();
  }

  dispose() {
    ++this.currentGeneration;
    clearTimeout(this.timer);
    this.drop.reset();
    this.forgetRows();
    this.currentHome = undefined;
    this.view.dispose();
    this.changes.dispose();
  }

  async getChildren(parent?: Node): Promise<Node[]> {
    if (!this.currentHome) return [];
    if (parent) {
      if ("domains" in parent && this.sections.has(parent))
        return parent.domains;
      return "domain" in parent && this.groups.has(parent)
        ? parent.actions
        : [];
    }

    const generation = this.currentGeneration;
    const { sections, unavailable } = await catalog(
      this.currentHome,
      this.currentFilter,
    );
    if (generation !== this.currentGeneration) return [];
    this.sections = new Set(sections);
    this.groups = new Set(sections.flatMap((section) => section.domains));
    this.entries.clear();
    for (const { actions } of this.groups)
      for (const entry of actions) this.entries.set(key(entry), entry);
    this.view.message = this.message(unavailable);
    return sections;
  }

  getTreeItem(node: Node) {
    if ("domains" in node) return this.sectionRow(node);
    if ("domain" in node) return this.groupRow(node);
    return this.entryRow(node);
  }

  async resolveTreeItem(row: TreeItem, node: Node, token: CancellationToken) {
    const data = this.currentHome;
    if (!data || !("id" in node) || !this.has(node)) return row;
    const details = await detailsFor(data, node).catch(() => undefined);
    if (!details || token.isCancellationRequested || !this.has(node))
      return row;
    const image = await hoverImage(data, details.card, node.id).catch(
      () => undefined,
    );
    if (!token.isCancellationRequested && this.has(node))
      row.tooltip = cardMarkdown(details.card, image);
    return row;
  }

  private forgetRows() {
    this.sections.clear();
    this.groups.clear();
    this.entries.clear();
  }

  private message(unavailable: string[]) {
    if (unavailable.length)
      return t(
        "Could not load {0}. Refresh to try again.",
        unavailable.join(", "),
      );
    if (this.sections.size) return;
    return this.currentFilter
      ? t("No matches. Try another name or integration.")
      : t("This home returned an empty catalog.");
  }

  // A filter opens what it left over.
  private folder(label: string) {
    return new TreeItem(
      label,
      this.currentFilter
        ? TreeItemCollapsibleState.Expanded
        : TreeItemCollapsibleState.Collapsed,
    );
  }

  private sectionRow({ scope, count }: Section) {
    const name = sectionName(scope);
    const row = this.folder(name);
    row.id = scope;
    row.description = String(count);
    row.accessibilityInformation = accessible(name, row.description);
    row.iconPath = new ThemeIcon(sectionIcons[scope]);
    return row;
  }

  private groupRow(node: Group) {
    const { name, domain, scope } = node;
    const row = this.folder(name);
    row.id = scope + ":domain:" + domain;
    row.tooltip = name + " (" + domain + ")";
    row.description = String(node.actions.length);
    row.accessibilityInformation = accessible(
      name,
      domain !== name && domain,
      groupCount(node),
    );
    if (domain === "built-in") {
      row.iconPath = new ThemeIcon("library");
      row.tooltip = t("Built into Home Assistant");
      return row;
    }
    return this.withIcon(row, node, "extensions");
  }

  private entryRow(node: Entry) {
    if (!this.has(node)) return new TreeItem(t("Disconnected"));
    const { id, scope } = node;
    const name = node.name
      ? compact(node.name, 90)
      : readableKey(id.split(".")[1] ?? id);
    const row = new TreeItem(name);
    row.accessibilityInformation = accessible(
      name,
      t(labels[scope]),
      name !== id && id,
    );
    row.contextValue = "spook.action";
    row.description = id;
    row.command = {
      command: "spook.explainAction",
      title: t("Inspect {0}", t(labels[scope])),
      arguments: [this.currentGeneration, id, scope],
    };
    return this.withIcon(row, node, "symbol-method");
  }

  private withIcon(row: TreeItem, node: Entry | Group, fallback: string) {
    row.iconPath = new ThemeIcon(fallback);
    if (!this.currentHome?.icons) return row;
    const icons = this.resolveIcon;
    const icon =
      "domain" in node
        ? this.currentHome.domainIcon(node.domain)
        : this.currentHome.operationIcon(node.scope, node.id);
    return icon
      .then(async (name) => {
        if (name) row.iconPath = await icons(name, fallback);
      })
      .catch(() => undefined)
      .then(() => {
        const current =
          "domain" in node ? this.groups.has(node) : this.has(node);
        return current ? row : new TreeItem(t("Disconnected"));
      });
  }
}
