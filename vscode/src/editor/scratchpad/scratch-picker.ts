import {
  type QuickInputButton,
  QuickInputButtons,
  type QuickPickItem,
  ThemeIcon,
  window,
} from "vscode";

import { agoText, t } from "../../i18n.ts";
import type { Scratch } from "./store.ts";

type Row = QuickPickItem & { scratch: Scratch };

type ScratchActions = {
  list: () => Promise<Scratch[]>;
  show: (scratch: Scratch) => Promise<unknown>;
  openNew: () => Promise<unknown>;
  name: (scratch: Scratch) => Promise<unknown>;
  remove: (scratch: Scratch) => Promise<unknown>;
  // Tells the person choosing about anything that goes wrong.
  guarded: (work: () => Promise<unknown>) => Promise<unknown>;
};

// What a scratch without a name is about, as short as it gets.
function firstLine(text: string) {
  const line = text
    .split("\n")
    .map((one) => one.trim())
    .find(Boolean);
  if (!line) return t("Empty");
  return line.length > 60 ? [...line].slice(0, 59).join("") + "…" : line;
}

export const titleOf = ({ name, text }: Scratch) => name ?? firstLine(text);

// Every scratch on this device, to open, rename or delete.
export async function pickScratch(actions: ScratchActions) {
  const rename: QuickInputButton = {
    iconPath: new ThemeIcon("edit"),
    tooltip: t("Rename"),
  };
  const trash: QuickInputButton = {
    iconPath: new ThemeIcon("trash"),
    tooltip: t("Delete"),
  };
  const add: QuickInputButton = {
    iconPath: new ThemeIcon("add"),
    tooltip: t("New Scratch"),
  };
  const rows = (scratches: Scratch[]): Row[] =>
    scratches.map((scratch) => ({
      label: titleOf(scratch),
      description: agoText(scratch.at),
      detail: scratch.name === undefined ? t("No name yet") : undefined,
      buttons: [rename, trash],
      scratch,
    }));
  const fresh: QuickPickItem = {
    label: "$(add) " + t("New Scratch"),
    alwaysShow: true,
  };

  const picker = window.createQuickPick<Row | QuickPickItem>();
  picker.title = t("Template Scratches");
  picker.placeholder = t("Open a scratch, or start a new one");
  picker.buttons = [add];
  picker.busy = true;
  const refresh = async () => {
    picker.items = [...rows(await actions.list()), fresh];
  };
  // What comes next has the screen to itself.
  const over = (work: () => Promise<unknown>) => {
    picker.hide();
    void actions.guarded(work);
  };
  picker.onDidTriggerButton((button) => {
    if (button !== QuickInputButtons.Back) over(actions.openNew);
  });
  picker.onDidTriggerItemButton(({ item, button }) => {
    if (!("scratch" in item)) return;
    if (button === rename) return over(() => actions.name(item.scratch));
    void actions.guarded(async () => {
      await actions.remove(item.scratch);
      await refresh();
    });
  });
  picker.onDidAccept(() => {
    const [item] = picker.selectedItems;
    if (!item) return;
    over(
      "scratch" in item ? () => actions.show(item.scratch) : actions.openNew,
    );
  });
  picker.onDidHide(() => picker.dispose());
  picker.show();
  try {
    await refresh();
    picker.busy = false;
  } catch (error) {
    picker.hide();
    throw error;
  }
}
