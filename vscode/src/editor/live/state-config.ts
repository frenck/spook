import { isMap, isScalar, isSeq, type YAMLMap } from "yaml";

export const entity = /^[a-z0-9]+(?:_[a-z0-9]+)*\.[a-z0-9]+(?:_[a-z0-9]+)*$/;
const threshold = /^(?:input_number|number|sensor|zone)\./;

export function literal(value: unknown): value is string {
  return typeof value === "string" && /^[^{}\p{Cc}]{1,255}$/u.test(value);
}

export function scalar(node: unknown): unknown {
  if (isScalar(node) && !node.tag && !node.anchor) return node.value;
}

export function values(node: unknown, valid: (value: unknown) => boolean) {
  if (!isSeq(node)) {
    const value = scalar(node);
    return valid(value) ? value : undefined;
  }
  if (node.tag || node.anchor || !node.items.length || node.items.length > 16)
    return;
  const items = node.items.map(scalar);
  return items.every(valid) ? items : undefined;
}

export function duration(node: unknown) {
  const value = scalar(node);
  if (typeof value === "number" && value >= 0 && value <= 1e9) return value;
  if (typeof value === "string" && /^\d{1,4}:[0-5]\d(?::[0-5]\d)?$/.test(value))
    return value;
  if (!isMap(node) || node.tag || node.anchor || !node.items.length) return;
  const result: Record<string, number> = {};
  for (const pair of node.items) {
    const key = scalar(pair.key);
    const amount = scalar(pair.value);
    if (
      typeof key !== "string" ||
      !["days", "hours", "minutes", "seconds", "milliseconds"].includes(key) ||
      Object.hasOwn(result, key) ||
      typeof amount !== "number" ||
      !Number.isFinite(amount) ||
      amount < 0 ||
      // Bound even the largest unit so subtracting from now stays in range.
      amount > 100_000
    )
      return;
    result[key] = amount;
  }
  return result;
}

// Rebuild the subscription from allowlisted fields. No YAML aliases,
// template expressions or unrelated action data reach Home Assistant.
export function validKeys(row: YAMLMap, allowed: string[]): boolean {
  const keys = new Set(["alias", "note", "enabled", ...allowed]);
  if (
    row.tag ||
    row.anchor ||
    row.items.length > keys.size ||
    row.items.some(({ key }) => {
      const name = scalar(key);
      return typeof name !== "string" || !keys.delete(name);
    }) ||
    (row.has("enabled") && scalar(row.get("enabled", true)) !== true) ||
    (row.has("alias") && !literal(scalar(row.get("alias", true))))
  )
    return false;

  return true;
}

export function stateTarget(row: YAMLMap, fields: string[]) {
  if (!validKeys(row, ["entity_id", "attribute", ...fields])) return;
  const entity_id = values(
    row.get("entity_id", true),
    (value) => literal(value) && entity.test(value),
  );
  if (!entity_id) return;
  const result: Record<string, unknown> = { entity_id };
  if (row.has("attribute")) {
    const attribute = scalar(row.get("attribute", true));
    if (!literal(attribute)) return;
    result.attribute = attribute;
  }

  return result;
}

export function thresholds(row: YAMLMap) {
  const result: Record<string, unknown> = {};
  if (!row.has("above") && !row.has("below")) return;
  for (const key of ["above", "below"]) {
    if (!row.has(key)) continue;
    const raw = scalar(row.get(key, true));
    // Home Assistant coerces numeric thresholds before checking entity IDs.
    // Normalize only decimal literals so quoting a bound keeps its observer.
    const value =
      literal(raw) && /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(raw)
        ? Number(raw)
        : raw;
    if (
      !Number.isFinite(value) &&
      !(literal(value) && entity.test(value) && threshold.test(value))
    )
      return;
    result[key] = value;
  }
  return result;
}
