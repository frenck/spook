import type { TreeView } from "vscode";

// VS Code drops the arguments of a row's command as soon as that row is drawn
// again, and tells the person "Actual command not found" when they select it
// just then. So the command of such a row has no arguments, and asks here which
// row it is. VS Code always says what is selected before it runs the command.
export async function selectedRow<T>(
  view: Pick<TreeView<T>, "selection">,
): Promise<T | undefined> {
  // While VS Code reads a new list, it does not know any row for a moment.
  for (let waited = 0; !view.selection.length && waited < 1000; waited += 20)
    await new Promise((resolve) => setTimeout(resolve, 20));

  return view.selection.length === 1 ? view.selection[0] : undefined;
}
