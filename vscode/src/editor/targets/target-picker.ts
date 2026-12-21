import { t } from "../../i18n.ts";
import { window } from "vscode";
import { replacements, type Inventory } from "./target-health.ts";
import type { TargetReference } from "./target-references.ts";
import { repairOptions } from "./target-repairs.ts";

export function pickReplacement(
  inventory: Inventory,
  ref: TargetReference,
  scope: string,
  renamed?: string,
) {
  const options = repairOptions(
    ref,
    replacements(inventory, ref.kind),
    renamed,
  );
  if (!options.length)
    throw new Error(t("No other enabled targets of this kind were found."));
  return window.showQuickPick(
    options.map((target) => {
      const state =
        ref.kind === "entity" ? inventory.states.get(target.id) : undefined;
      const name = state?.name ?? target.name;
      return {
        label: name || target.id,
        description: `${ref.id} → ${target.id}`,
        detail: [
          target.id === renamed ? t("Renamed in Home Assistant") : undefined,
          target.detail,
          state
            ? [state.state, state.unit].filter(Boolean).join(" ")
            : undefined,
        ]
          .filter(Boolean)
          .join(" · "),
        id: target.id,
      };
    }),
    {
      title: t("Replace {0} · {1}", ref.id, scope),
      placeHolder: t("Choose a replacement by name, ID or location"),
      matchOnDescription: true,
      matchOnDetail: true,
    },
  );
}
