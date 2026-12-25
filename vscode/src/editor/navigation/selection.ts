import { isMap, isNode, isSeq, parseDocument, visit } from "yaml";
import { lineStart } from "../yaml/lines.ts";

export type Span = { start: number; end: number };

// The first item's comments may belong to the sequence in the syntax tree.
// Include only contiguous comment lines at the same indentation as the dash.
function itemStart(text: string, dash: number) {
  let line = text.lastIndexOf("\n", dash - 1) + 1;
  const indent = text.slice(line, dash);
  if (indent.trim()) return dash;
  while (line > 0) {
    const previous = lineStart(text, line - 1);
    if (!text.startsWith(indent + "#", previous)) break;
    line = previous;
  }
  return line + indent.length;
}

export function selectionRanges(text: string, offsets: number[]): Span[][] {
  const doc = parseDocument(text, {
    keepSourceTokens: true,
    prettyErrors: false,
    stringKeys: true,
  });
  const spans: Span[] = [];
  function add(start: number, end: number) {
    // After an indented trailing comment YAML may include the indentation
    // of the following sibling. Keep spaces on content lines intact.
    let cursor = end;
    while (cursor > start) {
      const char = text[cursor - 1];
      if (char === "\r" || char === "\n") end = cursor - 1;
      else if (char !== " " && char !== "\t") break;
      cursor--;
    }
    if (start < end && end <= text.length) spans.push({ start, end });
  }

  visit(doc, {
    Pair(_, pair) {
      if (
        isNode(pair.key) &&
        pair.key.range &&
        isNode(pair.value) &&
        pair.value.range
      )
        add(pair.key.range[0], pair.value.range[2]);
    },
    Node(_, node, path) {
      if (!node.range) return;
      const parent = path.at(-1);
      // A block mapping used as a step should expand with its list marker.
      if (isMap(node) && !node.flow && isSeq(parent) && !parent.flow) return;
      const [start, end] = node.range;
      if (!isSeq(node) || node.srcToken?.type !== "block-seq") {
        add(start, end);
        return;
      }

      let first = start;
      for (const [index, item] of node.srcToken.items.entries()) {
        const dash = item.start.find((token) => token.type === "seq-item-ind");
        const child = node.items[index];
        if (!dash || !isNode(child) || !child.range) continue;
        const from = itemStart(text, dash.offset);
        if (index === 0) first = from;
        add(from, child.range[2]);
      }
      add(first, end);
    },
  });

  // Recoverable syntax errors can leave overlapping ranges. VS Code expects
  // a strictly nested chain for each cursor, from innermost to outermost.
  return offsets.map((offset) => {
    const candidates = spans
      .filter(({ start, end }) => start <= offset && offset <= end)
      .sort((a, b) => b.start - a.start || a.end - b.end);
    const chain: Span[] = [];
    for (const span of candidates) {
      const inner = chain.at(-1);
      if (
        !inner ||
        span.end > inner.end ||
        (span.end === inner.end && span.start < inner.start)
      )
        chain.push(span);
    }
    return chain;
  });
}
