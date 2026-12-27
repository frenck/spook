import { type QuickPickItem, window } from "vscode";

// Where a list was left: what was typed, and which row was chosen.
export type Spot = { query: string; row: string | undefined };

// Like showQuickPick, which cannot start with a search or on a row. Coming
// back to a list shows it as it was left. When the row is gone, the list starts
// at its top, with the same search.
export function pickFrom<Item extends QuickPickItem>(
  items: Item[],
  options: Partial<
    Pick<
      ReturnType<typeof window.createQuickPick>,
      "title" | "placeholder" | "matchOnDescription" | "matchOnDetail"
    >
  >,
  keyOf: (item: Item) => string | undefined,
  from?: Spot,
) {
  return new Promise<{ item: Item; spot: Spot } | undefined>((resolve) => {
    const picker = window.createQuickPick<Item>();
    Object.assign(picker, options);
    picker.value = from?.query ?? "";
    picker.items = items;
    const row = from && items.find((item) => keyOf(item) === from.row);
    if (row) picker.activeItems = [row];

    picker.onDidAccept(() => {
      const [item] = picker.selectedItems;
      if (!item) return;
      resolve({ item, spot: { query: picker.value, row: keyOf(item) } });
      picker.hide();
    });
    picker.onDidHide(() => {
      resolve(undefined);
      picker.dispose();
    });
    picker.show();
  });
}
