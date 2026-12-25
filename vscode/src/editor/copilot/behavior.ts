import { isMap, isScalar, isSeq, type YAMLMap } from "yaml";

import { automationSlots } from "../automations/automation-rows.ts";
import {
  automations,
  explicit,
  field,
  mode,
  type Source,
} from "../automations/written-automations.ts";
import {
  maxScenarioSeconds,
  noAutomation,
  projectScenario,
  scenarioModel,
  unavailable,
} from "../simulation/model.ts";

// Only the signature comparison stays local. Never emit field names from the
// input, IDs, numeric thresholds, action payloads or template expressions.
// What a note of a trigger, condition or step says changes nothing it does.
function signature(value: unknown, rows: Set<YAMLMap>): unknown {
  if (isScalar(value))
    return ["scalar", typeof value.value, String(value.value)];
  if (isSeq(value))
    return ["list", value.items.map((item) => signature(item, rows))];
  if (isMap(value))
    return [
      "map",
      value.items
        .filter(
          ({ key }) =>
            !(rows.has(value) && isScalar(key) && key.value === "note"),
        )
        .map(({ key, value }) => [
          signature(key, rows),
          signature(value, rows),
        ]),
    ];
  return null;
}

function facts(row: YAMLMap) {
  const groups = {
    triggers: [] as unknown[],
    conditions: [] as unknown[],
    actions: [] as unknown[],
    timing: [] as unknown[],
    thresholds: [] as unknown[],
    targets: [] as unknown[],
    variables: [] as unknown[],
    limits: [] as unknown[],
  };
  const slots = [...automationSlots(row, "automation")];
  const rows = new Set(slots.map(([, map]) => map));
  for (const key of ["trigger", "condition", "action"] as const) {
    const value = field(row, key);
    if (value)
      groups[`${key}s`] = (isSeq(value) ? value.items : [value]).map((item) =>
        signature(item, rows),
      );
  }
  const collect = (group: unknown[], map: YAMLMap, keys: string[]) => {
    for (const key of keys)
      if (map.has(key)) group.push([key, signature(map.get(key, true), rows)]);
  };
  collect(groups.variables, row, ["variables", "trigger_variables"]);
  collect(groups.limits, row, ["max", "initial_state"]);
  for (const [scope, map] of slots) {
    if (scope === "trigger" || scope === "condition") {
      collect(groups.thresholds, map, ["above", "below"]);
      collect(groups.timing, map, ["for"]);
    }
    if (scope === "step") {
      collect(groups.timing, map, ["delay", "timeout", "continue_on_timeout"]);
      collect(groups.targets, map, ["target", "entity_id"]);
    }
  }
  return groups;
}

type Change = {
  kind: keyof ReturnType<typeof facts> | "id" | "mode";
  before: number | string;
  after: number | string;
};

export function behaviorDiff(
  before: Source,
  after: Source,
  offset = 0,
  domain?: string,
) {
  const previous = automations(before, domain);
  const old = previous.find((s) => offset >= s.start && offset <= s.end)?.row;
  if (!old || !explicit(old)) return noAutomation;
  const proposed = automations(after, domain);
  const id = old.get("id");
  let next: YAMLMap | undefined;
  if (previous.length === 1 && proposed.length === 1) next = proposed[0].row;
  else if (
    (typeof id === "string" || typeof id === "number") &&
    String(id).trim() &&
    previous.filter((s) => s.row.get("id") === id).length === 1
  ) {
    const matches = proposed.filter((s) => s.row.get("id") === id);
    if (matches.length === 1) next = matches[0].row;
  }
  if (!next || !explicit(next))
    return unavailable(
      "Cannot match a single proposed automation. Preserve a unique ID in multi-automation files.",
    );
  const changes: Change[] = [];
  if (old.get("id") !== next.get("id"))
    changes.push({
      kind: "id",
      before: old.has("id") ? "present" : "absent",
      after: next.has("id") ? "present" : "absent",
    });
  if (
    mode(old) !== mode(next) ||
    (mode(old) === "unknown" && old.get("mode") !== next.get("mode"))
  )
    changes.push({ kind: "mode", before: mode(old), after: mode(next) });
  const a = facts(old),
    b = facts(next);
  for (const kind of Object.keys(a) as (keyof typeof a)[]) {
    if (JSON.stringify(a[kind]) !== JSON.stringify(b[kind]))
      changes.push({ kind, before: a[kind].length, after: b[kind].length });
  }
  return {
    status: "ok" as const,
    scope:
      "Structural comparison of one automation. Equal counts can hide modified or reordered items. No live checks, template evaluation or proof of equivalent behavior.",
    changes,
  };
}

export function automationScenario(
  text: string,
  offset: number,
  input: unknown,
  domain?: string,
) {
  if (
    !input ||
    typeof input !== "object" ||
    !("event" in input) ||
    Object.keys(input).some((k) => k !== "event" && k !== "elapsedSeconds")
  )
    return unavailable("Choose a scenario event.");
  const { event } = input;
  const elapsed = "elapsedSeconds" in input ? input.elapsedSeconds : undefined;
  if (
    (event !== "restart" && event !== "reload" && event !== "retrigger") ||
    (elapsed !== undefined &&
      (typeof elapsed !== "number" ||
        !Number.isInteger(elapsed) ||
        elapsed < 0 ||
        elapsed > maxScenarioSeconds))
  )
    return unavailable(
      "Choose restart, reload or retrigger and optionally 0 to 604800 elapsed seconds.",
    );
  const model = scenarioModel(text, offset, domain);
  return model.status === "ok" ? projectScenario(model, event, elapsed) : model;
}
