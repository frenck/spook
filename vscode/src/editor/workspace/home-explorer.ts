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
import {
  affectsExplorer,
  explorerFolders,
  type ExplorerFile,
  type ExplorerFolder,
} from "./explorer-model.ts";

type Node = ExplorerFile | ExplorerFolder;

function treeItem(node: Node, generation: number) {
  if ("children" in node) {
    const item = new TreeItem(node.label, TreeItemCollapsibleState.Collapsed);
    item.id = node.kind;
    item.contextValue = `spook.${node.kind}Folder`;
    item.iconPath = ThemeIcon.Folder;
    item.description = node.unavailable
      ? "Unavailable · Refresh to retry"
      : String(node.children.length);
    return item;
  }
  const item = new TreeItem(node.label);
  item.id = node.ref.kind + "/" + node.ref.id;
  item.contextValue = "spook.document";
  item.description = node.filename;
  item.tooltip = [node.label, node.ref.id, node.status]
    .filter(Boolean)
    .join(" · ");
  item.iconPath = new ThemeIcon(node.icon);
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
  let generation = 0;
  let roots: ExplorerFolder[] = [];
  let timer: ReturnType<typeof setTimeout> | undefined;
  let stopWatching: (() => void) | undefined;
  let revision = 0;

  const view = window.createTreeView<Node>("spook.home", {
    treeDataProvider: {
      onDidChangeTreeData: change.event,
      getChildren(node) {
        if (!node) return roots;
        return node.remote === current && "children" in node
          ? node.children
          : [];
      },
      getParent(node) {
        if ("ref" in node)
          return roots.find((folder) => folder.kind === node.ref.kind);
        return;
      },
      getTreeItem(node) {
        return treeItem(node, node.remote === current ? generation : -1);
      },
    },
  });

  function revealActive() {
    const uri = window.activeTextEditor?.document.uri;
    if (!uri || !view.visible || !current) return;
    const draft = lookup(uri);
    if (!draft || draft.home !== current.home) return;
    const folder = roots.find((node) => node.kind === draft.kind);
    const file = folder?.children.find(
      (child) => child.ref.id === draft.ref.id,
    );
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
      const folders = await explorerFolders(remote);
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
    function schedule() {
      if (remote !== current || !view.visible) return;
      clearTimeout(timer);
      timer = setTimeout(refresh, 400);
    }
    const subscriptions = ["state_changed", "lovelace_updated"].map(
      (event_type) =>
        remote.client
          .subscribe("subscribe_events", { event_type }, (event) => {
            if (event_type !== "state_changed" || affectsExplorer(event))
              schedule();
          })
          .catch(() => undefined),
    );
    return () => {
      for (const subscription of subscriptions)
        void subscription.then((stop) => stop?.());
    };
  }

  function update(remote?: Remote) {
    if (remote !== current || !view.visible) {
      stopWatching?.();
      stopWatching = undefined;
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
    view.onDidChangeVisibility(() => update(current)),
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
    commands.registerCommand("spook.refreshExplorer", refresh),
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
