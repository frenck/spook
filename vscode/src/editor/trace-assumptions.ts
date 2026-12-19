import { mapping } from "./action-catalog.ts";
import type { Step } from "./trace-data.ts";

function list(value: unknown) {
  return Array.isArray(value) ? value : [value];
}

const entityId = /^[a-z0-9]+(?:_[a-z0-9]+)*\.[a-z0-9]+(?:_[a-z0-9]+)*$/;

export function traceAssumptions(
  config: Record<string, unknown>,
  steps: Step[],
): Record<string, string> {
  if (
    "use_blueprint" in config ||
    ("condition" in config && "conditions" in config)
  )
    return {};
  const conditions = list(config.conditions ?? config.condition);
  const readings = new Map<string, number>();
  const conflicts = new Set<string>();

  for (const { path, numericState, failed } of steps) {
    if (failed || numericState === undefined || !Number.isFinite(numericState))
      continue;
    const match = /^condition\/(0|[1-9]\d*)\/entity_id\/(0|[1-9]\d*)$/.exec(
      path,
    );
    if (!match) continue;
    const condition = conditions[Number(match[1])];
    // The trace stores the number after any attribute lookup or conversion.
    if (
      !mapping(condition) ||
      condition.condition !== "numeric_state" ||
      "attribute" in condition ||
      "value_template" in condition ||
      condition.enabled === false
    )
      continue;
    const ids = list(condition.entity_id);
    if (!ids.every((id) => typeof id === "string" && entityId.test(id)))
      continue;
    const id = ids[Number(match[2])];
    if (!id) continue;
    if (readings.has(id) && readings.get(id) !== numericState)
      conflicts.add(id);
    readings.set(id, numericState);
  }

  return Object.fromEntries(
    [...readings]
      .filter(([id]) => !conflicts.has(id))
      .map(([id, value]) => [id, String(value)]),
  );
}
