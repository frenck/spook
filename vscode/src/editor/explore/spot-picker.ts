import { type QuickPickItem, window } from "vscode";

// Where somebody was in a list: what they typed, and which row they chose.
export type Spot = { query: string; row: string };

// Like showQuickPick, which cannot start with a search or on a row. So who
// comes back to a list finds it as they left it. When the row is gone, the list
// starts at its top, with the same search.
export function pickFrom<Item extends QuickPickItem>(
  items: Item[],
  options: Partial<
    Pick<
      ReturnType<typeof window.createQuickPick>,
      "title" | "placeholder" | "matchOnDescription" | "matchOnDetail"
    >
  >,
  keyOf: (item: Item) => string,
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
