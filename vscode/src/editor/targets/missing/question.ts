import {
  QuickInputButtons,
  QuickPickItemKind,
  window,
  type QuickPickItem,
} from "vscode";
import { t } from "../../../i18n.ts";
import type { Inventory } from "../target-health.ts";
import { replacementItems } from "../target-picker.ts";
import type { TargetKind } from "../target-registry.ts";
import type { Hints } from "../target-repairs.ts";
import type { MissingItem } from "./items.ts";

// The ID to use, or nothing for something that stays as it is.
export type Choice = { id?: string };
export type Answer = Choice | "back" | "finish";

type Row = QuickPickItem & { answer?: Answer };

export type Question = {
  item: MissingItem;
  inventory: Inventory;
  hints: Hints;
  number: number;
  total: number;
  // What to know before choosing, like where it is used.
  about: string[];
  before?: Choice;
  canFinish: boolean;
};

function heading(kind: TargetKind, id: string) {
  switch (kind) {
    case "entity":
      return t("Entity not in this home: {0}", id);
    case "device":
      return t("Device not in this home: {0}", id);
    case "area":
      return t("Area not in this home: {0}", id);
    case "floor":
      return t("Floor not in this home: {0}", id);
    case "label":
      return t("Label not in this home: {0}", id);
  }
}

function separator(label: string): Row {
  return { label, kind: QuickPickItemKind.Separator };
}

export function questionRows({
  item,
  inventory,
  hints,
  before,
  canFinish,
}: Question) {
  const chosenBefore = t("You chose this before");
  // This one comes first, so Enter without looking changes nothing. It says
  // no more than this, because the filter looks at every word here.
  const skip: Row = {
    label: t("Skip"),
    detail: before && !before.id ? chosenBefore : undefined,
    answer: {},
  };
  const rows = [skip];
  if (canFinish)
    rows.push({
      label: t("Skip the Rest and Show the Difference"),
      answer: "finish",
    });

  const options = replacementItems(inventory, item, hints);
  const split = new Set(options.map(({ best }) => best)).size > 1;
  let active = skip;
  let previous: boolean | undefined;
  for (const { id, label, detail, best } of options) {
    if (best !== previous)
      rows.push(
        separator(
          !split
            ? t("In this home")
            : best
              ? t("What fits first")
              : t("Everything else"),
        ),
      );
    previous = best;

    const chosen = before?.id === id;
    const row: Row = {
      label,
      description: label === id ? undefined : id,
      detail: [chosen && chosenBefore, detail].filter(Boolean).join(" · "),
      answer: { id },
    };
    rows.push(row);
    if (chosen) active = row;
  }
  return { rows, active };
}

// Nothing when somebody closes it. Selecting something in the editor, like
// the line this is about, keeps it open.
export function askReplacement(
  question: Question,
  opened: (close: () => void) => void,
): Promise<Answer | undefined> {
  const { item, number, total, about } = question;
  const { rows, active } = questionRows(question);
  const picker = window.createQuickPick<Row>();
  picker.title =
    heading(item.kind, item.id) + " · " + t("{0} of {1}", number, total);
  picker.placeholder = [...about, t("Choose what to use instead.")].join(" ");
  picker.matchOnDescription = true;
  picker.matchOnDetail = true;
  picker.ignoreFocusOut = true;
  picker.buttons = number > 1 ? [QuickInputButtons.Back] : [];
  picker.items = rows;
  picker.activeItems = [active];

  return new Promise<Answer | undefined>((resolve) => {
    picker.onDidTriggerButton(() => resolve("back"));
    picker.onDidAccept(() => {
      const answer = picker.selectedItems[0]?.answer;
      if (answer) resolve(answer);
    });
    picker.onDidHide(() => resolve(undefined));
    opened(() => picker.hide());
    picker.show();
  }).finally(() => picker.dispose());
}
