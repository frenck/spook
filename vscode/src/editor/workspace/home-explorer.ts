import { groupByLabel } from "./labels/groups.ts";
import { registerFilePins, type FilePins } from "./file-pins.ts";
import { categoryDrag } from "./categories/drag.ts";
import { categoryFolders, registerNewFolder } from "./categories/folders.ts";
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
  filterExplorer,
  pinnedFiles,
  type ExplorerCategory,
  type ExplorerFile,
  type ExplorerFolder,
} from "./explorer-model.ts";

async function loadCategories(remote: Remote) {
  const [assignments, automation, script] = await Promise.all([
    documentCategories(remote),
    categoryFolders(remote, "automation").catch(() => []),
    categoryFolders(remote, "script").catch(() => []),
  ]);
  return { assignments, folders: { automation, script } };
}

type PinnedGroup = {
  kind: "pinned";
  label: "Pinned";
  remote: Remote;
  children: ExplorerFile[];
};
type Node = PinnedGroup | ExplorerFile | ExplorerFolder | ExplorerCategory;

async function treeItem(
  node: Node,
  generation: number,
  filtered: boolean,
  resolveIcon: ReturnType<typeof documentIcons>,
  pinned: boolean,
  shortcut: boolean,
  byLabel: boolean,
) {
  if ("children" in node) {
    const item = new TreeItem(
      node.label,
      filtered || node.kind === "pinned"
        ? TreeItemCollapsibleState.Expanded
        : TreeItemCollapsibleState.Collapsed,
    );
    if (node.kind === "pinned") {
      item.id = "pinned";
      item.iconPath = new ThemeIcon("pinned");
      item.description = String(node.children.length);
      return item;
    }
    item.iconPath = ThemeIcon.Folder;
    if (node.kind === "category") {
      item.contextValue = byLabel
        ? "spook.labelFolder"
        : `spook.${node.scope}CategoryFolder`;
      if (byLabel) item.iconPath = new ThemeIcon("tag");
      if (node.icon) item.iconPath = await resolveIcon(node.icon, "folder");
      item.id =
        (filtered ? "filtered/" : "") +
        node.scope +
        (byLabel
          ? "-label/" + JSON.stringify(node.id)
          : "-category/" + node.id);
      item.description = String(node.children.length);
      return item;
    }
    item.id = (filtered ? "filtered/" : "") + node.kind;
    item.contextValue = `spook.${node.kind}Folder`;
    item.description = node.unavailable
      ? "Unavailable · Refresh to retry"
      : String(node.count);
    return item;
  }
  const item = new TreeItem(node.label);
  item.id =
    (shortcut
      ? "pinned/"
      : node.labelGroup
        ? "label/" + JSON.stringify(node.labelGroup) + "/"
        : "") +
    node.ref.kind +
    "/" +
    node.ref.id;
  item.contextValue =
    node.ref.kind === "dashboard"
      ? "spook.dashboardDocument"
      : "spook.document";
  if (pinned) item.contextValue += ".pinned";
  if (node.generated) item.contextValue = "spook.generatedDashboard";
  item.description = node.generated
    ? "Generated ↗"
    : node.ref.kind === "dashboard" && node.status
      ? node.status
      : node.filename;
  item.accessibilityInformation = {
    label: [
      node.label,
      node.ref.kind,
      node.status,
      shortcut ? "Pinned shortcut" : pinned && "Pinned",
      !node.generated && node.filename,
      node.labels?.length && "Labels · " + node.labels.join(", "),
    ]
      .filter(Boolean)
      .join(", "),
  };
  item.tooltip = [node.label, node.ref.id, node.status, node.labels?.join(", ")]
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
  store: FilePins,
  move?: Parameters<typeof categoryDrag>[1],
  watchDocument?: (remote: Remote, id: string) => Promise<void>,
  showGenerated?: (remote: Remote, id: string) => Promise<void>,
) {
  const change = new EventEmitter<void>();
  let current: Remote | undefined;
  let paths: HomeData["icons"];
  let resolveIcon = documentIcons(undefined);
  let generation = 0;
  let cached: ExplorerFolder[] = [];
  let roots: ExplorerFolder[] = [];
  let pinned: PinnedGroup | undefined;
  let originals = new Set<DocumentRef>();
  let byLabel = false;
  let filter = "";
  let timer: ReturnType<typeof setTimeout> | undefined;
  let stopWatching: (() => void) | undefined;
  let revision = 0;
  let categories: ReturnType<typeof loadCategories> | undefined;

  const view = window.createTreeView<Node>("spook.home", {
    dragAndDropController: move
      ? categoryDrag(
          () => roots,
          move,
          () => !byLabel,
        )
      : undefined,
    treeDataProvider: {
      onDidChangeTreeData: change.event,
      getChildren(node) {
        if (!node) return pinned ? [pinned, ...roots] : roots;
        if (node.remote !== current || !("children" in node)) return [];
        return node.kind === "category" || node.kind === "pinned"
          ? node.children
          : [...node.categories, ...node.children];
      },
      getParent(node) {
        if (node.remote !== current) return;
        if ("ref" in node) {
          if (pinned?.children.includes(node)) return pinned;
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
        const shortcut = "ref" in node && !!pinned?.children.includes(node);
        const item = await treeItem(
          node,
          expected,
          !!filter,
          resolveIcon,
          shortcut || ("ref" in node && originals.has(node.ref)),
          shortcut,
          byLabel,
        );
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
    // Keep the occurrence the user opened, including a pinned shortcut.
    const [selected] = view.selection;
    let file =
      selected &&
      "ref" in selected &&
      selected.ref.kind === draft.kind &&
      matches(selected) &&
      (pinned?.children.includes(selected) ||
        folder.categories.some((group) => group.children.includes(selected)))
        ? selected
        : folder.children.find(matches);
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

  function redraw(query = filter) {
    if (filter !== query) {
      filter = query;
      void commands.executeCommand(
        "setContext",
        "spook.explorerFiltered",
        !!filter,
      );
    }
    // A drag is scoped to a root. Do not revive an earlier root when
    // switching back to categories or clearing a filter.
    roots = filterExplorer(cached, filter).map((root) => ({ ...root }));
    const matches = current ? pinnedFiles(roots, store.pins(current.home)) : [];
    originals = new Set(matches.map((file) => file.ref));
    if (byLabel) roots = groupByLabel(roots);
    pinned =
      current && matches.length
        ? {
            kind: "pinned",
            label: "Pinned",
            remote: current,
            children: matches.map((file) => ({ ...file })),
          }
        : undefined;
    view.description = current
      ? [current.name, byLabel && "Labels", filter].filter(Boolean).join(" · ")
      : undefined;
    if (cached.length)
      view.message = roots.length
        ? undefined
        : "No matching documents. Change or clear the filter.";
    change.fire();
  }

  async function refresh() {
    clearTimeout(timer);
    const remote = current;
    const pending = ++revision;
    if (!remote || !view.visible) return;
    try {
      categories ??= loadCategories(remote);
      const folders = await explorerFolders(
        remote,
        categories.then((c) => c.assignments),
        undefined,
        categories.then((c) => c.folders),
      );
      if (revision !== pending) return;
      cached = folders;
      view.message = undefined;
    } catch {
      if (revision !== pending) return;
      cached = [];
      view.message = "Could not load this home. Refresh to retry.";
    }
    redraw();
  }

  function watch(remote: Remote) {
    const events = ["state_changed", "lovelace_updated"];
    if (remote.client.result.capabilities.includes("dashboard.sources"))
      events.push("panels_updated");
    const labels = remote.client.result.capabilities.includes(
      "editor.change_labels",
    );
    const groups = categoryCommand(remote);
    if (groups) events.push("category_registry_updated");
    if (labels) events.push("label_registry_updated");
    if (groups || labels) events.push("entity_registry_updated");
    const subscriptions = events.map((event_type) =>
      remote.client
        .subscribe("subscribe_events", { event_type }, (event) => {
          if (remote !== current || !view.visible) return;
          if (event_type === "state_changed") {
            if (!affectsExplorer(event)) return;
          } else if (event_type === "label_registry_updated") {
            revision++;
          } else if (
            event_type === "lovelace_updated" ||
            event_type === "panels_updated"
          ) {
            revision++;
          } else {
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
      cached = [];
      const query = remote?.home === current?.home ? filter : "";
      if (current?.home !== remote?.home && byLabel) {
        byLabel = false;
        void commands.executeCommand("setContext", "spook.labelGroups", false);
      }
      current = remote;
      view.message = undefined;
      redraw(query);
    }
    if (remote && view.visible) {
      stopWatching ??= watch(remote);
      void refresh();
    }
  }

  registerFilePins(
    context,
    store,
    () => current,
    () => cached,
    lookup,
    redraw,
  );
  registerNewFolder(
    context,
    () => current,
    () => {
      categories = undefined;
      redraw("");
      void refresh();
    },
  );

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
          if (
            ref.kind === "dashboard" &&
            roots.some((root) =>
              root.children.some((file) => file.ref === ref && file.generated),
            )
          ) {
            await showGenerated?.(current, ref.id);
            return;
          }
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
    commands.registerCommand(
      "spook.watchDocument",
      async (file?: ExplorerFile) => {
        const remote = current;
        if (!remote || !watchDocument) return;
        let ref: DocumentRef;
        if (file) {
          if (
            file.remote !== remote ||
            !(
              pinned?.children.includes(file) ||
              roots.some(
                (folder) =>
                  folder.children.includes(file) ||
                  folder.categories.some((category) =>
                    category.children.includes(file),
                  ),
              )
            )
          )
            return;
          ref = file.ref;
        } else {
          const doc = window.activeTextEditor?.document;
          const draft = doc && lookup(doc.uri);
          if (!draft || draft.home !== remote.home || draft.isNew) return;
          ref = draft.ref;
        }
        if (
          (ref.kind !== "automation" && ref.kind !== "script") ||
          !ref.id.startsWith(ref.kind + ".")
        )
          return;
        try {
          await watchDocument(remote, ref.id);
        } catch (error) {
          if (current === remote)
            void window.showErrorMessage(
              error instanceof Error
                ? error.message
                : "Could not add this entity to Watch.",
            );
        }
      },
    ),
    commands.registerCommand("spook.showExplorer", () =>
      commands.executeCommand("spook.home.focus"),
    ),
    commands.registerCommand("spook.groupHomeFiles", async () => {
      await commands.executeCommand("spook.home.focus");
      const remote = current;
      if (!remote) return;
      const expected = generation;
      const choice = await window.showQuickPick(
        [
          {
            label: "Categories",
            description: byLabel ? undefined : "Current",
            detail:
              "One folder per category. Drag files to change their category.",
            labels: false,
          },
          {
            label: "Labels",
            description: byLabel ? "Current" : undefined,
            detail:
              "Show each file under every matching label. Files without labels stay at the top level.",
            labels: true,
          },
        ],
        { title: "Group Automations and Scripts" },
      );
      if (
        !choice ||
        current !== remote ||
        expected !== generation ||
        choice.labels === byLabel
      )
        return;
      byLabel = choice.labels;
      generation++;
      void commands.executeCommand("setContext", "spook.labelGroups", byLabel);
      redraw();
      revealActive();
    }),
    commands.registerCommand("spook.filterExplorer", async () => {
      await commands.executeCommand("spook.home.focus");
      if (!current) return;
      const expected = generation;
      const query = await window.showInputBox({
        title: "Filter Home Assistant Explorer",
        placeHolder: "Name, ID, filename, status, category or label",
        value: filter,
        validateInput: (text) =>
          text.length > 200 ? "Use a shorter filter." : undefined,
      });
      if (query !== undefined && expected === generation && current)
        redraw(query.trim());
    }),
    commands.registerCommand("spook.clearExplorerFilter", () => redraw("")),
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
