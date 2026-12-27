import { isMap, isScalar } from "yaml";

import { lineStart } from "../../yaml/lines.ts";
import { column } from "../../yaml/spans.ts";

// Whether the lines below an empty one still belong to the value above it, like
// a list with its dashes right below its key.
function isInValue(text: string, offset: number, indent: number) {
  const next = /^(?:[ \t]*\r?\n)+( *)(?:(-)(?:\s|$)|\S)/.exec(
    text.slice(offset),
  );
  if (!next) return false;
  const [, spaces, dash] = next;
  return spaces.length > indent || (spaces.length === indent && !!dash);
}

export function atKey(text: string, offset: number, node: unknown): boolean {
  if ((!isMap(node) && !isScalar(node)) || node.tag || !node.range)
    return false;
  if (isMap(node) && node.flow) return false;
  const [first, end] = node.range;
  const start = lineStart(text, offset);
  const prefix = text.slice(start, offset);
  const match = /^( *(- +)?)([\w-]*)$/.exec(prefix);
  if (!match) return false;
  const [, before, dash, typed] = match;
  const indent = column(text, first);
  if (before.length !== indent) return false;
  // Behind a dash starts another item. Its first key can be on the next line.
  if (dash)
    return (
      first === start + indent ||
      (first > offset && !typed && !text.slice(offset, first).trim())
    );
  if (start + indent < first) return false;
  if (isScalar(node)) return first === start + indent;
  if (!typed && isInValue(text, offset, indent)) return false;
  // A mapping ends at the last value, before the next blank edit line.
  return offset <= end || (start >= end && !text.slice(end, start).trim());
}
