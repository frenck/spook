import type { Scalar } from "yaml";

import type { Span } from "./spans.ts";

// Where the words of a value are, with the quotes around them. Those of a | or
// > block start on the line below it.
export function writtenRange(text: string, node: Scalar): Span | undefined {
  if (!node.range) return;
  const [start, end] = node.range;
  if (node.type !== "BLOCK_LITERAL" && node.type !== "BLOCK_FOLDED")
    return { start, end };
  const newline = text.indexOf("\n", start);
  if (newline >= 0 && newline < end) return { start: newline + 1, end };
}

// Where a value is, without the quotes around it.
export function insideQuotes(node: Scalar) {
  if (!node.range) return;
  const quote =
    node.type === "QUOTE_SINGLE" || node.type === "QUOTE_DOUBLE" ? 1 : 0;
  return { start: node.range[0] + quote, end: node.range[1] - quote };
}

// The same for a text that is written the way it reads. Nothing for another
// one, like with a \n in it or over more lines: places in the text are then
// no places in the value.
export function textRange(text: string, node: Scalar) {
  const range = insideQuotes(node);
  if (range && text.slice(range.start, range.end) === node.value) return range;
}
