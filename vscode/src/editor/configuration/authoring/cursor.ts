import { isMap, isScalar } from "yaml";

export function atKey(text: string, offset: number, node: unknown): boolean {
  if ((!isMap(node) && !isScalar(node)) || node.tag || !node.range)
    return false;
  if (isMap(node) && node.flow) return false;
  const [first, end] = node.range;
  const start = text.lastIndexOf("\n", offset - 1) + 1;
  const prefix = text.slice(start, offset);
  const match = /^( *(?:- +)?)[\w-]*$/.exec(prefix);
  if (!match || start + match[1].length < first) return false;
  const column = first - (text.lastIndexOf("\n", first - 1) + 1);
  if (match[1].length !== column) return false;
  if (isScalar(node)) return first === start + column;
  // A mapping ends at the last value, before the next blank edit line.
  return offset <= end || (start >= end && !text.slice(end, start).trim());
}
