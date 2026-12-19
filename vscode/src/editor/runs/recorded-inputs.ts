import { mapping } from "../../protocol/values.ts";
import { safeValue, type RecordedInputs } from "./input-diff.ts";
import { timestamp, type RecordedVisit } from "./trace-data.ts";

// Only use a unique initial visit from the already identity-checked trace.
// Its field values may include defaults or changes made by the first step.
export function recordedInputs(
  trace: unknown,
  domain: "script" | "automation",
  config: Record<string, unknown>,
  first?: RecordedVisit,
): RecordedInputs | undefined {
  if (!first || !mapping(trace) || !mapping(trace.trace)) return;
  const { path, time } = first;
  const trigger = domain === "automation";
  if (trigger ? !/^trigger(?:\/[0-9]+)?$/.test(path) : path !== "sequence/0")
    return;
  const entries = trace.trace[path];
  if (!Array.isArray(entries) || entries.length !== 1) return;
  const [entry] = entries;
  if (
    !mapping(entry) ||
    entry.path !== path ||
    timestamp(entry.timestamp) !== time ||
    !mapping(entry.changed_variables)
  )
    return;
  const variables = entry.changed_variables;
  const data = new Map<string, number | boolean | string>();
  if (trigger) {
    const details = variables.trigger;
    if (!mapping(details)) return;
    for (const field of ["idx", "platform", "entity_id"]) {
      const value = details[field];
      const key = "trigger." + field;
      if (
        (typeof value === "string" || typeof value === "number") &&
        safeValue(key, value)
      )
        data.set(key, value);
    }
    return data;
  }
  if (!mapping(config.fields)) return;
  for (const [name, field] of Object.entries(config.fields)) {
    if (
      !mapping(field) ||
      !mapping(field.selector) ||
      !Object.hasOwn(variables, name)
    )
      continue;
    const value = variables[name];
    const key = "field." + name;
    if (!safeValue(key, value)) continue;
    const selector = field.selector;
    if (Object.keys(selector).length !== 1) continue;
    if (
      (typeof value === "number" && Object.hasOwn(selector, "number")) ||
      (typeof value === "boolean" && Object.hasOwn(selector, "boolean"))
    )
      data.set(key, value);
  }
  return data;
}
