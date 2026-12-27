import { isMap, isScalar, isSeq, type YAMLMap } from "yaml";

import type { DocumentKind } from "../drafts/draft.ts";
import type { Scope } from "../home/platform-data.ts";

export type Section =
  | "root"
  | "step"
  | "branch"
  | "repeat"
  | "trigger"
  | "condition"
  | "field"
  | "selector"
  | "settings";
type Slot = [Section, YAMLMap, string?];

// Home Assistant takes a single row without its list as well.
export function* rows(section: unknown): Generator<YAMLMap, undefined> {
  if (isMap(section)) yield section;
  if (isSeq(section)) {
    for (const row of section.items) if (isMap(row)) yield row;
  }
}

// Only descend into actual sequences. Variables and service data may also
// contain mappings with keys like "action", "target" or "sequence".
export function* steps(section: unknown): Generator<YAMLMap> {
  for (const row of rows(section)) {
    yield row;
    for (const key of ["then", "else", "default", "sequence"])
      yield* steps(row.get(key, true));
    // A parallel branch can itself be a list of actions.
    const parallel = row.get("parallel", true);
    if (isSeq(parallel)) {
      for (const branch of parallel.items) yield* steps(branch);
    } else yield* steps(parallel);
    for (const key of ["repeat", "choose"]) {
      for (const branch of rows(row.get(key, true)))
        yield* steps(branch.get("sequence", true));
    }
  }
}

export function* actionSteps(root: YAMLMap) {
  if (root.has("sequence")) {
    if (!root.has("actions") && !root.has("action"))
      yield* steps(root.get("sequence", true));
    return;
  }
  yield* steps(root.get("actions", true) ?? root.get("action", true));
}

export function actionName(step: YAMLMap) {
  const name = step.get("action") ?? step.get("service");
  if (typeof name === "string" && /^[a-z0-9_]+\.[a-z0-9_]+$/.test(name))
    return name;
}

// A new row has no platform name yet, so follow the slots accepting rows.
export function* triggerSlots(value: unknown): Generator<Slot> {
  for (const row of rows(value)) {
    yield ["trigger", row];
    if (row.items.length === 1) yield* triggerSlots(row.get("triggers", true));
  }
}

function* conditions(value: unknown): Generator<Slot> {
  for (const row of rows(value)) {
    yield ["condition", row];
    if (["and", "or", "not"].includes(String(row.get("condition"))))
      yield* conditions(row.get("conditions", true));
    else if (!row.has("condition"))
      for (const key of ["and", "or", "not"])
        yield* conditions(row.get(key, true));
  }
}

export function* automationSlots(
  root: YAMLMap,
  kind: DocumentKind,
): Generator<Slot> {
  yield ["root", root];
  if (kind === "automation") {
    yield* triggerSlots(
      root.get("triggers", true) ?? root.get("trigger", true),
    );
    yield* conditions(
      root.get("conditions", true) ?? root.get("condition", true),
    );
  }
  if (kind === "script") {
    const fields = root.get("fields", true);
    if (isMap(fields))
      for (const { value } of fields.items) {
        if (!isMap(value)) continue;
        yield ["field", value];
        const selector = value.get("selector", true);
        if (!isMap(selector)) continue;
        yield ["selector", selector];
        for (const { key, value: settings } of selector.items) {
          if (isScalar(key) && typeof key.value === "string" && isMap(settings))
            yield ["settings", settings, key.value];
        }
      }
  }
  if (root.has("sequence") !== (kind === "script")) return;
  for (const step of actionSteps(root)) {
    yield ["step", step];
    if (["condition", "and", "or", "not"].some((key) => step.has(key)))
      yield* conditions(step);
    yield* conditions(step.get("if", true));
    yield* triggerSlots(step.get("wait_for_trigger", true));
    for (const branch of rows(step.get("choose", true))) {
      yield ["branch", branch];
      yield* conditions(branch.get("conditions", true));
    }
    const repeat = step.get("repeat", true);
    if (isMap(repeat)) {
      yield ["repeat", repeat];
      yield* conditions(repeat.get("while", true));
      yield* conditions(repeat.get("until", true));
    }
  }
}

export type PlatformRow = { scope: Scope; platform: string; row: YAMLMap };
function isPlatform(value: unknown): value is string {
  return (
    typeof value === "string" && /^[a-z0-9_]+(?:\.[a-z0-9_]+)*$/.test(value)
  );
}

export function* platformRows(root: YAMLMap): Generator<PlatformRow> {
  if (root.has("use_blueprint")) return;
  const kind = root.has("sequence") ? "script" : "automation";
  for (const [scope, row] of automationSlots(root, kind)) {
    if (scope !== "trigger" && scope !== "condition") continue;
    const platform =
      row.get(scope) ?? (scope === "trigger" ? row.get("platform") : undefined);
    if (isPlatform(platform)) yield { scope, platform, row };
  }
}
