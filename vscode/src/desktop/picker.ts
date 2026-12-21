import { t } from "../i18n.ts";
import { window, QuickPickItemKind, type QuickPickItem } from "vscode";
import { homeURL, studioHome, type Home } from "../connection/home.ts";
import { discover } from "./discovery.ts";
import { manualAddress } from "../connection/address.ts";
import { homeLabel } from "./connections/manage.ts";

export function homeItem(entry: Home) {
  return {
    label: homeLabel(entry),
    description:
      entry.home === studioHome ? t("Home Assistant app") : entry.home,
    home: entry.home,
  };
}

export async function pickHome(saved: Home[]) {
  const picker = window.createQuickPick<QuickPickItem & { home?: string }>();
  picker.title = t("Connect to Home Assistant");
  picker.placeholder = t("Choose a home or enter a URL");
  picker.matchOnDescription = true;
  const nearby = new Map<string, Home>();
  const manual = {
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
  picker.busy = true;
  let stop: (() => void) | undefined;
  try {
    try {
      stop = discover(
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
    if (choice.value) {
      try {
        return { home: homeURL(choice.value) };
      } catch {
        /* Let the input box explain how to fix the URL. */
      }
    }
    picker.hide();
    const home = await manualAddress(choice.value, true);
    return home ? { home } : undefined;
  } finally {
    stop?.();
    picker.dispose();
  }
}
