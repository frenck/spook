import {
  isMap,
  isNode,
  isScalar,
  isSeq,
  type Node,
  type Pair,
  type YAMLMap,
  type YAMLSeq,
} from "yaml";

import { lineStart } from "../../yaml/lines.ts";
import type { Span } from "../../yaml/spans.ts";
import type { Part } from "./part-reader.ts";
import { Refusal } from "./refusal.ts";

// An item of a list, or a field of a mapping, with the lines that belong to
// it. The comments right above it are its own. A blank line and what is above
// that are not.
export type Unit = {
  // Where the blank lines and loose comments before it start.
  lead: number;
  start: number;
  // Where the text itself starts, after the dash or at the name.
  content: number;
  // After its last line.
  end: number;
};

// Where a node is. Everything that was read from a text has a place in it.
export function rangeIn({ range }: Node) {
  if (!range) throw new Refusal("unsafe");
  return range;
}

export function lineAfter(text: string, offset: number) {
  const end = text.indexOf("\n", offset);
  return end === -1 ? text.length : end + 1;
}

export function trimmedEnd(text: string, start: number, end: number) {
  while (end > start && /\s/.test(text[end - 1])) end--;
  return end;
}

export const hasComment = (text: string) => /(?:^|\s)#/.test(text);

// Where everything of a dashboard is in its text. That text ends with a line
// break and only has the short kind of those.
export function placesIn(text: string) {
  const unitsOf = new Map<Node, Unit[]>();

  // Every item or field of a list or mapping that has lines of its own.
  function units(node: YAMLSeq | YAMLMap): Unit[] {
    const before = unitsOf.get(node);
    if (before) return before;

    const result: Unit[] = [];
    let previous = lineStart(text, rangeIn(node)[0]);
    for (const [index, item] of node.items.entries()) {
      const unit = isSeq(node)
        ? itemPlace(node, index)
        : fieldPlace(item as Pair);
      const line = lineStart(text, unit.head);
      const indent = " ".repeat(unit.head - line);
      const ownLine = text.slice(line, unit.head) === indent;
      // Only the first one can share its line, with the dash of a list.
      if (!ownLine && index) throw new Refusal("unsafe");

      let start = ownLine ? line : unit.head;
      // For the first one, the list itself starts at the dash. What is above
      // that belongs to it as well.
      const from = index || !ownLine ? previous : openedAt(line);
      while (ownLine && start > from) {
        const above = lineStart(text, start - 1);
        if (above < from || !text.startsWith(indent + "#", above)) break;
        start = above;
      }

      let end = lineAfter(text, trimmedEnd(text, unit.content, unit.last));
      while (end < text.length) {
        const rest = text.slice(end, lineAfter(text, end));
        if (!rest.startsWith(indent + " ") || !/^ +#/.test(rest)) break;
        end = lineAfter(text, end);
      }
      result.push({
        lead: ownLine ? Math.min(from, start) : start,
        start,
        content: unit.content,
        end,
      });
      previous = end;
    }
    unitsOf.set(node, result);
    return result;
  }

  // Blank lines and comments between the name of a list and its first item.
  function openedAt(line: number) {
    let start = line;
    while (start > 0) {
      const above = lineStart(text, start - 1);
      if (!/^\s*(?:#|$)/.test(text.slice(above, start - 1))) break;
      start = above;
    }
    return start;
  }

  function itemPlace(node: YAMLSeq, index: number) {
    const token =
      node.srcToken?.type === "block-seq"
        ? node.srcToken.items[index]?.start.find(
            ({ type }) => type === "seq-item-ind",
          )
        : undefined;
    const item = node.items[index];
    if (!token || !isNode(item) || !item.range) throw new Refusal("unsafe");
    // An anchor or tag comes before the range of its node.
    let content = token.offset + 1;
    while (text[content] === " ") content++;
    return {
      head: token.offset,
      content,
      last: Math.max(content, item.range[1]),
    };
  }

  // With the comments above it, for one with lines of its own.
  function placeOf({ at, node }: Part): Span {
    if (at && "list" in at && !at.list.flow) return units(at.list)[at.index];
    if (!node?.range) throw new Refusal("unsafe");
    return { start: node.range[0], end: node.range[1] };
  }

  return { units, placeOf };
}

function fieldPlace({ key, value }: Pair) {
  if (!isScalar(key) || !key.range) throw new Refusal("unsafe");
  const head = key.range[0];
  return {
    head,
    content: head,
    last: Math.max(
      key.range[1],
      isNode(value) && value.range ? value.range[1] : 0,
    ),
  };
}

// Between brackets. An anchor or tag is not part of the range of its node.
export function flowStart(list: YAMLSeq, index: number) {
  const token = list.srcToken;
  const item =
    token?.type === "flow-collection" ? token.items[index] : undefined;
  const node = list.items[index];
  if (!item || !isNode(node) || !node.range) throw new Refusal("unsafe");
  const first = item.start.find(
    ({ type }) => type === "tag" || type === "anchor",
  );
  return first?.offset ?? node.range[0];
}

// Everything between brackets, without the commas.
export function flowPlaces(node: YAMLSeq | YAMLMap): Span[] {
  return node.items.map((item, index) => {
    if (isSeq(node) && isNode(item))
      return { start: flowStart(node, index), end: rangeIn(item)[1] };
    const { head, last } = fieldPlace(item as Pair);
    return { start: head, end: last };
  });
}

// After the colon of a field.
export function valueStart(map: YAMLMap, pair: Pair) {
  const token = map.srcToken;
  if (token && "items" in token)
    for (const item of token.items) {
      if (!("key" in item) || !item.key || !("offset" in item.key)) continue;
      if (!isScalar(pair.key) || item.key.offset !== pair.key.range?.[0])
        continue;
      const colon = item.sep?.find(({ type }) => type === "map-value-ind");
      if (colon) return colon.offset + 1;
    }
  throw new Refusal("unsafe");
}

// How deep a list goes below its name, the way the first one in the file does.
export function listIndentIn(text: string, node: unknown, usual: number) {
  let found: number | undefined;
  function look(value: unknown) {
    if (found !== undefined) return;
    if (isSeq(value)) return value.items.forEach(look);
    if (!isMap(value) || value.flow) return;
    for (const { key, value: child } of value.items) {
      if (isSeq(child) && !child.flow && isScalar(key) && key.range) {
        const token = child.srcToken;
        if (token?.type === "block-seq")
          found = token.indent - (key.range[0] - lineStart(text, key.range[0]));
        return;
      }
      look(child);
    }
  }
  look(node);
  return found === undefined || found < 0 ? usual : found;
}
