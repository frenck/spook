import { ThemeIcon, window, type QuickPickItem } from "vscode";

type FileChanges = {
  label: string;
  description: string;
  changes: { line: number; column: number }[];
};

function locations(changes: FileChanges["changes"]) {
  const count = changes.length;
  const lines = [...new Set(changes.map(({ line }) => line + 1))];
  return (
    `${count} ${count === 1 ? "change" : "changes"} · ` +
    (lines.length === 1 ? "Line " : "Lines ") +
    lines.slice(0, 6).join(", ") +
    (lines.length > 6 ? "…" : "")
  );
}

export async function reviewChanges<T extends FileChanges>(
  files: T[],
  from: string,
  to: string,
  homeName: string,
  skipped: number,
  preview: (file: T) => Promise<void>,
  current: () => boolean = () => true,
): Promise<T[] | undefined> {
  const buttons = [
    { iconPath: new ThemeIcon("diff"), tooltip: "Preview changes" },
  ];
  type Item = QuickPickItem & { index: number };
  const items = files.map(({ label, description, changes }, index) => ({
    label,
    description,
    detail: locations(changes),
    buttons,
    index,
  }));
  let selected: readonly Item[] = [];
  let query = "";
  while (current()) {
    const picker = window.createQuickPick<Item>();
    picker.title =
      `${from} → ${to} · ${homeName}` +
      (skipped ? ` · ${skipped} skipped` : "");
    picker.placeholder =
      "Select files to include. Use the diff button to preview changes.";
    picker.canSelectMany = true;
    picker.matchOnDescription = true;
    picker.items = items;
    picker.selectedItems = selected;
    picker.value = query;
    let choice: Item | "accept" | undefined;
    try {
      choice = await new Promise<Item | "accept" | undefined>((resolve) => {
        picker.onDidTriggerItemButton(({ item }) => resolve(item));
        picker.onDidAccept(() => resolve("accept"));
        picker.onDidHide(() => resolve(undefined));
        picker.show();
      });
      selected = picker.selectedItems;
      query = picker.value;
    } finally {
      // Opening the diff can hide a live picker and cancel the review.
      picker.dispose();
    }
    if (!choice || !current()) return;
    if (choice === "accept")
      return selected.length
        ? selected.map(({ index }) => files[index])
        : undefined;
    const file = files[choice.index];
    await preview(file);
    if (!current()) return;
    const back = await window.showInformationMessage(
      `Previewing changes in ${file.label}. No changes applied.`,
      "Back to Review",
    );
    if (!back) return;
  }
}
