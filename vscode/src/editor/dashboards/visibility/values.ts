import { isScalar, isSeq, type YAMLMap } from "yaml";
import { typo } from "../../validation/input-schema.ts";
import { visibilityChoices } from "./catalog.ts";

export type Problem = {
  start: number;
  end: number;
  code: string;
  message: string;
  replacement?: string;
};

export function literal(node: unknown, text: string) {
  if (
    !isScalar(node) ||
    !node.range ||
    node.tag ||
    node.anchor ||
    typeof node.value !== "string" ||
    !/^[a-zA-Z][a-zA-Z0-9_-]*$/.test(node.value)
  )
    return;
  const quote =
    node.type === "QUOTE_SINGLE" || node.type === "QUOTE_DOUBLE" ? 1 : 0;
  const start = node.range[0] + quote;
  const end = node.range[1] - quote;
  if (text.slice(start, end) === node.value)
    return { start, end, value: node.value };
}

export function valueProblems(row: YAMLMap, text: string): Problem[] {
  if (
    row.tag ||
    row.anchor ||
    row.has("<<") ||
    row.items.some(({ key }) => !isScalar(key) || key.tag || key.anchor)
  )
    return [];
  const condition = literal(row.get("condition", true), text)?.value;
  const time = condition === "time";
  if (!time && (condition !== "location" || row.has("locations"))) return [];
  const field = time ? "weekdays" : "match_mode";
  const node = row.get(field, true);
  const items = time
    ? isSeq(node) && !node.tag && !node.anchor
      ? node.items
      : []
    : [node];
  const choices = Object.keys(
    visibilityChoices({ kind: "option", condition, field }),
  );
  const values = items.map((item) => literal(item, text));
  const present = new Set(values.map((item) => item?.value));
  const result: Problem[] = [];
  for (const item of values) {
    if (!item || choices.includes(item.value)) continue;
    const { start, end, value } = item;
    const matches = choices.filter((choice) =>
      typo(value.toLowerCase(), choice),
    );
    // A hidden or dynamic sibling might already specify the suggested day.
    const replacement =
      matches.length === 1 &&
      !present.has(undefined) &&
      !present.has(matches[0])
        ? matches[0]
        : undefined;
    result.push({
      start,
      end,
      code: "dashboard.visibility.option",
      message:
        (time ? "Unknown weekday." : "Unknown location match mode.") +
        (replacement
          ? " Did you mean “" + replacement + "”?"
          : " Choose " + choices.join(", ") + "."),
      ...(replacement && { replacement }),
    });
  }
  return result;
}
