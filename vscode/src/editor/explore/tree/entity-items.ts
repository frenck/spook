import { TreeItem, TreeItemCollapsibleState } from "vscode";

import { countText, t } from "../../../i18n.ts";
import { accessible } from "../../accessibility.ts";
import { targetCard } from "../../hover/hover-card.ts";
import { cardMarkdown } from "../../hover/hover-markdown.ts";
import { display } from "../inspection/attributes.ts";
import type { TreeNode } from "./hierarchy.ts";
import type { Branch, Leaf } from "./inventory.ts";

export const branchIcons: Record<Branch["kind"], string> = {
  floor: "layers",
  area: "location",
  device: "device-desktop",
  group: "folder",
  domain: "symbol-namespace",
  label: "tag",
};

export function branchItem(node: TreeNode, branch: Branch) {
  const { kind, id, esphome } = branch;
  const name = display(branch.name);
  const count = node.filteredCount ?? branch.count;
  const item = new TreeItem(name, TreeItemCollapsibleState.Collapsed);
  item.id = node.path;
  item.description = String(count);
  item.accessibilityInformation = accessible(
    name,
    kind !== "group" && (esphome ? "ESPHome device" : kind),
    kind === "domain" && name !== id && id,
    countText(count, "{0} entity", "{0} entities"),
  );

  switch (kind) {
    case "floor":
    case "area":
    case "label":
      item.contextValue = "spook." + kind;
      break;
    case "device":
      item.contextValue = esphome ? "spook.esphomeDevice" : "spook.device";
      item.command = {
        command: "spook.inspectTreeDevice",
        title: t("Inspect Device"),
        arguments: [node],
      };
      break;
    case "domain":
      item.tooltip = branch.name + " (" + id + ")";
      break;
    case "group":
      break;
  }
  return item;
}

function entityContext({ source, entity }: Leaf, watched: boolean) {
  const context = watched ? "spook.watched" : "spook.entity";
  if (source === "managed") return context + ".managed";
  if (source && (source !== "helper" || entity?.editable === false))
    return context + ".yaml";
  return context;
}

export function entityItem(
  path: string,
  entry: Leaf,
  { state, watched }: { state: string; watched: boolean },
) {
  const name = display(entry.name);
  const item = new TreeItem(name);
  item.id = path;
  item.contextValue = entityContext(entry, watched);
  item.description = entry.hidden ? t("{0} · Hidden", state) : state;
  item.tooltip = cardMarkdown(targetCard("entity", entry, entry.entity));
  item.accessibilityInformation = accessible(
    name,
    name !== entry.id && entry.id,
    item.description,
    watched && t("Watched"),
  );
  return item;
}

export function entityFallbackIcon(
  { disabled, entity }: Leaf,
  watched: boolean,
) {
  if (disabled) return "circle-slash";
  if (!entity || entity.state === "unavailable") return "warning";
  return watched ? "eye" : "symbol-property";
}

// For a row that is gone by the time VS Code asks what it looks like.
export function goneItem() {
  return new TreeItem(t("Disconnected"));
}
