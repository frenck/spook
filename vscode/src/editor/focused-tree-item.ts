import { commands, type TreeView } from "vscode";

// Arrow keys move focus independently of selection. A keyboard shortcut
// receives no tree item, so use the change from VS Code's focus-only toggle
// to identify the row without running its Open command.
export async function focusedTreeItem<T>(
  view: TreeView<T>,
): Promise<T | undefined> {
  if (!view.visible || view.selection.length > 1) return;
  const before = [...view.selection];
  try {
    await commands.executeCommand("list.toggleSelection");
    if (!view.visible) return;
    const after = view.selection;
    const added = after.filter((item) => !before.includes(item));
    const item =
      added.length === 1
        ? added[0]
        : after.length === 0 && before.length === 1
          ? before[0]
          : undefined;
    if (item === undefined) return;
    // Leave only the focused item selected, including when it was toggled off.
    if (after.length !== 1)
      await view.reveal(item, { select: true, focus: true, expand: false });
    return view.visible ? item : undefined;
  } catch {
    // A refresh can remove the item while resolving focus. Never guess.
    return;
  }
}
