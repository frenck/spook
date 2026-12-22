import {
  isAlias,
  isCollection,
  isMap,
  isPair,
  isScalar,
  isSeq,
  visit,
  type Node,
} from "yaml";

// The lines of {a: 1} or [a, b] without its brackets.
export function flowLines(text: string, node: Node): string[] | undefined {
  if (!isCollection(node) || !node.items.length) return;
  // A comment behind the brackets can stay there, one inside them cannot.
  const behind = /^[ \t]*#([^\r\n]*)/.exec(text.slice(node.range![1]))?.[1];
  let possible = !node.comment || node.comment === behind;
  visit(node, {
    Node(_, inner) {
      if (inner === node) return;
      // A tag like !secret goes along with its text.
      const tagged = isScalar(inner) && inner.tag?.startsWith("!");
      const marked =
        !isAlias(inner) && (inner.anchor || (inner.tag && !tagged));
      if (inner.comment || inner.commentBefore || marked) possible = false;
      if (!possible) return visit.BREAK;
    },
  });
  return possible ? collectionLines(text, node) : undefined;
}

function collectionLines(text: string, node: Node): string[] {
  if (isSeq(node))
    return node.items.flatMap((item) => {
      const value = isPair(item) ? undefined : (item as Node | null);
      const [first = "", ...rest] = valueLines(text, value);
      return [("- " + first).trimEnd(), ...rest.map((line) => "  " + line)];
    });
  if (!isMap(node)) return [];

  return node.items.flatMap(({ key, value }) => {
    const name = scalarText(text, key as Node) + ":";
    const lines = valueLines(text, value as Node | null);
    if (isCollection(value) && value.items.length)
      return [name, ...lines.map((line) => "  " + line)];
    return [(name + " " + (lines[0] ?? "")).trimEnd()];
  });
}

function valueLines(text: string, node: Node | null | undefined) {
  if (!node) return [];
  return isCollection(node) && node.items.length
    ? collectionLines(text, node)
    : [scalarText(text, node)];
}

// Keep the way it was written, except for text that spans several lines.
function scalarText(text: string, node: Node) {
  const [start, end] = node.range!;
  const tag = isScalar(node) && node.tag ? node.tag + " " : "";
  const source = text.slice(start, end);
  if (!source.includes("\n")) return tag + source;
  if (isCollection(node)) return isMap(node) ? "{}" : "[]";
  if (!isScalar(node)) return source;
  const value = String(node.value);
  return tag + (node.type === "PLAIN" ? value : JSON.stringify(value));
}
