import {
  isMap,
  isScalar,
  isSeq,
  parseDocument,
  type Pair,
  type YAMLMap,
} from "yaml";
import { targetFields } from "../targets/target-position.ts";

export type TargetField = (typeof targetFields)[number];

// Where a probe landed below an input of the use_blueprint at the document
// root: a list item of the input, or the key or value of a target field.
export type InputSpot = {
  input: string;
  field?: TargetField;
  list: boolean;
  existing: string[];
};

function word(node: unknown) {
  if (isScalar(node) && !node.tag && typeof node.value === "string")
    return node.value;
}

function startsAt(node: unknown, offset: number) {
  return isScalar(node) && node.range?.[0] === offset;
}

// The same strict parse the blueprint instance uses. Anything ambiguous
// parses to nothing.
function inputs(text: string) {
  const doc = parseDocument(text, {
    schema: "failsafe",
    resolveKnownTags: false,
    logLevel: "error",
    prettyErrors: false,
  });
  if (doc.errors.length || !isMap(doc.contents)) return [];
  const use = doc.contents.get("use_blueprint", true);
  const values = isMap(use) ? use.get("input", true) : undefined;
  if (!isMap(values)) return [];
  return values.items.flatMap((pair) => {
    const input = word(pair.key);
    return input ? [{ input, value: pair.value }] : [];
  });
}

function fields(map: YAMLMap) {
  return map.items.flatMap((pair: Pair) => {
    const name = word(pair.key);
    const field = targetFields.find((known) => known === name);
    return field ? [{ field, pair }] : [];
  });
}

function others(items: unknown[], offset: number) {
  return items.flatMap((item) =>
    startsAt(item, offset) ? [] : (word(item) ?? []),
  );
}

// A sequence item starting at offset: in the list of an input, or in the
// list of a target field of an input.
export function itemSpot(text: string, offset: number): InputSpot | undefined {
  for (const { input, value } of inputs(text)) {
    if (isSeq(value) && value.items.some((item) => startsAt(item, offset)))
      return {
        input,
        list: true,
        existing: others(value.items, offset),
      };
    if (!isMap(value)) continue;
    for (const { field, pair } of fields(value)) {
      const list = pair.value;
      if (isSeq(list) && list.items.some((item) => startsAt(item, offset)))
        return {
          input,
          field,
          list: true,
          existing: others(list.items, offset),
        };
    }
  }
}

// A scalar value at valueStart of a target field whose key starts at keyStart.
export function fieldValueSpot(
  text: string,
  keyStart: number,
  valueStart: number,
): InputSpot | undefined {
  for (const { input, value } of inputs(text)) {
    if (!isMap(value)) continue;
    for (const { field, pair } of fields(value)) {
      if (startsAt(pair.key, keyStart) && startsAt(pair.value, valueStart))
        return { input, field, list: false, existing: [] };
    }
  }
}

// A key starting at offset inside the mapping of an input, with the keys
// already next to it.
export function fieldKeySpot(text: string, offset: number) {
  for (const { input, value } of inputs(text)) {
    if (!isMap(value)) continue;
    const keys = value.items.map((pair) => pair.key);
    if (keys.some((key) => startsAt(key, offset)))
      return { input, used: new Set(others(keys, offset)) };
  }
}
