import { type QuickPickItem, ThemeIcon, window } from "vscode";

import { countText, t } from "../../../i18n.ts";

type FileChanges = {
  label: string;
  description: string;
  changes: { line: number }[];
};

function locations(changes: FileChanges["changes"]) {
  const count = changes.length;
  const lines = [...new Set(changes.map(({ line }) => line + 1))];
  return (
    countText(count, "{0} change", "{0} changes") +
    " · " +
    (lines.length === 1 ? t("Line") : t("Lines")) +
    " " +
    lines.slice(0, 6).join(", ") +
    (lines.length > 6 ? "…" : "")
  );
}

export async function reviewChanges<T extends FileChanges>(
  files: T[],
  {
    from,
    to,
    home,
    skipped,
  }: { from: string; to: string; home: string; skipped: number },
  preview: (file: T) => Promise<void>,
  current: () => boolean,
): Promise<T[] | undefined> {
  const buttons = [
    { iconPath: new ThemeIcon("diff"), tooltip: t("Preview changes") },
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
  let highlighted: Item | undefined;
  while (current()) {
    const picker = window.createQuickPick<Item>();
    picker.title =
      `${from} → ${to} · ${home}` +
      (skipped ? " · " + t("{0} skipped", skipped) : "");
    picker.placeholder = t(
      "Enter previews the highlighted file when none are checked. Check files to continue.",
    );
    picker.canSelectMany = true;
    picker.matchOnDescription = true;
    picker.items = items;
    picker.selectedItems = selected;
    picker.value = query;
    if (highlighted) picker.activeItems = [highlighted];
    let choice: Item | "accept" | undefined;
    try {
      choice = await new Promise<Item | "accept" | undefined>((resolve) => {
        picker.onDidTriggerItemButton(({ item }) => resolve(item));
        picker.onDidAccept(() =>
          resolve(
            picker.selectedItems.length ? "accept" : picker.activeItems[0],
          ),
        );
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
    if (choice === "accept") return selected.map(({ index }) => files[index]);
    highlighted = choice;
    const file = files[choice.index];
    await preview(file);
    if (!current()) return;
    const back = await window.showInformationMessage(
      t("Previewing changes in {0}. No changes applied.", file.label),
      t("Back to Review"),
    );
    if (!back) return;
  }
}
