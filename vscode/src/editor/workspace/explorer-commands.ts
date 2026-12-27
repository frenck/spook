import {
  commands,
  type ExtensionContext,
  type TreeView,
  type Uri,
  window,
  workspace,
} from "vscode";

import type { Remote } from "../../connection/session.ts";
import { t } from "../../i18n.ts";
import { messageOf } from "../../protocol/values.ts";
import { tellAway } from "../away-notice.ts";
import type { DocumentRef, Draft } from "../drafts/draft.ts";
import { sameReference } from "../drafts/kinds.ts";
import { focusedTreeItem } from "../focused-tree-item.ts";
import type { ExplorerFile } from "./explorer-model.ts";
import type { Node } from "./explorer-rows.ts";
import type { HomeCatalog } from "./home-catalog.ts";
import type { HomeTree } from "./home-tree.ts";
import { rowPreview } from "./preview.ts";

// What the rest of the editor does with a row.
export type ExplorerActions = {
  lookup: (uri: Uri) => Draft | undefined;
  open: (
    remote: Remote,
    ref: DocumentRef,
    preview: boolean,
  ) => Promise<unknown>;
  watchDocument: (remote: Remote, id: string) => Promise<void>;
  showGenerated: (remote: Remote, id: string) => Promise<void>;
  inspectScene: (remote: Remote, id: string) => Promise<void>;
  openSceneFile: (
    remote: Remote,
    ref: DocumentRef,
    file: { key?: string },
    preview: boolean,
  ) => Promise<void>;
};

type Explorer = {
  view: TreeView<Node>;
  tree: HomeTree;
  catalog: HomeCatalog;
  draw: (filter?: string) => void;
  revealActive: () => void;
};

async function openFile(
  tree: HomeTree,
  actions: ExplorerActions,
  ref: DocumentRef,
  preview: boolean,
) {
  const { remote, away } = tree;
  if (!remote) return;
  if (away) {
    // An open file is right here. Anything else has to come from the home.
    const doc = workspace.textDocuments.find((open) => {
      const draft = actions.lookup(open.uri);
      return draft?.home === remote.home && sameReference(draft.ref, ref);
    });
    if (doc) await window.showTextDocument(doc, { preview });
    else await tellAway(away);
    return;
  }

  const root = tree.roots.find(({ kind }) => kind === ref.kind);
  if (
    ref.kind === "dashboard" &&
    root?.children.some((file) => file.ref === ref && file.generated)
  )
    return actions.showGenerated(remote, ref.id);

  if (ref.kind === "scene") {
    const scene = root?.children.find((file) => file.ref.id === ref.id);
    if (!scene) return;
    if (scene.inspect) return actions.inspectScene(remote, ref.id);
    if (scene.sceneFile)
      return actions.openSceneFile(remote, ref, scene.sceneFile, preview);
  }
  await actions.open(remote, ref, preview);
}

// The automation or script to watch: the one of the row, or else the open one.
function watchable(
  tree: HomeTree,
  lookup: ExplorerActions["lookup"],
  file: ExplorerFile | undefined,
) {
  let ref = file && tree.contains(file) ? file.ref : undefined;
  if (!file) {
    const doc = window.activeTextEditor?.document;
    const draft = doc && lookup(doc.uri);
    if (draft && draft.home === tree.remote?.home && !draft.isNew)
      ref = draft.ref;
  }
  if (ref?.kind !== "automation" && ref?.kind !== "script") return;
  return ref.id.startsWith(ref.kind + ".") ? ref.id : undefined;
}

async function rename(tree: HomeTree, node: Node) {
  if ("ref" in node) {
    const editable = !node.inspect && !node.sceneFile && !node.generated;
    if (tree.contains(node) && editable)
      await commands.executeCommand("spook.renameDocument", node);
  } else if (
    node.kind === "category" &&
    !tree.byLabel &&
    tree.roots.some((root) => root.categories.includes(node))
  )
    await commands.executeCommand("spook.renameCategoryFolder", node);
}

async function askGrouping(byLabel: boolean) {
  const current = t("Current");
  const choice = await window.showQuickPick(
    [
      {
        label: t("Categories"),
        description: byLabel ? undefined : current,
        detail: t(
          "One folder per category. Drag files to change their category.",
        ),
        labels: false,
      },
      {
        label: t("Labels"),
        description: byLabel ? current : undefined,
        detail: t(
          "Show each file under every matching label. Files without labels stay at the top level.",
        ),
        labels: true,
      },
    ],
    { title: t("Group Automations and Scripts") },
  );
  return choice?.labels;
}

export function registerExplorerCommands(
  context: ExtensionContext,
  actions: ExplorerActions,
  { view, tree, catalog, draw, revealActive }: Explorer,
) {
  const preview = rowPreview();

  async function focusView() {
    if (!view.visible) await commands.executeCommand("spook.home.focus");
  }

  context.subscriptions.push(
    commands.registerCommand(
      "spook.openExplorerFile",
      async (expected: number, ref: DocumentRef) => {
        if (expected !== tree.generation || !tree.remote) return;
        const row = [tree.remote.home, ref.kind, ref.id].join(" ");
        try {
          await preview(row, (preview) =>
            openFile(tree, actions, ref, preview),
          );
        } catch (error) {
          void window.showErrorMessage(
            messageOf(error, t("Could not open this document.")),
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
          workspace.isTrusted &&
          view.visible &&
          tree.remote &&
          node?.remote === tree.remote
        )
          await rename(tree, node);
      },
    ),

    commands.registerCommand(
      "spook.watchDocument",
      async (file?: ExplorerFile) => {
        const { remote } = tree;
        const id = watchable(tree, actions.lookup, file);
        if (!remote || !id) return;
        try {
          await actions.watchDocument(remote, id);
        } catch (error) {
          if (tree.remote === remote)
            void window.showErrorMessage(
              messageOf(error, t("Could not add this entity to Watch.")),
            );
        }
      },
    ),

    commands.registerCommand("spook.groupHomeFiles", async () => {
      await focusView();
      const { remote, generation, byLabel } = tree;
      if (!remote) return;

      const labels = await askGrouping(byLabel);
      if (
        labels === undefined ||
        tree.remote !== remote ||
        tree.generation !== generation ||
        tree.byLabel === labels
      )
        return;
      tree.generation++;
      tree.groupByLabel(labels);
      draw();
      revealActive();
    }),

    commands.registerCommand("spook.filterExplorer", async () => {
      await focusView();
      if (!tree.remote) return;
      const { generation } = tree;
      const query = await window.showInputBox({
        title: t("Filter Home"),
        placeHolder: t("Name, ID, filename, status, category or label"),
        value: tree.filter,
        validateInput: (text) =>
          text.length > 200 ? t("Use a shorter filter.") : undefined,
      });
      if (query !== undefined && tree.generation === generation && tree.remote)
        draw(query.trim());
    }),
    commands.registerCommand("spook.clearExplorerFilter", () => draw("")),

    commands.registerCommand("spook.refreshExplorer", () => {
      if (tree.away) return commands.executeCommand("spook.tryAgain");
      if (tree.remote) tree.takeRecent(tree.remote.home);
      return catalog.reload();
    }),
  );
}
