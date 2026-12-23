import { t } from "../i18n.ts";
import { window, QuickPickItemKind, type QuickPickItem } from "vscode";
import { studioHome, type Home } from "../connection/home.ts";
import type { discover } from "./discovery.ts";
import {
  addressProblem,
  chooseAddress,
  homeAddresses,
  manualAddress,
  type Place,
} from "../connection/address.ts";
import { homeLabel } from "./connections/manage.ts";

export function homeItem(entry: Home) {
  return {
    label: homeLabel(entry),
    description:
      entry.home === studioHome ? t("Home Assistant app") : entry.home,
    home: entry.home,
  };
}

// Without a way to look around, only the homes somebody signed in to and an
// address are offered.
export async function pickHome(
  saved: Home[],
  place: Place,
  look?: typeof discover,
) {
  const picker = window.createQuickPick<QuickPickItem & { home?: string }>();
  picker.title = t("Connect to Home Assistant");
  picker.placeholder = t("Choose a home or enter a URL");
  picker.matchOnDescription = true;
  const nearby = new Map<string, Home>();
  const manual: QuickPickItem = {
    label: "$(add) " + t("Enter Home Assistant URL…"),
    alwaysShow: true,
  };
  const items = saved.map(homeItem);
  function update() {
    const active = picker.activeItems[0];
    picker.items = [
      ...(items.length
        ? [
            { label: t("Signed in"), kind: QuickPickItemKind.Separator },
            ...items,
          ]
        : []),
      manual,
      ...(nearby.size
        ? [
            { label: t("On your network"), kind: QuickPickItemKind.Separator },
            ...Array.from(nearby.values(), homeItem),
          ]
        : []),
    ];
    const match = picker.items.find(
      (item) => item === active || (active?.home && active.home === item.home),
    );
    if (match) picker.activeItems = [match];
  }
  update();
  // Say what will be used, before anything connects.
  picker.onDidChangeValue((value) => {
    const description = addressProblem(value, place)
      ? undefined
      : t("Connects to {0}", homeAddresses(value)[0]);
    if (manual.description === description) return;
    manual.description = description;
    update();
  });
  picker.busy = !!look;
  let stop: (() => void) | undefined;
  try {
    try {
      stop = look?.(
        (entry) => {
          if (
            nearby.size >= 64 ||
            saved.some((item) => item.home === entry.home) ||
            nearby.has(entry.home)
          )
            return;
          nearby.set(entry.home, entry);
          update();
        },
        () => {
          picker.busy = false;
        },
      );
    } catch {
      picker.busy = false;
    }
    const choice = await new Promise<
      { home?: string; value: string } | undefined
    >((resolve) => {
      picker.onDidHide(() => resolve(undefined));
      picker.onDidAccept(() => {
        const selected = picker.selectedItems[0];
        if (selected) resolve({ home: selected.home, value: picker.value });
      });
      picker.show();
    });
    stop?.();
    stop = undefined;
    if (!choice) return;
    if (choice.home)
      return (
        nearby.get(choice.home) ??
        saved.find((entry) => entry.home === choice.home)
      );
    picker.hide();
    // The input box explains how to fix an address that cannot be used.
    const home = addressProblem(choice.value, place)
      ? await manualAddress(choice.value, place)
      : await chooseAddress(choice.value);
    return home ? { home } : undefined;
  } finally {
    stop?.();
    picker.dispose();
  }
}
