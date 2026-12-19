import {
  commands,
  EventEmitter,
  ThemeIcon,
  TreeItem,
  TreeItemCollapsibleState,
  window,
  type ExtensionContext,
  type Uri,
} from "vscode";
import type { Remote } from "../../connection/session.ts";
import type { DocumentRef, Draft } from "../drafts/draft.ts";
import type { HomeData } from "../home/home-data.ts";
import { documentIcons } from "./icons/document-icons.ts";
import { categoryCommand, documentCategories } from "./document-categories.ts";
import {
  affectsCategories,
  affectsExplorer,
  explorerFolders,
  type ExplorerCategory,
  type ExplorerFile,
  type ExplorerFolder,
} from "./explorer-model.ts";

type Node = ExplorerFile | ExplorerFolder | ExplorerCategory;

async function treeItem(
  node: Node,
  generation: number,
  resolveIcon: ReturnType<typeof documentIcons>,
) {
  if ("children" in node) {
    const item = new TreeItem(node.label, TreeItemCollapsibleState.Collapsed);
    item.iconPath = ThemeIcon.Folder;
    if (node.kind === "category") {
      item.id = node.scope + "-category/" + node.id;
      item.description = String(node.children.length);
      return item;
    }
    item.id = node.kind;
    item.contextValue = `spook.${node.kind}Folder`;
    item.description = node.unavailable
      ? "Unavailable · Refresh to retry"
      : String(node.count);
    return item;
  }
  const item = new TreeItem(node.label);
  item.id = node.ref.kind + "/" + node.ref.id;
  item.contextValue =
    node.ref.kind === "dashboard"
      ? "spook.dashboardDocument"
      : "spook.document";
  item.description = node.filename;
  item.tooltip = [node.label, node.ref.id, node.status]
    .filter(Boolean)
    .join(" · ");
  item.iconPath = await resolveIcon(node.icon, node.fallback);
  item.command = {
    command: "spook.openExplorerFile",
    title: "Open",
    arguments: [generation, node.ref],
  };
  return item;
}

export function registerExplorer(
  context: ExtensionContext,
  lookup: (uri: Uri) => Draft | undefined,
  open: (remote: Remote, ref: DocumentRef) => Promise<unknown>,
) {
  const change = new EventEmitter<void>();
  let current: Remote | undefined;
  let paths: HomeData["icons"];
  let resolveIcon = documentIcons(undefined);
  let generation = 0;
  let roots: ExplorerFolder[] = [];
  let timer: ReturnType<typeof setTimeout> | undefined;
  let stopWatching: (() => void) | undefined;
  let revision = 0;
  let categories: ReturnType<typeof documentCategories> | undefined;

  const view = window.createTreeView<Node>("spook.home", {
    treeDataProvider: {
      onDidChangeTreeData: change.event,
      getChildren(node) {
        if (!node) return roots;
        if (node.remote !== current || !("children" in node)) return [];
        return node.kind === "category"
          ? node.children
          : [...node.categories, ...node.children];
      },
      getParent(node) {
        if (node.remote !== current) return;
        if ("ref" in node) {
          const root = roots.find((folder) => folder.kind === node.ref.kind);
          return (
            root?.categories.find((group) => group.children.includes(node)) ??
            root
          );
        }
        if (node.kind === "category")
          return roots.find((folder) => folder.categories.includes(node));
        return;
      },
      async getTreeItem(node) {
        if (node.remote !== current) return new TreeItem(node.label);
        const expected = generation;
        const item = await treeItem(node, expected, resolveIcon);
        return expected === generation ? item : new TreeItem(node.label);
      },
    },
  });

  function revealActive() {
    const uri = window.activeTextEditor?.document.uri;
    if (!uri || !view.visible || !current) return;
    const draft = lookup(uri);
    if (!draft || draft.home !== current.home) return;
    const folder = roots.find((node) => node.kind === draft.kind);
    if (!folder) return;
    const matches = (child: ExplorerFile) => child.ref.id === draft.ref.id;
    let file = folder.children.find(matches);
    for (const category of folder.categories) {
      if (file) break;
      file = category.children.find(matches);
    }
    // The tree may disappear while VS Code is expanding a parent.
    if (file)
      void view
        .reveal(file, { select: true, focus: false })
        .then(undefined, () => {});
  }

  async function refresh() {
    clearTimeout(timer);
    const remote = current;
    const pending = ++revision;
    if (!remote || !view.visible) return;
    try {
      categories ??= documentCategories(remote);
      const folders = await explorerFolders(remote, categories);
      if (revision !== pending) return;
      roots = folders;
      view.message = undefined;
    } catch {
      if (revision !== pending) return;
      roots = [];
      view.message = "Could not load this home. Refresh to retry.";
    }
    change.fire();
  }

  function watch(remote: Remote) {
    const events = ["state_changed", "lovelace_updated"];
    if (categoryCommand(remote))
      events.push("category_registry_updated", "entity_registry_updated");
    const subscriptions = events.map((event_type) =>
      remote.client
        .subscribe("subscribe_events", { event_type }, (event) => {
          if (remote !== current || !view.visible) return;
          if (event_type === "state_changed") {
            if (!affectsExplorer(event)) return;
          } else if (event_type !== "lovelace_updated") {
            if (!affectsCategories(event_type, event)) return;
            categories = undefined;
            revision++;
          }
          clearTimeout(timer);
          timer = setTimeout(refresh, 400);
        })
        .catch(() => undefined),
    );
    return () => {
      for (const subscription of subscriptions)
        void subscription.then((stop) => stop?.());
    };
  }

  function update(remote?: Remote, icons?: HomeData["icons"]) {
    if (paths !== icons) {
      paths = icons;
      resolveIcon = documentIcons(paths);
    }
    if (remote !== current || !view.visible) {
      stopWatching?.();
      stopWatching = undefined;
      categories = undefined;
      clearTimeout(timer);
      revision++;
      generation++;
      roots = [];
      current = remote;
      view.description = remote?.name;
      view.message = undefined;
      change.fire();
    }
    if (remote && view.visible) {
      stopWatching ??= watch(remote);
      void refresh();
    }
  }

  context.subscriptions.push(
    view,
    change,
    window.onDidChangeActiveTextEditor(revealActive),
    view.onDidChangeVisibility(() => update(current, paths)),
    commands.registerCommand(
      "spook.openExplorerFile",
      async (expected: number, ref: DocumentRef) => {
        if (expected !== generation || !current) return;
        try {
          await open(current, ref);
        } catch (error) {
          void window.showErrorMessage(
            error instanceof Error
              ? error.message
              : "Could not open this document.",
          );
        }
      },
    ),
    commands.registerCommand("spook.showExplorer", () =>
      commands.executeCommand("spook.home.focus"),
    ),
    commands.registerCommand("spook.refreshExplorer", () => {
      categories = undefined;
      return refresh();
    }),
    {
      dispose() {
        revision++;
        current = undefined;
        clearTimeout(timer);
        stopWatching?.();
      },
    },
  );
  return update;
}
