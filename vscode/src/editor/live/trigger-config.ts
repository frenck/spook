import type { YAMLMap } from "yaml";

import { t } from "../../i18n.ts";
import { mapping } from "../../protocol/values.ts";
import { scheduleTrigger } from "./schedule-trigger.ts";
import {
  duration,
  entity,
  literal,
  scalar,
  stateTarget,
  thresholds,
  values,
} from "./state-config.ts";

const filters = ["from", "not_from", "to", "not_to"];

// Listening triggers otherwise differ only by their line numbers in the picker.
export function stateTriggerRule(config: unknown) {
  if (!mapping(config)) return;
  const { trigger, entity_id } = config;
  if (trigger !== "state" && trigger !== "numeric_state") return;
  const ids = Array.isArray(entity_id) ? entity_id : [entity_id];
  if (
    !ids.length ||
    !ids.every((id) => typeof id === "string" && entity.test(id))
  )
    return;
  const targets = ids.join(", ");
  return trigger === "state"
    ? t("State trigger for {0}.", targets)
    : t("Numeric state trigger for {0}.", targets);
}

export function triggerConfig(
  row: YAMLMap,
): Record<string, unknown> | undefined {
  const key = row.has("trigger") ? "trigger" : "platform";
  const trigger = scalar(row.get(key, true));
  if (trigger !== "state" && trigger !== "numeric_state")
    return scheduleTrigger(row);
  const fields = trigger === "state" ? filters : ["above", "below"];
  const target = stateTarget(row, [key, "id", "for", ...fields]);
  if (!target) return;
  if (row.has("id")) {
    const id = scalar(row.get("id", true));
    if (!literal(id) && !Number.isFinite(id)) return;
  }
  const result: Record<string, unknown> = { trigger, ...target };
  if (row.has("for")) {
    const period = duration(row.get("for", true));
    if (period === undefined) return;
    result.for = period;
  }

  if (trigger === "numeric_state") {
    const limits = thresholds(row);
    if (!limits) return;
    const { above, below } = limits;
    if (typeof above === "number" && typeof below === "number" && above > below)
      return;
    return { ...result, ...limits };
  }

  if (
    (row.has("from") && row.has("not_from")) ||
    (row.has("to") && row.has("not_to"))
  )
    return;
  for (const field of filters) {
    if (!row.has(field)) continue;
    const node = row.get(field, true);
    // An explicit null matches any state change but skips attribute-only changes.
    if (scalar(node) === null) {
      result[field] = null;
      continue;
    }
    const match = values(
      node,
      (value) =>
        literal(value) ||
        (row.has("attribute") &&
          (typeof value === "boolean" || Number.isFinite(value))),
    );
    if (match === undefined) return;
    result[field] = match;
  }
  return result;
}
