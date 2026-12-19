import { window, type QuickPickItem } from "vscode";
import { display } from "./inspection/attributes.ts";
import type { Leaf } from "./tree/inventory.ts";

export function reading(leaf: Leaf) {
  if (leaf.disabled) return "Disabled";
  const state = leaf.entity;
  if (!state) return "No current state";
  if (state.state === "unavailable" || state.state === "unknown")
    return state.state;
  return display(
    [state.state || "(empty)", state.unit].filter(Boolean).join(" "),
    60,
  );
}

type Item = QuickPickItem & { id: string };

// Index aliases and registry paths without displaying the entire search index.
export async function pickEntity(
  home: string,
  entities: Iterable<Leaf>,
  title: string,
) {
  const rows = Array.from(entities, (leaf) => {
    const value = reading(leaf);
    return {
      leaf,
      value,
      index: [leaf.search, leaf.id, leaf.detail, value].join(" ").toLowerCase(),
    };
  });
  if (!rows.length) {
    void window.showInformationMessage(
      "No entities available on " + home + ".",
    );
    return;
  }
  rows.sort(
    (a, b) =>
      a.leaf.name.localeCompare(b.leaf.name) ||
      a.leaf.id.localeCompare(b.leaf.id),
  );
  const picker = window.createQuickPick<Item>();
  picker.title = title + " · " + home;
  picker.placeholder =
    "Filter by entity ID, name, alias, location, label or state";
  const update = (query: string) => {
    const words = query.toLowerCase().trim().split(/\s+/);
    const items: Item[] = [];
    for (const { leaf, value, index } of rows) {
      if (!words.every((word) => index.includes(word))) continue;
      items.push({
        id: leaf.id,
        label: display(leaf.name),
        description: value,
        detail: [leaf.id, leaf.detail && display(leaf.detail)]
          .filter(Boolean)
          .join(" · "),
        alwaysShow: true,
      });
      if (items.length === 250) break;
    }
    picker.items = items;
  };
  update("");
  try {
    return await new Promise<string | undefined>((resolve) => {
      picker.onDidChangeValue(update);
      picker.onDidAccept(() => resolve(picker.activeItems[0]?.id));
      picker.onDidHide(() => resolve(undefined));
      picker.show();
    });
  } finally {
    picker.dispose();
  }
}
