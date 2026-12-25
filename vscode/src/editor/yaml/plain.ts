import {
  type Document,
  isAlias,
  isMap,
  isScalar,
  type Node,
  visit,
  type YAMLMap,
} from "yaml";

// Whether all of it is written right here. A tag, an anchor, an alias or a
// merge brings in something else, so an edit could change more than it shows.
// Who moves YAML without changing it takes a merge along, and allows that.
export function isPlain(
  tree: Node | Document,
  { allowMerge = false }: { allowMerge?: boolean } = {},
) {
  let plain = true;
  visit(tree, {
    Node(_, node) {
      if (
        isAlias(node) ||
        node.tag ||
        node.anchor ||
        (!allowMerge && isMap(node) && node.has("<<"))
      ) {
        plain = false;
        return visit.BREAK;
      }
    },
  });
  return plain;
}

// The same for the map itself, and not for what is in it.
export function plainMap(node: unknown): node is YAMLMap {
  return isMap(node) && !node.tag && !node.anchor && !node.has("<<");
}

// The text of a value or a key, unless a tag gives it another meaning.
export function untaggedText(node: unknown) {
  if (isScalar(node) && !node.tag && typeof node.value === "string")
    return node.value;
}
