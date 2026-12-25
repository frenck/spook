import { isScalar, type YAMLMap } from "yaml";

import { t } from "../../i18n.ts";
import { automationSlots } from "../automations/automation-rows.ts";

type Advisory = { start: number; end: number; message: string };

export function deviceCleanup(
  root: YAMLMap,
  kind: "automation" | "script",
): Advisory[] {
  const advice: Advisory[] = [];
  if (root.tag || root.has("<<") || root.has("use_blueprint")) return advice;
  if (root.has("sequence") !== (kind === "script")) return advice;
  if (kind === "automation" && root.has("triggers") && root.has("trigger"))
    return advice;

  for (const [scope, row] of automationSlots(root, kind)) {
    if (
      scope !== "trigger" ||
      row.tag ||
      row.has("<<") ||
      row.has("trigger") === row.has("platform")
    )
      continue;
    const value = row.get(row.has("trigger") ? "trigger" : "platform", true);
    if (
      !isScalar(value) ||
      value.value !== "device" ||
      !value.range ||
      value.tag ||
      value.anchor
    )
      continue;
    const [start, end] = value.range;
    advice.push({
      start,
      end,
      message: t(
        "This device trigger may need updating if you replace the device. Review whether an entity state or event trigger can detect the same change before switching.",
      ),
    });
  }
  return advice;
}
