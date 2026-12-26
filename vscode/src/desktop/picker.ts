import { type QuickPickItem, QuickPickItemKind, window } from "vscode";

import {
  addressProblem,
  chooseAddress,
  homeAddresses,
  manualAddress,
  type Place,
} from "../connection/address.ts";
import { type Home, sameHome, studioHome } from "../connection/home.ts";
import { nameBesideAddress } from "../connection/home-name.ts";
import { t } from "../i18n.ts";
import type { discover } from "./discovery.ts";

export function homeItem(entry: Home) {
  return {
    label: nameBesideAddress(entry),
    description:
      entry.home === studioHome
        ? t("Home Assistant app")
        : (entry.addresses ?? [entry.home]).join(" · ") || t("no address"),
    home: entry.home,
    only: entry.only,
  };
}

// Without a way to look around, only the homes the person signed in to and an
// address are offered.
export async function pickHome(
  saved: Home[],
  place: Place,
  look?: typeof discover,
) {
  const picker = window.createQuickPick<
    QuickPickItem & Partial<Pick<Home, "home" | "only">>
  >();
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
      (item) =>
        item === active ||
        (active?.home &&
          active.home === item.home &&
          active.only === item.only),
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
            saved.some((known) => sameHome(known, entry)) ||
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
      (Partial<Home> & { value: string }) | undefined
    >((resolve) => {
      picker.onDidHide(() => resolve(undefined));
      picker.onDidAccept(() => {
        const selected = picker.selectedItems[0];
        if (!selected) return;
        const { home, only } = selected;
        resolve({ home, only, value: picker.value });
      });
      picker.show();
    });
    stop?.();
    stop = undefined;
    if (!choice) return;
    if (choice.home)
      return choice.only
        ? nearby.get(choice.home)
        : saved.find((entry) => entry.home === choice.home);
    picker.hide();
    // The input box explains how to fix an address that cannot be used.
    const home = addressProblem(choice.value, place)
      ? await manualAddress(choice.value, place)
      : await chooseAddress(choice.value);
    return home ? { home, only: home } : undefined;
  } finally {
    stop?.();
    picker.dispose();
  }
}
