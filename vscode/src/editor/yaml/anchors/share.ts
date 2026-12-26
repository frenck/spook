import {
  isAlias,
  isCollection,
  isMap,
  isPair,
  isScalar,
  type Node,
  visit,
} from "yaml";

import { sourceOf, sourceRange } from "../parse.ts";
import { applyEdits, column, type Edit } from "../spans.ts";
import { read, resolved } from "./content.ts";

type Place = {
  node: Node;
  keyEnd?: number;
  name?: string;
  from: number;
  to: number;
};

// Give YAML that is written more than once an anchor, and refer to it from the
// other places.
export function shareRepeated(text: string, offset: number) {
  const doc = read(text);
  if (doc.errors.length) return;

  const places: Place[] = [];
  const names = new Set<string>();
  visit(doc, {
    Node(key, node, path) {
      if (isAlias(node)) return;
      if (node.anchor) names.add(node.anchor);
      if (key === "key" || !isCollection(node) || !node.range) return;
      const parent = path.at(-1);
      const name = isPair(parent) && isScalar(parent.key) ? parent.key : null;
      const colon = name?.range && text.indexOf(":", name.range[1]) + 1;
      places.push({
        node,
        keyEnd: colon ?? undefined,
        name: name ? String(name.value) : undefined,
        from: name?.range?.[0] ?? node.range[0],
        to: node.range[0] + sourceOf(text, node).length,
      });
    },
  });

  // The smallest repeated part the cursor is in.
  const around = places.filter(
    ({ from, to }) => from <= offset && offset <= to,
  );
  const shape = shapes();
  // Resolving all aliases is expensive, and only a proposed edit needs it.
  let before: string | undefined;
  for (const place of around.reverse()) {
    if (size(place.node) < 2) continue;
    const value = shape(place.node);
    const same = places.filter(({ node }) => shape(node) === value);
    if (same.length < 2) continue;

    const [first, ...others] = same;
    const { anchor } = first.node;
    const name = anchor ?? freeName(first.name ?? place.name, names);
    const edits = others.flatMap((other) => replaced(text, other, name));
    if (!edits.length) continue;

    before ??= resolved(text, "file", doc);
    if (before === undefined) return;
    if (!anchor) edits.push(anchored(text, first, name));
    const changed = applyEdits(text, edits);
    if (resolved(changed, "file") !== before) continue;
    return { name, count: edits.length - (anchor ? 0 : 1), text: changed };
  }
}

function anchored(text: string, { node, keyEnd }: Place, name: string): Edit {
  const [start] = sourceRange(node);
  const mark = "&" + name;
  if (isCollection(node) && node.flow)
    return { start, end: start, text: mark + " " };
  if (keyEnd !== undefined)
    return { start: keyEnd, end: keyEnd, text: " " + mark };
  // Behind a dash, an anchor on the same line would belong to the first key.
  const margin = "\n" + " ".repeat(column(text, start));
  return { start, end: start, text: mark + margin };
}

function replaced(text: string, place: Place, name: string): Edit[] {
  const { node, keyEnd, to } = place;
  const [start] = sourceRange(node);
  const { anchor, tag } = node as { anchor?: string; tag?: string };
  // Comments would get lost, and other aliases may need this anchor.
  if (anchor || tag || /(?:^|\s)#/.test(text.slice(start, to))) return [];
  if (keyEnd === undefined) return [{ start, end: to, text: "*" + name }];
  const between = text.slice(keyEnd, start);
  if (between.trim()) return [];
  return [{ start: keyEnd, end: to, text: " *" + name }];
}

function size(node: Node) {
  let count = 0;
  visit(node, {
    Scalar(key) {
      if (key !== "key") count++;
    },
  });
  return count;
}

// Gives the same number to the same content, whatever its anchors, indentation
// and quotes are. What is inside a collection counts as its own number, so a
// deep one does not write out everything in it again at each level.
function shapes() {
  const numbers = new Map<string, number>();
  const known = new Map<unknown, number>();

  function describe(node: unknown): unknown[] {
    if (isAlias(node)) return ["alias", node.source];
    if (isScalar(node))
      return ["value", node.tag, node.type === "PLAIN", node.value];
    if (isPair(node)) return ["pair", shape(node.key), shape(node.value)];
    if (!isCollection(node)) return [];
    const items = node.items.map(shape);
    return isMap(node)
      ? ["map", node.tag, items.sort((a, b) => a - b)]
      : ["list", node.tag, items];
  }

  function shape(node: unknown): number {
    let number = known.get(node);
    if (number !== undefined) return number;
    const content = JSON.stringify(describe(node));
    number = numbers.get(content) ?? numbers.size;
    numbers.set(content, number);
    known.set(node, number);
    return number;
  }
  return shape;
}

function freeName(key: string | undefined, taken: Set<string>) {
  const base = key?.replace(/[^A-Za-z0-9_-]+/g, "_").replace(/^_+|_+$/g, "");
  const name = base || "shared";
  if (!taken.has(name)) return name;
  let number = 2;
  while (taken.has(name + "_" + number)) number++;
  return name + "_" + number;
}
