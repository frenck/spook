import {
  isAlias,
  isMap,
  isNode,
  isScalar,
  isSeq,
  Parser,
  parseDocument,
  visit,
  CST,
  type Alias,
  type Node,
} from "yaml";
import { homeReads } from "../home-reads.ts";

export type Edit = { start: number; end: number; text: string };

export function read(text: string) {
  return parseDocument(text, {
    stringKeys: true,
    merge: true,
    schema: "failsafe",
    logLevel: "silent",
  });
}

export function applyEdits(text: string, edits: Edit[]) {
  let result = text;
  for (const { start, end, text: changed } of [...edits].sort(
    (a, b) => b.start - a.start,
  ))
    result = result.slice(0, start) + changed + result.slice(end);
  return result;
}

export function column(text: string, offset: number) {
  return offset - (text.lastIndexOf("\n", offset - 1) + 1);
}

// The way a value is written, without the empty lines behind it.
export function sourceOf(text: string, node: Node) {
  const [start, end] = node.range!;
  return text.slice(start, end).trimEnd();
}

// The lines of a value as if it started at the first column. The text of a |
// or > block goes two columns to the right of that.
export function contentLines(text: string, node: Node): string[] | undefined {
  const [first, ...rest] = sourceOf(text, node).split(/\r?\n/);
  if (isScalar(node) && /^BLOCK/.test(node.type ?? "")) {
    // With a number in the header, the indentation is part of the text.
    if (/^[|>][-+]?\d/.test(first)) return;
    const widths = rest.filter((line) => line.trim()).map(leadingSpaces);
    const own = Math.min(...widths);
    return [first, ...rest.map((line) => line && "  " + line.slice(own))];
  }

  const own = column(text, node.range![0]);
  return [
    first,
    ...rest.map((line) => line.slice(Math.min(own, leadingSpaces(line)))),
  ];
}

function leadingSpaces(line: string) {
  return /^ */.exec(line)![0].length;
}

// Take the anchors out of YAML that may be a part of something bigger.
export function withoutAnchors(text: string) {
  const edits: Edit[] = [];
  function remove({ type, offset, source }: CST.SourceToken) {
    if (type !== "anchor") return;
    let start = offset;
    let end = offset + source.length;
    while (text[end] === " ") end++;
    // Nothing follows on this line, so the space in front goes instead.
    if (end >= text.length || /[\r\n]/.test(text[end]))
      while (text[start - 1] === " " && /\S/.test(text.slice(0, start)))
        start--;
    edits.push({ start, end, text: "" });
  }

  for (const token of new Parser().parse(text))
    if (token.type === "document")
      CST.visit(token, (item) => {
        item.start.forEach(remove);
        item.sep?.forEach(remove);
      });
  return applyEdits(text, edits);
}

// In a draft, every key is text. In a file, Home Assistant reads some keys
// without quotes as something else.
export type Place = "draft" | "file";

// A few aliases and merges can describe more YAML than fits in memory.
const mostContent = 50_000;

// What Home Assistant reads after it followed every alias and merge. Key order
// has no meaning, so a merge may end up somewhere else in its mapping.
export function resolved(
  text: string,
  place: Place,
  doc = read(text),
): string | undefined {
  if (doc.errors.length) return;
  let size = 0;
  const target = aliasTargets(doc);
  const pairsOf = mergedPairs(doc, place);

  function value(node: unknown): unknown {
    if (++size > mostContent) throw new RangeError("Too much YAML");
    if (!isNode(node)) return null;
    if (isAlias(node)) return value(target(node));

    const tag = (node as { tag?: string }).tag;
    if (isScalar(node)) {
      const plain = node.type === "PLAIN";
      if (plain && !node.source && !tag) return null;
      return [tag, plain, String(node.value)];
    }
    if (!isMap(node))
      return [tag, (node as { items: unknown[] }).items.map(value)];
    return [tag, [...mapping(node)].sort(([a], [b]) => (a < b ? -1 : 1))];
  }

  function mapping(node: Node) {
    const found = new Map<string, unknown>();
    for (const [name, content] of pairsOf(node))
      found.set(name, value(content.value));
    return found;
  }

  return orGiveUp(() => JSON.stringify(value(doc.contents)));
}

// Nothing is changed when its content is too much to work out, or has no end.
export function orGiveUp<T>(work: () => T): T | undefined {
  try {
    return work();
  } catch (error) {
    if (error instanceof RangeError) return;
    throw error;
  }
}

type Doc = ReturnType<typeof read>;
type PairNode = { key: Node; value: Node | null };

// What each alias stands for: the last anchor with that name before it. An
// alias can only find that itself by reading the whole document again.
export function aliasTargets(doc: Doc) {
  const targets = new Map<Alias, Node | undefined>();
  const anchors = new Map<string, Node>();
  visit(doc, {
    Node(_, node) {
      if (isAlias(node)) targets.set(node, anchors.get(node.source));
      else if (node.anchor) anchors.set(node.anchor, node);
    },
  });
  return (alias: Alias) => targets.get(alias);
}

export function isMerge(key: unknown) {
  return isScalar(key) && key.type === "PLAIN" && key.source === "<<";
}

// The mappings a merge takes from. The first one with a key wins.
export function mergeSources(
  target: ReturnType<typeof aliasTargets>,
  value: unknown,
): Node[] {
  const content = (item: unknown) => (isAlias(item) ? target(item) : item);
  const node = content(value);
  if (isMap(node)) return [node];
  if (!isSeq(node)) return [];
  const sources = node.items.map(content);
  // Home Assistant refuses the file, so nobody knows what this has to be.
  if (sources.some(isSeq)) throw new RangeError("A merge from a list of lists");
  return sources.filter(isMap);
}

// The keys of a mapping, with those from its merges. Its own keys win. Every
// mapping is read once, because merges of merges multiply.
export function mergedPairs(doc: Doc, place: Place) {
  const target = aliasTargets(doc);
  const known = new Map<Node, Map<string, PairNode> | undefined>();
  let size = 0;

  return function pairsOf(node: Node): Map<string, PairNode> {
    const before = known.get(node);
    if (before) return before;
    if (known.has(node)) throw new RangeError("A mapping merges itself");
    known.set(node, undefined);

    const found = new Map<string, PairNode>();
    const pairs = isMap(node) ? (node.items as unknown as PairNode[]) : [];
    for (const pair of pairs)
      if (!isMerge(pair.key)) found.set(nameOf(pair.key, place), pair);
    for (const pair of pairs)
      if (isMerge(pair.key))
        for (const source of mergeSources(target, pair.value))
          for (const [name, inner] of pairsOf(source)) {
            if (++size > mostContent) throw new RangeError("Too much YAML");
            if (!found.has(name)) found.set(name, inner);
          }
    known.set(node, found);
    return found;
  };
}

// Two keys with the same name are the same key.
export function nameOf(key: unknown, place: Place) {
  if (!isScalar(key)) return "";
  const text = String(key.value);
  if (place === "draft") return text;
  if (key.tag) return `${key.tag} ${text}`;
  if (key.type !== "PLAIN") return `text ${text}`;

  const home = homeReads(text);
  // Home Assistant is written in Python, where true is the number 1.
  return "value" in home
    ? `number ${Number(home.value)}`
    : `${home.type} ${home.type === "nothing" ? "" : text}`;
}

export function hasAnchors(doc: Doc) {
  let found = false;
  visit(doc, {
    Node(_, node) {
      if (!isAlias(node) && !node.anchor) return;
      found = true;
      return visit.BREAK;
    },
  });
  return found;
}
