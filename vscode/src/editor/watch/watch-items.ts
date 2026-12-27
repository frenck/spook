import { ThemeIcon, TreeItem } from "vscode";

import { wasState } from "../../connection/away.ts";
import { t } from "../../i18n.ts";
import { accessible } from "../accessibility.ts";
import { display } from "../explore/inspection/attributes.ts";
import type { Template } from "./watched-templates.ts";

// What the row of a template says next to its name.
function summary(row: Template, foreign: boolean, away: boolean) {
  if (row.paused) return t("Paused");
  if (foreign) return t("Paused · Added with another account");
  if (row.result)
    return [
      wasState(row.result.description, !!row.past),
      row.heavy && t("Once a minute"),
    ]
      .filter(Boolean)
      .join(" · ");
  return away ? t("Disconnected") : t("Connecting…");
}

function details(row: Template, held: boolean) {
  const lines = held
    ? [t("Resume to send this template to Home Assistant.")]
    : [
        row.result?.tooltip,
        row.heavy === "slow" &&
          t("This template takes long, so it runs once a minute."),
        row.heavy === "everything" &&
          t(
            "This template listens to everything, so it runs once a minute at most.",
          ),
      ];
  // A name does not say what it sends.
  return [...lines, display(row.template, 1000)].filter(Boolean).join("\n\n");
}

export function templateItem(
  row: Template,
  {
    foreign,
    away,
    position,
  }: { foreign: boolean; away: boolean; position: number },
) {
  const held = !!row.paused || foreign;
  const item = new TreeItem(row.name ?? display(row.template));
  const description = summary(row, foreign, away);
  item.description = description;
  item.tooltip = details(row, held);
  item.iconPath = new ThemeIcon(held ? "debug-pause" : "code");
  item.contextValue = held ? "spook.watchPaused" : "spook.watchTemplate";
  // A row without a name shows its source. That can be private, and is no
  // pleasure to listen to, so announce its position instead. And only the
  // visible summary, never the details.
  item.accessibilityInformation = accessible(
    row.name ?? t("Template {0}", position),
    row.name && t("Template"),
    /\{[{%#]/.test(description) ? t("Rendered text") : description,
    held ? t("Resume Template Watch") : t("Pause Template Watch"),
  );
  return item;
}

// Finishes the row of an entity. `reason` says why there is no state to read.
export function finishEntityItem(
  item: TreeItem,
  id: string,
  { definition, reason }: { definition?: "managed" | "yaml"; reason?: string },
) {
  item.contextValue = definition
    ? `spook.watchPin.${definition}`
    : "spook.watchPin";
  if (reason) item.description = reason;
  const name = typeof item.label === "string" ? item.label : item.label?.label;
  item.accessibilityInformation = accessible(
    reason
      ? accessible(name, name !== id && id, reason).label
      : item.accessibilityInformation?.label,
    item.command?.title,
    definition && t("Open Definition"),
  );
  return item;
}
