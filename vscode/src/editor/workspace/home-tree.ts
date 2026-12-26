import {
  EventEmitter,
  type ProviderResult,
  type TreeDataProvider,
  TreeItem,
} from "vscode";

import type { Away } from "../../connection/away.ts";
import type { Remote } from "../../connection/session.ts";
import { setContext } from "../../context-key.ts";
import { t } from "../../i18n.ts";
import type { DocumentRef } from "../drafts/draft.ts";
import { sameReference } from "../drafts/kinds.ts";
import type { HomeData } from "../home/home-data.ts";
import { activityText } from "./activity.ts";
import {
  applyExplorerStates,
  type ExplorerFile,
  explorerFiles,
  type ExplorerFolder,
  type ExplorerStates,
  filterExplorer,
  pinnedFiles,
  recentFiles,
  searchableStatus,
} from "./explorer-model.ts";
import {
  emptyHint,
  explorerRow,
  type Node,
  type Root,
  type Shortcuts,
} from "./explorer-rows.ts";
import type { FilePins } from "./file-pins.ts";
import { documentIcons } from "./icons/document-icons.ts";
import { groupByLabel } from "./labels/groups.ts";

// Everything about a row that changes while a person looks at it.
function changingText({ remote, ref, activity }: ExplorerFile) {
  return activity
    ? activity.state + " " + activityText(remote, ref.kind, activity)
    : "";
}

// The rows under Home: the folders of a home, filtered and grouped, with the
// pinned and the recent files above them.
export class HomeTree implements TreeDataProvider<Node> {
  // While the home is away, this is still the connection that filled the rows.
  remote: Remote | undefined;
  away: Away | undefined;
  // Everything the home has, before the filter and the labels.
  folders: ExplorerFolder[];
  roots: Root[];
  filter: string;
  // Whether the files are under their labels, instead of their categories.
  byLabel: boolean;
  // Goes up when the rows from before are no longer the ones to act on.
  generation: number;
  iconPaths: HomeData["icons"];
  readonly onDidChangeTreeData;

  private readonly store: FilePins;
  private readonly change: EventEmitter<Node[] | undefined>;
  private pinned: Shortcuts | undefined;
  private recent: Shortcuts | undefined;
  private pinnedRefs: Set<DocumentRef>;
  // Kept from when the person last looked. Following every document that opens
  // would move the rows under the mouse.
  private recentRefs: DocumentRef[];
  private recentHome: string | undefined;
  private resolveIcon: ReturnType<typeof documentIcons>;
  // Every row of a document, with its copies. A home has thousands of rows, and
  // most news is about one of them.
  private rowsById: Map<string, ExplorerFile[]>;
  // What the rows on the screen say, to only draw the ones that changed.
  private readonly drawn: WeakMap<ExplorerFile, string>;

  constructor(store: FilePins) {
    this.store = store;
    this.change = new EventEmitter();
    this.onDidChangeTreeData = this.change.event;
    this.folders = [];
    this.roots = [];
    this.filter = "";
    this.generation = 0;
    this.pinnedRefs = new Set();
    this.recentRefs = [];
    this.byLabel = false;
    this.resolveIcon = documentIcons(undefined);
    this.rowsById = new Map();
    this.drawn = new WeakMap();
  }

  dispose() {
    this.change.dispose();
  }

  groupByLabel(byLabel: boolean) {
    if (this.byLabel === byLabel) return;
    this.byLabel = byLabel;
    void setContext("spook.labelGroups", byLabel);
  }

  useIcons(paths: HomeData["icons"]) {
    if (this.iconPaths === paths) return;
    this.iconPaths = paths;
    this.resolveIcon = documentIcons(paths);
  }

  // Which files were open lately, once for every time the person looks.
  lookAtRecent(home: string) {
    if (this.recentHome !== home) this.takeRecent(home);
  }

  takeRecent(home: string) {
    this.recentHome = home;
    this.recentRefs = this.store.list(home);
  }

  lookAway() {
    this.recentHome = undefined;
  }

  draw(filter: string) {
    if (this.filter !== filter) {
      this.filter = filter;
      void setContext("spook.explorerFiltered", !!filter);
    }

    // A drag belongs to one root. New objects keep an earlier root from coming
    // back after switching to categories or clearing the filter.
    let roots: Root[] = filterExplorer(this.folders, filter).map((root) => ({
      ...root,
    }));
    const { remote } = this;
    const pinned = remote
      ? pinnedFiles(roots, this.store.pins(remote.home))
      : [];
    const recent = filter ? [] : recentFiles(roots, this.recentRefs, pinned);
    this.pinnedRefs = new Set(pinned.map((file) => file.ref));
    this.pinned = this.shortcuts("pinned", t("Pinned"), pinned);
    this.recent = this.shortcuts("recent", t("Recently opened"), recent);

    if (this.byLabel) roots = groupByLabel(roots);
    if (!filter)
      roots = roots.map((root) => ({ ...root, hint: emptyHint(root) }));
    this.roots = roots;
    this.rowsById = new Map();
    for (const file of this.files()) {
      const rows = this.rowsById.get(file.ref.id);
      if (rows) rows.push(file);
      else this.rowsById.set(file.ref.id, [file]);
    }
    this.redraw();
  }

  redraw() {
    this.change.fire(undefined);
  }

  // Only the rows that say something else than when they were drawn.
  drawChanged(files: Iterable<ExplorerFile> = this.files()) {
    const changed = [...files].filter(
      (file) =>
        this.drawn.has(file) && this.drawn.get(file) !== changingText(file),
    );
    if (changed.length) this.change.fire(changed);
  }

  // Draws the rows of what moved, and says whether the filter now matches other
  // rows. Then nothing is drawn yet, because all of them have to be.
  patch(states: ExplorerStates) {
    const rows = [...states.keys()].flatMap(
      (id) => this.rowsById.get(id) ?? [],
    );
    // A filter also looks at the status.
    const words = () => rows.map(searchableStatus).join("\n");
    const before = this.filter && words();
    const changed = applyExplorerStates(rows, states);
    if (this.filter && words() !== before) return true;

    this.drawChanged(changed);
    return false;
  }

  getChildren(node?: Node): Node[] {
    if (!node)
      return [this.pinned, this.recent, ...this.roots].filter(
        (root) => root !== undefined,
      );
    if (!this.belongs(node) || !("children" in node)) return [];
    if (!("categories" in node)) return node.children;
    return [
      ...(node.hint ? [node.hint] : []),
      ...node.categories,
      ...node.children,
    ];
  }

  getParent(node: Node): ProviderResult<Node> {
    if (!this.belongs(node)) return;
    if ("ref" in node) {
      const root = this.roots.find((folder) => folder.kind === node.ref.kind);
      return (
        this.shortcutsWith(node) ??
        root?.categories.find((group) => group.children.includes(node)) ??
        root
      );
    }

    if (node.kind === "category")
      return this.roots.find((folder) => folder.categories.includes(node));
    if (node.kind === "hint")
      return this.roots.find((folder) => folder.hint === node);
  }

  async getTreeItem(node: Node) {
    if (!this.belongs(node)) return new TreeItem(node.label);
    const { generation, byLabel, away, resolveIcon } = this;
    const isFile = "ref" in node;
    if (isFile) this.drawn.set(node, changingText(node));

    const item = await explorerRow(
      node,
      { generation, filtered: !!this.filter, byLabel, away, resolveIcon },
      {
        pinned: isFile && this.pinnedRefs.has(node.ref),
        shortcut: isFile ? this.shortcutsWith(node)?.kind : undefined,
      },
    );
    return generation === this.generation ? item : new TreeItem(node.label);
  }

  contains(file: ExplorerFile) {
    if (file.remote !== this.remote) return false;
    return (
      !!this.shortcutsWith(file) || explorerFiles(this.roots).includes(file)
    );
  }

  // The row of a document. When the person selected one of several, that one.
  rowOf(ref: DocumentRef, selected?: Node) {
    const root = this.roots.find((folder) => folder.kind === ref.kind);
    if (!root) return;

    const matches = (file: ExplorerFile) => sameReference(file.ref, ref);
    const isCopy =
      selected &&
      "ref" in selected &&
      matches(selected) &&
      (this.shortcutsWith(selected) ||
        root.categories.some((group) => group.children.includes(selected)));
    return isCopy ? selected : explorerFiles([root]).find(matches);
  }

  // Rows stay usable while a new connection to the same home loads fresh ones.
  private belongs(node: Node) {
    return !!this.remote && node.remote.home === this.remote.home;
  }

  private shortcuts(
    kind: Shortcuts["kind"],
    label: string,
    files: ExplorerFile[],
  ): Shortcuts | undefined {
    if (!this.remote || !files.length) return;
    const children = files.map((file) => ({ ...file }));
    return { kind, label, remote: this.remote, children };
  }

  private shortcutsWith(file: ExplorerFile) {
    return [this.pinned, this.recent].find((group) =>
      group?.children.includes(file),
    );
  }

  // Pins, recent files and label groups are copies of the rows in the folders.
  private files() {
    return new Set([
      ...explorerFiles(this.folders),
      ...explorerFiles(this.roots),
      ...(this.pinned?.children ?? []),
      ...(this.recent?.children ?? []),
    ]);
  }
}
