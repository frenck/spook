import {
  EventEmitter,
  ThemeIcon,
  TreeItem,
  TreeItemCollapsibleState,
  window,
} from "vscode";

import { countText, t } from "../../i18n.ts";
import { display } from "../explore/inspection/attributes.ts";
import type { Entity } from "../home/entities.ts";
import type { Node } from "./nodes.ts";

const outlineView = "spook.documentOutline";
export const revealCommand = "spook.revealOutline";

type Model = {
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

// What a screen reader says after "State".
function spokenState(entity: Entity) {
  if (entity.state === "unknown") return t("Unknown");
  if (entity.state === "unavailable") return t("unavailable");
  return display(reading(entity));
}

function entityRow(item: TreeItem, id: string, uses: number, states: States) {
  const entity = states?.get(id);
  let value = states && t("No state");
  if (entity) value = display(reading(entity));
  const name = entity?.name && display(entity.name);
  const count = uses > 1 ? countText(uses, "{0} use", "{0} uses") : undefined;
  item.description = [value, name, count].filter(Boolean).join(" · ");
  if (value || count) {
    const state = entity ? t("State {0}", spokenState(entity)) : value;
    item.accessibilityInformation = {
      label: [id, name !== id && name, state, count].filter(Boolean).join(", "),
    };
  }
  item.tooltip = id;
  item.iconPath = new ThemeIcon(entityIcon(entity, !!states));
}

// The groups at the top start open, except those that come from the home.
function collapsible({ id, children }: Node, atTop: boolean) {
  if (!children.length) return TreeItemCollapsibleState.None;
  return atTop && id !== "runs" && id !== "resolved-targets"
    ? TreeItemCollapsibleState.Expanded
    : TreeItemCollapsibleState.Collapsed;
}

export function createOutlineView() {
  const changes = new EventEmitter<undefined>();
  let shown: Model | undefined;
  let states: States;

  function getTreeItem(node: Node) {
    const atTop = !!shown?.nodes.includes(node);
    const item = new TreeItem(node.label, collapsible(node, atTop));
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
