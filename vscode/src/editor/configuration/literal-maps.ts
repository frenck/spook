import { isMap, isScalar, visit, type YAMLMap, type YAMLSeq } from "yaml";

// A merge, computed key or shared collection can change which action owns
// a field. Skip the entire subtree while retaining independent siblings.
export function literalMaps(
  root: YAMLMap,
  include?: (node: YAMLMap | YAMLSeq) => boolean,
) {
  const maps = new Set<YAMLMap>();
  visit(root, {
    Collection(_, node) {
      if (node.tag || node.anchor || (include && !include(node)))
        return visit.SKIP;
      if (!isMap(node)) return;
      for (const { key } of node.items) {
        if (
          !isScalar(key) ||
          key.tag ||
          key.anchor ||
          typeof key.value !== "string" ||
          key.value === "<<" ||
          /\{[{%#]|\[\[/.test(key.value)
        )
          return visit.SKIP;
      }
      maps.add(node);
    },
  });
  return maps;
}
