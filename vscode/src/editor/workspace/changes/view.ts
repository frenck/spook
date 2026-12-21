import { countText, t } from "../../../i18n.ts";
import { accessible } from "../../accessibility.ts";
import {
  commands,
  EventEmitter,
  ThemeIcon,
  TreeItem,
  TreeItemCollapsibleState,
  window,
  workspace,
  type ExtensionContext,
  type Uri,
} from "vscode";
import type { Remote } from "../../../connection/session.ts";
import type { EditorAPI } from "../../drafts/draft.ts";
import {
  blockedOriginal,
  checkRevisions,
  type RevisionState,
} from "./revisions.ts";
import type { LocalDraft } from "../../drafts/restore.ts";
import type { DraftFiles } from "../draft-files.ts";
import { draftGroups } from "./model.ts";
import { monitorDrafts } from "./monitor.ts";

type Home = ReturnType<typeof draftGroups>[number];
type Row = Home["children"][number];

export function registerLocalDrafts(
  context: ExtensionContext,
  files: Pick<
    DraftFiles,
    "localChanges" | "lookup" | "reopenLocal" | "onDraftChange"
  >,
  current: () => Remote | undefined,
  api: Pick<EditorAPI, "open">,
) {
  const change = new EventEmitter<void>();
  let generation = 0;
  let checked = new Map<string, RevisionState>();
  let groups: Home[] = [];
  let cache = new Map<string, LocalDraft | null>();
  let rows = new Map<number, Row>();
  let next = 0;
  const handles = new WeakMap<Row, number>();
  const view = window.createTreeView<Home | Row>("spook.localChanges", {
    treeDataProvider: {
      onDidChangeTreeData: change.event,
      getChildren(node) {
        return !node ? groups : "children" in node ? node.children : [];
      },
      getTreeItem(node) {
        if ("children" in node) {
          const item = new TreeItem(
            node.label,
            TreeItemCollapsibleState.Expanded,
          );
          item.iconPath = new ThemeIcon("home");
          item.description = [
            node.home === current()?.home ? t("Connected") : "",
            node.children.length,
          ]
            .filter(Boolean)
            .join(" · ");
          item.accessibilityInformation = accessible(
            node.label,
            node.home === current()?.home ? t("Connected") : t("Offline"),
            countText(
              node.children.length,
              "{0} local draft",
              "{0} local drafts",
            ),
          );
          return item;
        }
        const { entry } = node;
        const item = new TreeItem(node.label);
        item.id = entry.id;
        item.description = node.description;
        item.tooltip = node.detail;
        item.accessibilityInformation = accessible(
          node.label,
          node.identifier,
          node.description,
          !entry.key.startsWith("new:") &&
            entry.hasOriginal === false &&
            t("No local original"),
        );
        item.iconPath = new ThemeIcon(
          entry.creationPending ||
            node.revisionState === "changed" ||
            blockedOriginal(node.revisionState)
            ? "warning"
            : entry.dirty
              ? "circle-filled"
              : "edit",
        );
        item.contextValue = entry.key.startsWith("new:")
          ? "spook.newLocal"
          : entry.hasOriginal
            ? "spook.changedLocal"
            : "spook.recoveredLocal";
        if (
          current()?.home === entry.home &&
          !entry.key.startsWith("new:") &&
          !blockedOriginal(node.revisionState)
        )
          item.contextValue +=
            node.revisionState === "changed" ? ".conflict" : ".connected";
        item.command = {
          command: "spook.reopenLocal",
          title: t("Open Local Draft"),
          arguments: [handles.get(node)],
        };
        return item;
      },
    },
  });
  const monitor = monitorDrafts(
    () => files.localChanges(cache),
    ({ found, unreadable }) => {
      groups = draftGroups(found, current()?.home, checked);
      rows = new Map();
      for (const group of groups)
        for (const row of group.children) {
          handles.set(row, ++next);
          rows.set(next, row);
        }
      view.description = found.length ? String(found.length) : undefined;
      view.message = unreadable
        ? t(
            "Some recovery copies could not be read. Refresh to retry or choose Open Local Draft… to review missing copies.",
          )
        : found.length
          ? undefined
          : t("No local drafts in this workspace.");
      change.fire();
    },
  );
  function invalidate() {
    generation++;
    checked.clear();
  }
  async function check() {
    const remote = current();
    if (!remote) return;
    if (!view.visible)
      await commands.executeCommand("spook.localChanges.focus");
    if (current() !== remote) return;
    const request = ++generation;
    const valid = () => request === generation && remote === current();
    const fresh = new Map<string, LocalDraft | null>();
    try {
      await window.withProgress(
        { location: { viewId: "spook.localChanges" } },
        async () => {
          const { found } = await files.localChanges(fresh);
          if (!valid()) return;
          const result = await checkRevisions(remote, found, api, valid);
          if (!valid()) return;
          cache = fresh;
          checked = result;
          monitor.refresh();
          if (!result.size)
            window.setStatusBarMessage(
              t("No existing drafts to check for {0}.", remote.name),
              4000,
            );
        },
      );
    } catch {
      if (valid())
        void window.showWarningMessage(
          t("Could not check the local drafts. Try again."),
        );
    }
  }
  function visible(show: boolean) {
    if (!show) {
      invalidate();
      cache = new Map();
      groups = [];
      rows.clear();
    }
    monitor.visible(show);
  }
  function changed(uri: Uri) {
    if (uri.scheme === "spook") {
      invalidate();
      monitor.changed();
    }
  }
  async function open(
    row: Row | undefined,
    action?:
      | "askCopilot"
      | "compareOriginal"
      | "revertLocal"
      | "compareDocument"
      | "resolveChanges"
      | "duplicateDocument",
  ) {
    if (!row || rows.get(handles.get(row)!) !== row) return;
    try {
      const { entry } = row;
      if (action === "duplicateDocument" && entry.key.startsWith("new:"))
        return;
      const remoteAction =
        action === "compareDocument" || action === "resolveChanges";
      const remote = current();
      if (
        remoteAction &&
        (!remote ||
          remote.home !== entry.home ||
          entry.key.startsWith("new:") ||
          blockedOriginal(row.revisionState))
      )
        return;
      const doc = await files.reopenLocal(entry);
      const valid = () => {
        const draft = files.lookup(doc.uri);
        return (
          (!remoteAction || current() === remote) &&
          !doc.isClosed &&
          draft?.home === entry.home &&
          draft.kind === entry.ref.kind &&
          draft.key === entry.key &&
          (doc.isDirty || !!draft.snapshot)
        );
      };
      if (!valid()) return monitor.refresh();
      await window.showTextDocument(doc, { preview: false });
      // Reuse the normal document commands, including their busy and confirmation checks.
      if (action && valid() && window.activeTextEditor?.document === doc)
        await commands.executeCommand("spook." + action, doc.uri);
    } catch {
      void window.showWarningMessage(
        t("Could not reopen this local draft. Refresh the list and try again."),
      );
      monitor.refresh();
    }
  }
  context.subscriptions.push(
    view,
    change,
    monitor,
    { dispose: invalidate },
    view.onDidChangeVisibility(({ visible: show }) => visible(show)),
    files.onDraftChange(changed),
    workspace.onDidChangeTextDocument(({ document }) => changed(document.uri)),
    workspace.onDidOpenTextDocument((doc) => changed(doc.uri)),
    workspace.onDidSaveTextDocument((doc) => changed(doc.uri)),
    workspace.onDidCloseTextDocument((doc) => {
      if (doc.uri.scheme === "spook") {
        invalidate();
        cache = new Map();
        monitor.changed();
      }
    }),
    commands.registerCommand("spook.showLocalChanges", async () => {
      await commands.executeCommand("setContext", "spook.panelAvailable", true);
      await commands.executeCommand("spook.localChanges.focus");
    }),
    commands.registerCommand("spook.checkDraftRevisions", check),
    commands.registerCommand("spook.compareRemoteDraft", (row: Row) =>
      open(row, "compareDocument"),
    ),
    commands.registerCommand("spook.resolveLocalDraft", (row: Row) =>
      open(row, "resolveChanges"),
    ),
    commands.registerCommand("spook.refreshLocalChanges", () => {
      invalidate();
      cache = new Map();
      monitor.refresh();
    }),
    commands.registerCommand("spook.reopenLocal", (handle: number) =>
      open(rows.get(handle)),
    ),
    commands.registerCommand("spook.askAboutLocalDraft", (row: Row) => {
      if (
        workspace.isTrusted &&
        !workspace.getConfiguration("chat").get("disableAIFeatures", false)
      )
        return open(row, "askCopilot");
    }),
    commands.registerCommand("spook.compareLocalDraft", (row: Row) =>
      open(row, "compareOriginal"),
    ),
    commands.registerCommand("spook.duplicateLocalDraft", (row: Row) =>
      open(row, "duplicateDocument"),
    ),
    commands.registerCommand("spook.discardLocalDraft", (row: Row) =>
      open(row, "revertLocal"),
    ),
  );
  visible(view.visible);
  return {
    refresh() {
      invalidate();
      monitor.refresh();
    },
    incoming() {
      generation++;
      if (checked.size) {
        checked.clear();
        monitor.changed();
      }
    },
  };
}
