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
  // Lets a late click on an old row find out that the outline moved on.
  generation: number;
  nodes: Node[];
};

// Undefined when the home is not available, which is not the same as an
// entity the home does not know.
export type States = ReadonlyMap<string, Entity> | undefined;

function reading(entity: Entity) {
  return [entity.state || "(empty)", entity.unit].filter(Boolean).join(" ");
}

function entityIcon(entity: Entity | undefined, known: boolean) {
  if (known && !entity) return "question";
  if (entity?.state === "unavailable" || entity?.state === "unknown")
    return "warning";
  return "symbol-property";
}

function entityRow(item: TreeItem, id: string, uses: number, states: States) {
  const entity = states?.get(id);
  const parts: (string | undefined)[] = [];
  if (states) parts.push(entity ? reading(entity) : "No state", entity?.name);
  if (uses > 1) parts.push(uses + " uses");

  item.description = parts
    .filter(Boolean)
    .map((part) => display(part!))
    .join(" · ");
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
    if ((node.target || node.match) && shown)
      item.command = {
        command: revealCommand,
        title: node.match ? "Open Recorded Run" : "Show in Document",
        arguments: [shown.generation, node.id],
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
