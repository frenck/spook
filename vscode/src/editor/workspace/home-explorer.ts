import { t } from "../../i18n.ts";
import { wasState, type Away } from "../../connection/away.ts";
import { sidebarVoice, tellAway } from "../away-notice.ts";
import { focusedTreeItem } from "../focused-tree-item.ts";
import { display } from "../explore/inspection/attributes.ts";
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
  workspace,
  type ExtensionContext,
  type TreeViewOptions,
  type Uri,
} from "vscode";
import type { Remote } from "../../connection/session.ts";
import type { DocumentRef, Draft } from "../drafts/draft.ts";
import type { HomeData } from "../home/home-data.ts";
import { documentIcons } from "./icons/document-icons.ts";
import { categoryCommand, documentCategories } from "./document-categories.ts";
import {
  affectsCategories,
  applyExplorerStates,
  subscribeExplorerStates,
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
  label: string;
  remote: Remote;
  children: ExplorerFile[];
};
type Node = PinnedGroup | ExplorerFile | ExplorerFolder | ExplorerCategory;

const folderIcons = {
  automation: ["mdi:robot", "zap"],
  script: ["mdi:script-text", "file-code"],
  dashboard: ["mdi:view-dashboard", "dashboard"],
  scene: ["mdi:palette", "symbol-color"],
} as const;

async function treeItem(
  node: Node,
  generation: number,
  filtered: boolean,
  resolveIcon: ReturnType<typeof documentIcons>,
  pinned: boolean,
  shortcut: boolean,
  byLabel: boolean,
  away: Away | undefined,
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
    const [icon, fallback] = folderIcons[node.kind];
    item.iconPath = await resolveIcon(icon, fallback);
    item.id = (filtered ? "filtered/" : "") + node.kind;
    if (
      node.kind !== "scene" ||
      node.remote.client.result.capabilities.includes("scene.create")
    )
      item.contextValue = `spook.${node.kind}Folder`;
    item.description = node.unavailable
      ? t("Unavailable · Refresh to retry")
      : String(node.count);
    return item;
  }
  const item = new TreeItem(node.label);
  if (node.ref.kind === "scene") {
    item.id = (shortcut ? "pinned/" : "") + "scene/" + node.ref.id;
    item.description = node.inspect
      ? t("Inspect only")
      : node.sceneFile
        ? t("YAML file")
        : t("Managed");
    if (!node.inspect && !node.sceneFile)
      item.contextValue = pinned
        ? "spook.sceneDocument.pinned"
        : "spook.sceneDocument";
    item.tooltip = node.label + "\n" + node.ref.id;
    item.accessibilityInformation = {
      label: t("{0}, scene, {1}", node.label, node.ref.id),
    };
    item.iconPath = await resolveIcon(node.icon, node.fallback);
    item.command = {
      command: "spook.openExplorerFile",
      title: node.inspect ? t("Inspect Scene") : t("Open Scene"),
      arguments: [generation, node.ref],
    };
    return item;
  }
  const status = node.status && wasState(node.status, !!away);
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
    ? t("Generated ↗")
    : node.ref.kind === "dashboard" && status
      ? status
      : node.filename;
  item.accessibilityInformation = {
    label: [
      node.label,
      t(node.ref.kind),
      status,
      shortcut ? t("Pinned shortcut") : pinned && t("Pinned"),
      !node.generated && node.filename,
      node.labels?.length && t("Labels") + " · " + node.labels.join(", "),
    ]
      .filter(Boolean)
      .join(", "),
  };
  item.tooltip = [node.label, node.ref.id, status, node.labels?.join(", ")]
    .filter(Boolean)
    .join(" · ");
  item.iconPath = await resolveIcon(node.icon, node.fallback);
  item.command = {
    command: "spook.openExplorerFile",
    title: t("Open"),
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
  inspectScene?: (remote: Remote, id: string) => Promise<void>,
  openSceneFile?: (
    remote: Remote,
    ref: DocumentRef,
    file: { key?: string },
  ) => Promise<void>,
) {
  const change = new EventEmitter<Node[] | undefined>();
  // While the home is away, this is still the connection that filled the rows.
  let current: Remote | undefined;
  let away: Away | undefined;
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

  const options: TreeViewOptions<Node> = {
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
        if (!node) return [...(pinned ? [pinned] : []), ...roots];
        if (!belongs(node) || !("children" in node)) return [];
        return node.kind === "category" || node.kind === "pinned"
          ? node.children
          : [...node.categories, ...node.children];
      },
      getParent(node) {
        if (!belongs(node)) return;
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
        if (!belongs(node)) return new TreeItem(node.label);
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
          away,
        );
        return expected === generation ? item : new TreeItem(node.label);
      },
    },
  };

  // Rows stay usable while a new connection to the same home loads fresh ones.
  function belongs(node: Node) {
    return !!current && node.remote.home === current.home;
  }

  const view = window.createTreeView("spook.home", options);
  const voice = sidebarVoice(view, 0, () => roots.length > 0);
  function focusDocuments() {
    return commands.executeCommand("spook.home.focus");
  }
  function message(value: string | undefined) {
    voice.say(value);
  }

  function revealActive() {
    if (!view.visible) return;
    const uri = window.activeTextEditor?.document.uri;
    if (!uri || !current) return;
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
            label: t("Pinned"),
            remote: current,
            children: matches.map((file) => ({ ...file })),
          }
        : undefined;
    const description = current
      ? [byLabel && t("Labels"), filter].filter(Boolean).join(" · ") ||
        undefined
      : undefined;
    view.description = description;
    if (cached.length)
      message(
        roots.length
          ? undefined
          : t("No matching documents. Change or clear the filter."),
      );
    change.fire(undefined);
  }

  // A state packet may arrive after get_states but before the other catalog
  // requests resolve. Replay it onto that result before displaying it.
  let pendingStates: Map<string, string> | undefined;
  function patchStates(states: Map<string, string>) {
    if (pendingStates)
      for (const [id, state] of states) pendingStates.set(id, state);
    const changed = applyExplorerStates(cached, states);
    if (!changed.length) return;
    // Status text is searchable, and label groups and pins use copied rows.
    if (filter || byLabel || pinned) redraw();
    else change.fire(changed);
  }

  async function refresh() {
    clearTimeout(timer);
    const remote = current;
    const pending = ++revision;
    if (!remote || away || !view.visible) return;
    pendingStates = new Map();
    try {
      categories ??= loadCategories(remote);

      const folders = await explorerFolders(
        remote,
        categories.then((c) => c.assignments),
        undefined,
        categories.then((c) => c.folders),
        true,
      );
      if (revision !== pending) return;
      if (pendingStates.size) applyExplorerStates(folders, pendingStates);
      cached = folders;

      message(undefined);
    } catch {
      if (revision !== pending) return;
      cached = [];

      message(t("Could not load this home. Refresh to retry."));
    }
    pendingStates = undefined;
    redraw();
  }

  function watch(remote: Remote) {
    let stopped = false;
    const active = () => !stopped && remote === current && view.visible;
    function schedule() {
      clearTimeout(timer);
      timer = setTimeout(refresh, 400);
    }
    const events = ["lovelace_updated"];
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
          if (!active()) return;
          if (event_type === "label_registry_updated") {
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
          schedule();
        })
        .catch(() => undefined),
    );
    subscriptions.push(
      subscribeExplorerStates(remote, active, schedule, patchStates).catch(
        () => undefined,
      ),
    );
    return () => {
      stopped = true;
      for (const subscription of subscriptions)
        void subscription.then((stop) => stop?.());
    };
  }

  function stop() {
    stopWatching?.();
    stopWatching = undefined;
    categories = undefined;
    pendingStates = undefined;
    clearTimeout(timer);
    revision++;
  }

  function update(remote?: Remote, icons?: HomeData["icons"], lost?: Away) {
    if (lost && current?.home === lost.home) {
      away = lost;
      stop();
      // Only the text of the states changes. The rows stay where they are.
      change.fire(undefined);
      return;
    }

    const returned = !!remote && remote.home === current?.home;
    away = undefined;
    if (paths !== icons) {
      paths = icons;
      resolveIcon = documentIcons(paths);
    }
    if (remote !== current || !view.visible) {
      stop();
      if (!returned) byLabelOff();
      current = remote;
      view.title = display(remote?.name ?? "") || t("Home");
      // After a reconnect, the rows wait for the fresh ones to take over.
      if (!returned || !view.visible) {
        generation++;
        cached = [];
        message(undefined);
        redraw(returned ? filter : "");
      }
    }
    if (remote && view.visible) {
      stopWatching ??= watch(remote);
      void refresh();
    }
  }

  function byLabelOff() {
    if (!byLabel) return;
    byLabel = false;
    void commands.executeCommand("setContext", "spook.labelGroups", false);
  }

  function contains(file: ExplorerFile) {
    return (
      file.remote === current &&
      (pinned?.children.includes(file) ||
        roots.some(
          (folder) =>
            folder.children.includes(file) ||
            folder.categories.some((category) =>
              category.children.includes(file),
            ),
        ))
    );
  }

  // An open file is right here. Anything else has to come from the home.
  async function openWhileAway(home: string, ref: DocumentRef, away: Away) {
    const doc = workspace.textDocuments.find((open) => {
      const draft = lookup(open.uri);
      return (
        draft?.home === home &&
        draft.ref.kind === ref.kind &&
        draft.ref.id === ref.id
      );
    });
    if (doc) await window.showTextDocument(doc, { preview: false });
    else await tellAway(away);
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
    voice,
    change,
    window.onDidChangeActiveTextEditor(revealActive),
    view.onDidChangeVisibility(() => {
      if (current && !away && view.visible !== !!stopWatching)
        update(current, paths);
    }),
    commands.registerCommand(
      "spook.openExplorerFile",
      async (expected: number, ref: DocumentRef) => {
        if (expected !== generation || !current) return;
        if (away) return openWhileAway(current.home, ref, away);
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
          if (ref.kind === "scene") {
            const scene = roots
              .find((root) => root.kind === "scene")
              ?.children.find((item) => item.ref.id === ref.id);
            if (!scene) return;
            if (scene.inspect) return await inspectScene?.(current, ref.id);
            if (scene.sceneFile)
              return await openSceneFile?.(current, ref, scene.sceneFile);
          }
          await open(current, ref);
        } catch (error) {
          void window.showErrorMessage(
            error instanceof Error
              ? error.message
              : t("Could not open this document."),
          );
        }
      },
    ),
    commands.registerCommand(
      "spook.renameExplorerDocument",
      async (target?: Node) => {
        // Keyboard shortcuts have no command argument. Never fall back to
        // the active editor when the tree selection has disappeared.
        const node = target ?? (await focusedTreeItem(view));
        if (
          !workspace.isTrusted ||
          !view.visible ||
          !current ||
          node?.remote !== current
        )
          return;
        if ("ref" in node) {
          if (
            !contains(node) ||
            node.inspect ||
            node.sceneFile ||
            node.generated
          )
            return;
          await commands.executeCommand("spook.renameDocument", node);
        } else if (
          node.kind === "category" &&
          !byLabel &&
          roots.some((root) => root.categories.includes(node))
        ) {
          await commands.executeCommand("spook.renameCategoryFolder", node);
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
          if (!contains(file)) return;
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
                : t("Could not add this entity to Watch."),
            );
        }
      },
    ),
    commands.registerCommand("spook.groupHomeFiles", async () => {
      if (!view.visible) await focusDocuments();
      const remote = current;
      if (!remote) return;
      const expected = generation;
      const choice = await window.showQuickPick(
        [
          {
            label: t("Categories"),
            description: byLabel ? undefined : t("Current"),
            detail: t(
              "One folder per category. Drag files to change their category.",
            ),
            labels: false,
          },
          {
            label: t("Labels"),
            description: byLabel ? t("Current") : undefined,
            detail: t(
              "Show each file under every matching label. Files without labels stay at the top level.",
            ),
            labels: true,
          },
        ],
        { title: t("Group Automations and Scripts") },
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
      if (!view.visible) await focusDocuments();
      if (!current) return;
      const expected = generation;
      const query = await window.showInputBox({
        title: t("Filter Home Assistant Documents"),
        placeHolder: t("Name, ID, filename, status, category or label"),
        value: filter,
        validateInput: (text) =>
          text.length > 200 ? t("Use a shorter filter.") : undefined,
      });
      if (query !== undefined && expected === generation && current)
        redraw(query.trim());
    }),
    commands.registerCommand("spook.clearExplorerFilter", () => redraw("")),
    commands.registerCommand("spook.refreshExplorer", () => {
      if (away) return commands.executeCommand("spook.tryAgain");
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
