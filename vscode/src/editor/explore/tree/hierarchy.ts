import type { Branch, Leaf } from "./inventory.ts";

export type TreeNode = {
  path: string;
  value: Branch | Leaf;
  parent?: TreeNode;
  children?: TreeNode[];
  filteredCount?: number;
};

// A device may span several areas, and an entity can appear under many labels.
// Each appearance needs a stable path and must receive watch updates.
export function hierarchy(roots: Branch[], include?: (entry: Leaf) => boolean) {
  const nodes = new WeakSet<TreeNode>();
  const leaves = new Map<string, TreeNode[]>();
  // Filter counts must include collapsed branches. Keep membership separate
  // from the live-update index, which only contains rows requested by VS Code.
  const visible = new Set<string>();
  const counts = new Map<Branch, number>();
  function count(branch: Branch, accepts: (entry: Leaf) => boolean) {
    let total = 0;
    for (const child of branch.members) {
      if (child.kind !== "entity") total += count(child, accepts);
      else if (accepts(child)) {
        visible.add(child.id);
        total++;
      }
    }
    counts.set(branch, total);
    return total;
  }
  if (include) for (const root of roots) count(root, include);

  function rows(values: (Branch | Leaf)[], parent?: TreeNode) {
    const result: TreeNode[] = [];
    for (const value of values) {
      const total = value.kind === "entity" ? undefined : counts.get(value);
      if (
        total === 0 ||
        (include && value.kind === "entity" && !visible.has(value.id))
      )
        continue;
      const path = (parent?.path ?? "home") + "/" + value.kind + "/" + value.id;
      const node: TreeNode = { path, value, parent };
      nodes.add(node);
      if (value.kind === "entity") {
        const copies = leaves.get(value.id);
        if (copies) copies.push(node);
        else leaves.set(value.id, [node]);
      } else if (total !== undefined) node.filteredCount = total;
      result.push(node);
    }
    return result;
  }

  const top = rows(roots);
  function children(node: TreeNode) {
    if (node.value.kind === "entity") return [];
    return (node.children ??= rows(node.value.children, node));
  }

  // Reveal the first appearance in display order, even if a different label
  // was expanded first. Find its branch without allocating unrelated rows.
  function find(id: string) {
    if (include && !visible.has(id)) return;
    function contains(value: Branch | Leaf): boolean {
      return value.kind === "entity"
        ? value.id === id
        : value.members.some(contains);
    }
    let node = top.find((row) => contains(row.value));
    while (node && node.value.kind !== "entity")
      node = children(node).find((row) => contains(row.value));
    return node;
  }

  // What VS Code asked for and did not close since, from top to bottom.
  const open = new Set<TreeNode>();
  function shown() {
    const ids = new Set<string>();
    function walk(rows: TreeNode[]) {
      for (const node of rows) {
        const { value } = node;
        if (value.kind !== "entity") {
          if (open.has(node)) walk(children(node));
        } else if (!value.disabled) ids.add(value.id);
      }
    }
    walk(top);
    return ids;
  }

  return { roots: top, leaves, nodes, children, find, visible, open, shown };
}
