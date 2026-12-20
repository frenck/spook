import { isMap, isScalar, parseDocument } from "yaml";
import {
  actionCalls,
  targetEntities,
} from "../../completion/action-targets.ts";
import type { ValidationSection } from "../../configuration/sections.ts";
import { parseTargetDocument } from "../../explore/targets/target-explanation.ts";

type Span = { start: number; end: number };
type Value = Span & { text: string; quote: string; number?: number };
export type Call = {
  action: string;
  targets: (Span & { id: string })[];
  fields: (Span & { name: string; value?: Value })[];
};

function literal(section: ValidationSection, node: unknown): Value | undefined {
  if (
    !isScalar(node) ||
    !node.range ||
    typeof node.value !== "string" ||
    !node.value.trim() ||
    /[\r\n]|\{[{%#]|\[\[\[/.test(node.value)
  )
    return;
  const [start, end] = node.range;
  const text = node.value;
  const quote =
    node.type === "QUOTE_SINGLE"
      ? "'"
      : node.type === "QUOTE_DOUBLE"
        ? '"'
        : "";
  if (section.text.slice(start, end) !== quote + text + quote) return;
  // Home Assistant reads plain scalars like on, 12:30 and dates as non-strings.
  if (
    !quote &&
    (/^(?:y|n|yes|no|on|off)$/i.test(text) || /^[+.-]?\d/.test(text))
  ) {
    const legacy = parseDocument(text, { version: "1.1", logLevel: "error" });
    if (
      legacy.errors.length ||
      !isScalar(legacy.contents) ||
      legacy.contents.value !== text
    )
      return;
  }
  return {
    text,
    quote,
    start: section.start + start,
    end: section.start + end,
  };
}

function numberValue(
  section: ValidationSection,
  node: unknown,
): Value | undefined {
  if (!isScalar(node) || !node.range) return;
  const [start, end] = node.range;
  const input =
    typeof node.value === "number"
      ? {
          text: section.text.slice(start, end),
          quote: "",
          start: section.start + start,
          end: section.start + end,
        }
      : literal(section, node);
  // Avoid YAML 1.1 octal, sexagesimal and other ambiguous plain scalars.
  if (
    !input ||
    !/^[+-]?(?:(?:0|[1-9]\d*)(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(
      input.text,
    )
  )
    return;
  const number = Number(input.text);
  if (Number.isFinite(number)) return { ...input, number };
}

export function calls(section: ValidationSection): Call[] {
  const root = parseTargetDocument(section.text);
  if (
    !root ||
    root.has("blueprint") ||
    root.has("views") !== (section.kind === "dashboard") ||
    root.has("sequence") !== (section.kind === "script")
  )
    return [];
  const result: Call[] = [];
  for (const { row, name, data } of actionCalls(root)) {
    if (!name || (data !== undefined && !isMap(data))) continue;
    const ids = targetEntities(row, data);
    if (!ids.length) continue;
    const targets: Call["targets"] = [];
    for (const node of ids) {
      const id = literal(section, node);
      if (id) targets.push({ id: id.text, start: id.start, end: id.end });
    }
    if (targets.length !== ids.length) continue;
    const fields: Call["fields"] = [];
    for (const { key, value } of data?.items ?? []) {
      const field = literal(section, key);
      if (
        !field ||
        field.text === "entity_id" ||
        !/^[a-zA-Z_][a-zA-Z0-9_-]*$/.test(field.text)
      )
        continue;
      const { text: fieldName, start, end } = field;
      const input =
        fieldName === "value" &&
        (name === "number.set_value" || name === "input_number.set_value")
          ? numberValue(section, value)
          : literal(section, value);
      fields.push({
        name: fieldName,
        start,
        end,
        ...(input && { value: input }),
      });
    }
    result.push({ action: name, targets, fields });
  }
  return result;
}
