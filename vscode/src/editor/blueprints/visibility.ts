import { mapping } from "../../protocol/values.ts";
import type { BlueprintInput } from "./catalog.ts";

type Value = string | number | boolean;
type Rule = { field: string } & (
  | { operator?: "eq" | "not_eq"; value: Value }
  | { operator: "in" | "not_in"; value: Value[] }
  | { operator: "exists" | "not_exists" }
);
export type Visibility = false | Rule[];

function scalar(value: unknown): value is Value {
  return (
    typeof value === "string" ||
    typeof value === "boolean" ||
    Number.isFinite(value)
  );
}

function rule(value: unknown): value is Rule {
  if (
    !mapping(value) ||
    typeof value.field !== "string" ||
    Object.keys(value).some(
      (key) => !["field", "operator", "value"].includes(key),
    )
  )
    return false;
  switch (value.operator) {
    case undefined:
    case "eq":
    case "not_eq":
      return scalar(value.value);
    case "in":
    case "not_in":
      return Array.isArray(value.value) && value.value.every(scalar);
    case "exists":
    case "not_exists":
      return !Object.hasOwn(value, "value");
    default:
      return false;
  }
}

export function combineVisibility(
  section: Visibility,
  visible: unknown,
): Visibility | undefined {
  if (visible === undefined || visible === null || visible === true)
    return section;
  if (visible === false) return false;
  const rules = Array.isArray(visible) ? visible : [visible];
  if (!rules.every(rule)) return;
  return section === false ? false : [...section, ...rules];
}

// Python compares booleans as 0 and 1, but never coerces numeric strings.
function comparable(value: unknown) {
  return typeof value === "boolean" ? Number(value) : value;
}

function matches(rule: Rule, actual: unknown) {
  switch (rule.operator) {
    case "exists":
    case "not_exists": {
      const exists = actual !== undefined && actual !== null && actual !== "";
      return rule.operator === "exists" ? exists : !exists;
    }
    case "in":
    case "not_in": {
      const found = rule.value.some(
        (value) => comparable(value) === comparable(actual),
      );
      return rule.operator === "in" ? found : !found;
    }
    default: {
      const equal = comparable(rule.value) === comparable(actual);
      return rule.operator === "not_eq" ? !equal : equal;
    }
  }
}

export function resolvedInputs(
  inputs: BlueprintInput[],
  values: ReadonlyMap<string, unknown>,
): BlueprintInput[] {
  const data = new Map(values);
  for (const input of inputs)
    if (!data.has(input.id) && Object.hasOwn(input, "default"))
      data.set(input.id, input.default);

  // Home Assistant removes hidden fields in declaration order. Removing a
  // value may hide an earlier field on the next pass, even if it had a default.
  const hidden = new Set<string>();
  let changed: boolean;
  do {
    changed = false;
    for (const { id, visible } of inputs) {
      if (hidden.has(id) || visible === undefined) continue;
      if (
        visible !== false &&
        visible.every((rule) => matches(rule, data.get(rule.field)))
      )
        continue;
      hidden.add(id);
      data.delete(id);
      changed = true;
    }
  } while (changed);

  return inputs.map((input) => ({
    ...input,
    hidden: hidden.has(input.id),
    required: !hidden.has(input.id) && !Object.hasOwn(input, "default"),
  }));
}
