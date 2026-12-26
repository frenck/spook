import { isMap, isScalar, isSeq, type Scalar } from "yaml";

import { lineAround } from "../blueprints/paths.ts";
import type { BlueprintPosition } from "../blueprints/position.ts";
import { targetFields } from "../targets/target-position.ts";

type Position = Exclude<BlueprintPosition, { kind: "path" | "input" }>;
const marker = "__spook_script_value__";

function literal(node: unknown): node is Scalar<string> {
  return (
    isScalar(node) &&
    !node.tag &&
    !node.anchor &&
    typeof node.value === "string" &&
    node.value !== "<<" &&
    !/\{[{%#]|\[\[\[/.test(node.value)
  );
}

// The caller parses once and supplies only pairs from a known script call
// or a field's default/example. Confirm the marker belongs to that pair.
export function selectorProbe(text: string, offset: number) {
  if (!Number.isInteger(offset) || offset < 0 || offset > text.length) return;
  const { start: line, prefix, suffix } = lineAround(text, offset);
  const key = /^( +)(\w*)$/.exec(prefix);
  const scalar =
    /^( +)(- |(?:[\w-]+|"[\w-]+"|'[\w-]+') *: ) *(["']?)([\p{L}\p{M}\p{N}_.-]*)$/u.exec(
      prefix,
    );
  if (!key && !scalar) return;
  const list = scalar?.[2] === "- ";
  const quote = scalar?.[3] ?? "";
  if (!suffix.startsWith(quote)) return;
  const tail = suffix.slice(quote.length);
  if (!/^(?:[ \t]*|[ \t]+#.*)$/.test(tail)) return;
  const typed = key?.[2] ?? scalar?.[4] ?? "";
  const start = offset - typed.length - quote.length;
  const end = offset + quote.length;
  const replacement = key ? marker + ": null" : marker;
  const probe = text.slice(0, start) + replacement + text.slice(end);

  function hit(node: unknown) {
    return (
      isScalar(node) &&
      !node.tag &&
      !node.anchor &&
      node.value === marker &&
      node.range?.[0] === start &&
      node.range[1] === start + marker.length
    );
  }

  function position(
    inputKey: unknown,
    value: unknown,
    input: string,
  ): Position | undefined {
    if (!literal(inputKey)) return;
    const span = { path: "", input, start, end };
    let field: (typeof targetFields)[number] | undefined;
    let owner = inputKey;
    if (isMap(value)) {
      if (value.tag || value.flow || value.anchor) return;
      const used = new Set<string>();
      let found = false;
      for (const pair of value.items) {
        if (!literal(pair.key)) return;
        if (key && hit(pair.key)) {
          found = true;
          continue;
        }
        const id = pair.key.value;
        const name = targetFields.find((name) => name === id);
        if (!name || used.has(name)) return;
        used.add(name);
        if (
          !key &&
          (list
            ? isSeq(pair.value) && pair.value.items.some(hit)
            : hit(pair.value))
        ) {
          field = name;
          owner = pair.key;
          value = pair.value;
        }
      }
      if (key && found) return { ...span, kind: "field", used };
      if (!field) return;
    }
    if (!scalar) return;
    const existing: string[] = [];
    if (list) {
      if (
        !isSeq(value) ||
        value.tag ||
        value.anchor ||
        value.flow ||
        !value.items.some(hit)
      )
        return;
      for (const item of value.items) {
        if (!literal(item)) return;
        if (!hit(item)) existing.push(item.value);
      }
    } else if (!hit(value) || owner.range?.[0] !== line + scalar[1].length)
      return;
    const result: Position = { ...span, kind: "value", quote, list, existing };
    if (field) result.field = field;
    if (!list && !quote && !tail.trim())
      result.block = {
        start: line + prefix.indexOf(":") + 1,
        indent: scalar[1].length,
      };
    return result;
  }

  return { text: probe, position };
}
