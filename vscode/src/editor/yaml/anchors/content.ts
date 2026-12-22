import {
  isAlias,
  isMap,
  isNode,
  isScalar,
  Parser,
  parseDocument,
  visit,
  CST,
  type Node,
} from "yaml";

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

// What Home Assistant reads after it followed every alias and merge. Key order
// has no meaning, so a merge may end up somewhere else in its mapping.
export function resolved(text: string): string | undefined {
  const doc = read(text);
  if (doc.errors.length) return;
  let size = 0;

  function value(node: unknown): unknown {
    // A few aliases to aliases can describe more YAML than fits in memory.
    if (++size > 50_000) throw new RangeError("Too much YAML");
    if (!isNode(node)) return null;
    if (isAlias(node)) return value(node.resolve(doc));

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
    for (const [name, content] of mergedPairs(doc, node))
      found.set(name, value(content.value));
    return found;
  }

  try {
    return JSON.stringify(value(doc.contents));
  } catch (error) {
    if (error instanceof RangeError) return;
    throw error;
  }
}

type Doc = ReturnType<typeof read>;
type PairNode = { key: Node; value: Node | null };

export function isMerge(key: unknown) {
  return isScalar(key) && key.type === "PLAIN" && key.source === "<<";
}

// The mappings a merge takes from. The first one with a key wins.
export function mergeSources(doc: Doc, value: unknown): Node[] {
  const node = isAlias(value) ? value.resolve(doc) : value;
  if (isMap(node)) return [node];
  const items = (node as { items?: unknown[] } | undefined)?.items ?? [];
  return items.flatMap((item) => mergeSources(doc, item));
}

// The keys of a mapping, with those from its merges. Its own keys win.
export function mergedPairs(doc: Doc, node: Node, depth = 0) {
  const found = new Map<string, PairNode>();
  if (!isMap(node) || depth > 50) return found;
  const pairs = node.items as unknown as PairNode[];
  for (const pair of pairs)
    if (!isMerge(pair.key)) found.set(nameOf(doc, pair.key), pair);
  for (const pair of pairs)
    if (isMerge(pair.key))
      for (const source of mergeSources(doc, pair.value))
        for (const [name, inner] of mergedPairs(doc, source, depth + 1))
          if (!found.has(name)) found.set(name, inner);
  return found;
}

export function nameOf(doc: Doc, key: unknown) {
  const node = isAlias(key) ? key.resolve(doc) : key;
  return isScalar(node) ? String(node.value) : "";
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
