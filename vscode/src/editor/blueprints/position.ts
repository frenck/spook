import { instance } from "../configuration/blueprints/inputs.ts";
import { leadingSpaces, lineBreakOf } from "../yaml/lines.ts";
import type { Span } from "../yaml/spans.ts";
import {
  fieldKeySpot,
  fieldValueSpot,
  itemSpot,
  type TargetField,
} from "./input-position.ts";
import { lineAround, type PathPosition, pathPosition } from "./paths.ts";

// A value is either written right after its key, or is an item of a list.
// Right after the key and unquoted, block says where a list or mapping
// written in its place would start, and how far its key is indented.
export type ValuePosition = {
  kind: "value";
  path: string;
  input: string;
  quote: string;
  field?: TargetField;
  list: boolean;
  existing: string[];
  block?: { start: number; indent: number };
};

export type BlueprintPosition = Span &
  (
    | PathPosition
    | {
        kind: "input";
        path: string;
        used: Set<string>;
        expansion?: { prefix: string; filter: string };
      }
    | { kind: "field"; path: string; input: string; used: Set<string> }
    | ValuePosition
  );

// The cursor line must end where the scalar ends: at most a closing quote
// matching the opening one, spaces and a comment. Anything else is a value
// the user is in the middle of, which a replacement would mangle.
function closing(suffix: string, quote: string) {
  const match = /^(["']?) *(?:#.*)?$/.exec(suffix);
  if (!match || (match[1] && match[1] !== quote)) return;
  return match[1].length;
}

// Every position is confirmed by parsing a probe: the text with a harmless
// placeholder at the cursor. Only when the placeholder lands exactly where
// the cursor is, inside the use_blueprint of the document root, do we
// complete. Ambiguous or broken YAML parses to nothing, and so offers nothing.
export function blueprintPosition(
  text: string,
  offset: number,
): BlueprintPosition | undefined {
  if (!text.includes("use_blueprint")) return;
  const cursor = lineAround(text, offset);
  const { start: line, prefix, suffix } = cursor;

  // An input can be named path too. When the probe does not land on the
  // blueprint path, try the line as an input value below.
  const path = pathPosition(cursor);
  if (path) {
    const probe =
      text.slice(0, path.start) + "candidate.yaml" + text.slice(path.end);
    const item = instance(probe);
    if (item?.start === path.start && item.path === "candidate.yaml")
      return path;
  }

  // Drafts with only optional inputs start with an empty mapping.
  const empty = /^( +)input:( +\{ *\})( +#.*| *)$/.exec(prefix + suffix);
  if (empty) {
    const start = line + empty[1].length + "input:".length;
    if (offset < start || offset > start + empty[2].length) return;
    const item = instance(text);
    if (!item || item.inputKey !== line + empty[1].length) return;
    const comment = empty[3].trim() ? empty[3] : "";
    const newline = lineBreakOf(text);
    return {
      kind: "input",
      start,
      end: offset + suffix.length,
      path: item.path,
      used: new Set(),
      expansion: {
        prefix: comment + newline + empty[1] + "  ",
        filter: text.slice(start, offset),
      },
    };
  }

  const key = /^( +)[\w-]*$/.exec(prefix);
  if (key) {
    if (closing(suffix, "") !== 0) return;
    const start = line + key[1].length;
    const probe =
      text.slice(0, start) + "spook_candidate: null" + text.slice(offset);
    const item = instance(probe);
    if (!item) return;
    if (item.inputs.get("spook_candidate")?.start === start) {
      item.inputs.delete("spook_candidate");
      return {
        kind: "input",
        start,
        end: offset,
        path: item.path,
        used: new Set(item.inputs.keys()),
      };
    }

    // One level deeper: a key in the mapping of an input, like a target.
    const spot = fieldKeySpot(probe, start);
    if (!spot) return;
    return { kind: "field", start, end: offset, path: item.path, ...spot };
  }

  // An item of a block list, still a simple word like a value below.
  const listItem = /^( +- +)(["']?)[^"'#:{}[\],&*!|>%@`]*$/.exec(prefix);
  if (listItem) {
    const quote = listItem[2];
    const tail = closing(suffix, quote);
    if (tail === undefined) return;
    const start = line + listItem[1].length;
    const end = offset + tail;
    const probe = text.slice(0, start) + "spook_candidate" + text.slice(end);
    const path = instance(probe)?.path;
    const spot = path && itemSpot(probe, start);
    if (!spot) return;
    return { kind: "value", start, end, path, quote, ...spot };
  }

  // A plain or quoted key, then a value that is still a simple word. Flow
  // collections, anchors, tags and block scalars are left alone.
  const value =
    /^( +)("[^"\\]*"|'[^']*'|[\w-]+): +(["']?)[^"'#:{}[\],&*!|>%@`]*$/.exec(
      prefix,
    );
  if (!value) return;
  const quote = value[3];
  const tail = closing(suffix, quote);
  if (tail === undefined) return;
  const keyStart = line + value[1].length;
  const start = keyStart + value[2].length + 1;
  const valueStart = start + leadingSpaces(text.slice(start));
  const end = offset + tail;
  const probe = text.slice(0, valueStart) + "spook_candidate" + text.slice(end);
  const item = instance(probe);
  if (!item) return;
  // The parser knows which key the cursor belongs to. Match it by where the
  // key starts, so quoted and plain spellings resolve alike.
  const block = quote ? undefined : { start, indent: value[1].length };
  const input = [...item.inputs].find(([, span]) => span.start === keyStart);
  if (input)
    return {
      kind: "value",
      start: valueStart,
      end,
      path: item.path,
      input: input[0],
      quote,
      list: false,
      existing: [],
      block,
    };

  const spot = fieldValueSpot(probe, keyStart, valueStart);
  if (!spot) return;
  return {
    kind: "value",
    start: valueStart,
    end,
    path: item.path,
    quote,
    block,
    ...spot,
  };
}
