import type { QuickPickItem } from "vscode";

export type List = {
  title?: string;
  placeholder?: string;
  value: string;
  activeItems: QuickPickItem[];
};

// Answers every list that is made with createQuickPick. Nothing chosen is
// somebody who pressed Escape. What they typed goes in `value`.
export function answerLists(
  window: { createQuickPick: unknown },
  answer: (items: any[], list: List) => unknown,
) {
  window.createQuickPick = () => {
    const events = new Map<string, () => void>();
    const picker = {
      value: "",
      items: [] as QuickPickItem[],
      activeItems: [] as QuickPickItem[],
      selectedItems: [] as unknown[],
      onDidAccept: (run: () => void) => events.set("accept", run),
      onDidHide: (run: () => void) => events.set("hide", run),
      hide: () => events.get("hide")!(),
      dispose() {},
      show() {
        const chosen = answer(picker.items, picker);
        if (!chosen) return picker.hide();
        picker.selectedItems = [chosen];
        events.get("accept")!();
      },
    };
    return picker;
  };
}
