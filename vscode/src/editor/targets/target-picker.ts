import { window } from "vscode";

import { t } from "../../i18n.ts";
import { type Inventory, replacements } from "./target-health.ts";
import type { TargetReference } from "./target-references.ts";
import { type Hints, repairOptions } from "./target-repairs.ts";

// What fits comes first. None of these is the answer until somebody says so.
export function replacementItems(
  inventory: Inventory,
  ref: Pick<TargetReference, "kind" | "id">,
  hints: Hints,
) {
  const { states } = inventory;
  const options = repairOptions(ref, replacements(inventory, ref.kind), {
    deviceClass: (id) => states.get(id)?.deviceClass,
    ...hints,
  });
  return options.map(({ target, best, misfit }) => {
    const state = ref.kind === "entity" ? states.get(target.id) : undefined;
    const name = state?.name ?? target.name;
    return {
      label: name || target.id,
      detail: [
        target.id === hints.renamed
          ? t("Renamed in Home Assistant")
          : undefined,
        misfit ? t("Does not fit where it is used") : undefined,
        target.detail,
        state ? [state.state, state.unit].filter(Boolean).join(" ") : undefined,
      ]
        .filter(Boolean)
        .join(" · "),
      id: target.id,
      best,
    };
  });
}

export function pickReplacement(
  inventory: Inventory,
  ref: TargetReference,
  scope: string,
  hints: Hints,
) {
  const items = replacementItems(inventory, ref, hints);
  if (!items.length)
    throw new Error(t("No other enabled targets of this kind were found."));
  return window.showQuickPick(
    items.map((item) => ({ ...item, description: `${ref.id} → ${item.id}` })),
    {
      title: t("Replace {0} · {1}", ref.id, scope),
      placeHolder: t("Choose a replacement by name, ID or location"),
      matchOnDescription: true,
      matchOnDetail: true,
    },
  );
}
