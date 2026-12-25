import { isMap, isScalar } from "yaml";

import { lineStart } from "../../yaml/lines.ts";
import { column } from "../../yaml/spans.ts";

export function atKey(text: string, offset: number, node: unknown): boolean {
  if ((!isMap(node) && !isScalar(node)) || node.tag || !node.range)
    return false;
  if (isMap(node) && node.flow) return false;
  const [first, end] = node.range;
  const start = lineStart(text, offset);
  const prefix = text.slice(start, offset);
  const match = /^( *(?:- +)?)[\w-]*$/.exec(prefix);
  if (!match || start + match[1].length < first) return false;
  const indent = column(text, first);
  if (match[1].length !== indent) return false;
  if (isScalar(node)) return first === start + indent;
  // A mapping ends at the last value, before the next blank edit line.
  return offset <= end || (start >= end && !text.slice(end, start).trim());
}
