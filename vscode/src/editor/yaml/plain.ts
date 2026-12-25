import {
  type Document,
  isAlias,
  isMap,
  isScalar,
  type Node,
  type Pair,
  type Scalar,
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

// A key with its value. Asking the map itself only gives the value.
export function pairOf(map: YAMLMap, name: string) {
  return map.items.find(
    (pair): pair is Pair<Scalar, unknown> =>
      isScalar(pair.key) && pair.key.value === name,
  );
}

// A single value as text, also when it is a number, or on or off. A date without
// quotes is a Date in YAML 1.1.
export function primitiveText(value: unknown) {
  if (typeof value === "string") return value;
  if (
    typeof value === "number" ||
    typeof value === "bigint" ||
    typeof value === "boolean" ||
    value instanceof Date
  )
    return String(value);
}

// The text of a value or a key, unless a tag gives it another meaning.
export function untaggedText(node: unknown) {
  if (isScalar(node) && !node.tag && typeof node.value === "string")
    return node.value;
}
