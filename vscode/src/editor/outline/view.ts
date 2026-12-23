import { countText, t } from "../../i18n.ts";
import {
  EventEmitter,
  ThemeIcon,
  TreeItem,
  TreeItemCollapsibleState,
  window,
} from "vscode";
import type { Entity } from "../home/entities.ts";
import { display } from "../explore/inspection/attributes.ts";
import type { Node } from "./nodes.ts";

export const outlineView = "spook.documentOutline";
export const revealCommand = "spook.revealOutline";

export type Model = {
  // What was read. Lets a late click on an old row find out that the outline
  // moved on to something else.
  key: string;
  nodes: Node[];
};

// Undefined when the home is not available, which is not the same as an
// entity the home does not know.
export type States = ReadonlyMap<string, Entity> | undefined;

function reading(entity: Entity) {
  return [entity.state || t("(empty)"), entity.unit].filter(Boolean).join(" ");
}

function entityIcon(entity: Entity | undefined, known: boolean) {
  if (known && !entity) return "question";
  if (entity?.state === "unavailable" || entity?.state === "unknown")
    return "warning";
  return "symbol-property";
}

function entityRow(item: TreeItem, id: string, uses: number, states: States) {
  const entity = states?.get(id);
  const value = entity
    ? display(reading(entity))
    : states
      ? t("No state")
      : undefined;
  const name = entity?.name && display(entity.name);
  const count = uses > 1 ? countText(uses, "{0} use", "{0} uses") : undefined;
  item.description = [value, name, count].filter(Boolean).join(" · ");
  if (value || count) {
    const state = entity
      ? t(
          "State {0}",
          entity.state === "unknown"
            ? t("Unknown")
            : entity.state === "unavailable"
              ? t("unavailable")
              : (value ?? ""),
        )
      : value;
    item.accessibilityInformation = {
      label: [id, name !== id && name, state, count].filter(Boolean).join(", "),
    };
  }
  item.tooltip = id;
  item.iconPath = new ThemeIcon(entityIcon(entity, !!states));
}

export function createOutlineView() {
  const changes = new EventEmitter<undefined>();
  let shown: Model | undefined;
  let states: States;

  function getTreeItem(node: Node) {
    const open =
      node.id !== "runs" &&
      node.id !== "resolved-targets" &&
      shown?.nodes.includes(node);
    const item = new TreeItem(
      node.label,
      !node.children.length
        ? TreeItemCollapsibleState.None
        : open
          ? TreeItemCollapsibleState.Expanded
          : TreeItemCollapsibleState.Collapsed,
    );
    item.id = node.id;
    item.description = node.description;
    item.iconPath = new ThemeIcon(node.icon);
    if (node.entity) entityRow(item, node.entity.id, node.entity.uses, states);
    else if (node.accessibilityLabel)
      item.accessibilityInformation = { label: node.accessibilityLabel };
    else if (node.id.startsWith("problems/")) {
      const severity = node.icon === "error" ? t("Error") : t("Warning");
      item.accessibilityInformation = {
        label: [severity, node.description, node.label].join(", "),
      };
    }
    if ((node.target || node.match) && shown)
      item.command = {
        command: revealCommand,
        title: node.match ? t("Open Recorded Run") : t("Show in Document"),
        arguments: [shown.key, node.id, node.target?.start],
      };
    return item;
  }

  const tree = window.createTreeView<Node>(outlineView, {
    treeDataProvider: {
      onDidChangeTreeData: changes.event,
      getTreeItem,
      getChildren: (node) => (node ? node.children : (shown?.nodes ?? [])),
    },
    showCollapseAll: true,
  });

  return {
    tree,
    changes,
    get visible() {
      return tree.visible;
    },
    // Nodes are only valid for the model that built them, so the whole tree
    // is replaced. Row ids stay stable, which keeps what the user expanded.
    show(next: Model | undefined, entities: States, message?: string) {
      shown = next;
      states = entities;
      tree.message = message;
      changes.fire(undefined);
    },
    // New states change rows in place. The structure stays untouched.
    update(entities: States) {
      states = entities;
      changes.fire(undefined);
    },
  };
}
