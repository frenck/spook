import { isAlias, isMap, type Node, visit } from "yaml";

// Whether all of it is written right here. A tag, an anchor, an alias or a
// merge brings in something else, so an edit could change more than it shows.
export function isPlain(tree: Node) {
  let plain = true;
  visit(tree, {
    Node(_, node) {
      if (
        isAlias(node) ||
        node.tag ||
        node.anchor ||
        (isMap(node) && node.has("<<"))
      ) {
        plain = false;
        return visit.BREAK;
      }
    },
  });
  return plain;
}
