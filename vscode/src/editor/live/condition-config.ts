import type { YAMLMap } from "yaml";

import { scheduleCondition } from "./schedule-condition.ts";
import {
  duration,
  entity,
  literal,
  scalar,
  stateTarget,
  thresholds,
  values,
} from "./state-config.ts";

const helper = /^input_(?:select|text|number|boolean|datetime)\./;

export function conditionConfig(
  row: YAMLMap,
): Record<string, unknown> | undefined {
  const condition = scalar(row.get("condition", true));
  if (condition !== "state" && condition !== "numeric_state")
    return scheduleCondition(row);
  const fields =
    condition === "state" ? ["state", "match", "for"] : ["above", "below"];
  const target = stateTarget(row, ["condition", ...fields]);
  if (!target) return;
  const result: Record<string, unknown> = { condition, ...target };
  if (condition === "numeric_state") {
    const limits = thresholds(row);
    return limits && { ...result, ...limits };
  }

  if (row.has("match")) {
    const match = scalar(row.get("match", true));
    if (match !== "any" && match !== "all") return;
    result.match = match;
  }
  // Home Assistant measures 'for' from last_changed. That clock cannot
  // represent an attribute change or a change to a referenced helper.
  if (row.has("for")) {
    const period = duration(row.get("for", true));
    if (period === undefined || row.has("attribute")) return;
    result.for = period;
  }
  const state = values(row.get("state", true), (value) =>
    literal(value)
      ? !row.has("for") || !helper.test(value) || !entity.test(value)
      : row.has("attribute") &&
        (typeof value === "boolean" || Number.isFinite(value)),
  );
  if (state !== undefined) return { ...result, state };
}
