import { type ExtensionContext, window } from "vscode";

import type { Away } from "../../connection/away.ts";
import { homeName, onHomeNames } from "../../connection/home-name.ts";
import type { Remote } from "../../connection/session.ts";
import { t } from "../../i18n.ts";
import { sidebarVoice } from "../away-notice.ts";
import type { HomeData } from "../home/home-data.ts";
import { categoryDrag } from "./categories/drag.ts";
import { registerNewFolder } from "./categories/folders.ts";
import {
  type ExplorerActions,
  registerExplorerCommands,
} from "./explorer-commands.ts";
import type { ExplorerFolder } from "./explorer-model.ts";
import type { Node } from "./explorer-rows.ts";
import { type FilePins, registerFilePins } from "./file-pins.ts";
import { HomeCatalog } from "./home-catalog.ts";
import { HomeTree } from "./home-tree.ts";

type Options = ExplorerActions & {
  // Which files are pinned, and which were open lately.
  store: FilePins;
  // Puts a file in another category, after a drag.
  move: Parameters<typeof categoryDrag>[1];
};

// The files of a home in the sidebar: what the home has, how that is shown,
// and what can be done with it.
export function registerExplorer(
  context: ExtensionContext,
  { store, move, ...actions }: Options,
) {
  const { lookup } = actions;
  const tree = new HomeTree(store);
  const catalog = new HomeCatalog({
    read: (folders) =>
      show(
        folders ?? [],
        folders ? undefined : t("Could not load this home. Refresh to retry."),
      ),
    moved(states) {
      if (tree.patch(states)) draw();
      else tree.drawChanged();
    },
  });
  let minute: ReturnType<typeof setInterval> | undefined;

  const view = window.createTreeView<Node>("spook.home", {
    treeDataProvider: tree,
    dragAndDropController: categoryDrag(
      () => tree.roots,
      move,
      () => !tree.byLabel,
    ),
  });
  const voice = sidebarVoice(view, 0, () => tree.roots.length > 0);

  function draw(filter = tree.filter) {
    tree.draw(filter);
    view.description = tree.remote
      ? [tree.byLabel && t("Labels"), filter].filter(Boolean).join(" · ") ||
        undefined
      : undefined;
    if (tree.folders.length)
      voice.say(
        tree.roots.length
          ? undefined
          : t("No matching items. Change or clear the filter."),
      );
  }

  function show(folders: ExplorerFolder[], problem?: string, filter?: string) {
    tree.folders = folders;
    voice.say(problem);
    draw(filter);
  }

  function revealActive() {
    const uri = window.activeTextEditor?.document.uri;
    if (!view.visible || !uri || !tree.remote) return;
    const draft = lookup(uri);
    if (!draft || draft.home !== tree.remote.home) return;

    // Keep the occurrence the person opened, including a shortcut.
    const file = tree.rowOf(draft.ref, view.selection[0]);
    // The tree may disappear while VS Code is expanding a parent.
    if (file)
      void view
        .reveal(file, { select: true, focus: false })
        .then(undefined, () => {});
  }

  function watch(remote: Remote) {
    tree.lookAtRecent(remote.home);
    catalog.watch(remote);
    // How long ago something ran changes without any news from the home.
    minute ??= setInterval(() => tree.drawChanged(), 60_000);
  }

  function stop() {
    catalog.stop();
    clearInterval(minute);
    minute = undefined;
  }

  function nameView() {
    view.title = tree.remote ? homeName(tree.remote) : t("Home");
  }

  function update(remote?: Remote, icons?: HomeData["icons"], lost?: Away) {
    if (lost && tree.remote?.home === lost.home) {
      tree.away = lost;
      stop();
      // Only the text of the states changes. The rows stay where they are.
      tree.redraw();
      return;
    }

    const returned = !!remote && remote.home === tree.remote?.home;
    tree.away = undefined;
    tree.useIcons(icons);
    if (remote !== tree.remote || !view.visible) {
      stop();
      if (!returned) tree.groupByLabel(false);
      tree.remote = remote;
      nameView();
      // After a reconnect, the rows wait for the fresh ones to take over.
      if (!returned || !view.visible) {
        tree.generation++;
        show([], undefined, returned ? tree.filter : "");
      }
    }
    if (remote && view.visible) watch(remote);
  }

  registerFilePins(context, {
    store,
    current: () => tree.remote,
    roots: () => tree.folders,
    lookup,
    redraw: draw,
  });
  registerNewFolder(
    context,
    () => tree.remote,
    () => {
      draw("");
      void catalog.reload();
    },
  );
  registerExplorerCommands(context, actions, {
    view,
    tree,
    catalog,
    draw,
    revealActive,
  });

  context.subscriptions.push(
    view,
    voice,
    onHomeNames(nameView),
    tree,
    window.onDidChangeActiveTextEditor(revealActive),
    view.onDidChangeVisibility(() => {
      if (!view.visible) tree.lookAway();
      const { remote, away } = tree;
      if (remote && !away && view.visible !== catalog.watching)
        update(remote, tree.iconPaths);
    }),
    {
      dispose() {
        stop();
        tree.remote = undefined;
      },
    },
  );
  return update;
}
