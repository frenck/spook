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
  activeHome: () => string | undefined,
) {
  const change = new EventEmitter<void>();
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
            node.home === activeHome() ? "Connected" : "",
            node.children.length,
          ]
            .filter(Boolean)
            .join(" · ");
          return item;
        }
        const { entry } = node;
        const item = new TreeItem(node.label);
        item.id = entry.id;
        item.description = node.description;
        item.tooltip = node.detail;
        item.iconPath = new ThemeIcon(
          entry.creationPending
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
        item.command = {
          command: "spook.reopenLocal",
          title: "Open Local Draft",
          arguments: [handles.get(node)],
        };
        return item;
      },
    },
  });
  const monitor = monitorDrafts(
    () => files.localChanges(cache),
    ({ found, unreadable }) => {
      groups = draftGroups(found, activeHome());
      rows = new Map();
      for (const group of groups)
        for (const row of group.children) {
          handles.set(row, ++next);
          rows.set(next, row);
        }
      view.description = found.length ? String(found.length) : undefined;
      view.message = unreadable
        ? "Some recovery copies could not be read. Refresh to try again."
        : found.length
          ? undefined
          : "No local drafts in this workspace.";
      change.fire();
    },
  );
  function visible(show: boolean) {
    if (!show) {
      cache = new Map();
      groups = [];
      rows.clear();
    }
    monitor.visible(show);
  }
  function changed(uri: Uri) {
    if (uri.scheme === "spook") monitor.changed();
  }
  async function open(
    row: Row | undefined,
    action?: "compareOriginal" | "revertLocal",
  ) {
    if (!row || rows.get(handles.get(row)!) !== row) return;
    try {
      const { entry } = row;
      const doc = await files.reopenLocal(entry);
      const valid = () => {
        const draft = files.lookup(doc.uri);
        return (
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
        "Could not reopen this local draft. Refresh the list and try again.",
      );
      monitor.refresh();
    }
  }
  context.subscriptions.push(
    view,
    change,
    monitor,
    view.onDidChangeVisibility(({ visible: show }) => visible(show)),
    files.onDraftChange(changed),
    workspace.onDidChangeTextDocument(({ document }) => changed(document.uri)),
    workspace.onDidOpenTextDocument((doc) => changed(doc.uri)),
    workspace.onDidSaveTextDocument((doc) => changed(doc.uri)),
    workspace.onDidCloseTextDocument((doc) => {
      if (doc.uri.scheme === "spook") {
        cache = new Map();
        monitor.changed();
      }
    }),
    commands.registerCommand("spook.showLocalChanges", async () => {
      await commands.executeCommand("setContext", "spook.panelAvailable", true);
      await commands.executeCommand("spook.localChanges.focus");
    }),
    commands.registerCommand("spook.refreshLocalChanges", () => {
      cache = new Map();
      monitor.refresh();
    }),
    commands.registerCommand("spook.reopenLocal", (handle: number) =>
      open(rows.get(handle)),
    ),
    commands.registerCommand("spook.compareLocalDraft", (row: Row) =>
      open(row, "compareOriginal"),
    ),
    commands.registerCommand("spook.discardLocalDraft", (row: Row) =>
      open(row, "revertLocal"),
    ),
  );
  visible(view.visible);
  return monitor.refresh;
}
