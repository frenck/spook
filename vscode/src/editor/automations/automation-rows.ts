import type { Scope } from "../home/platform-data.ts";
import { isMap, isScalar, type YAMLMap } from "yaml";
import { actionSteps, rows } from "../completion/action-position.ts";
import type { DocumentKind } from "../drafts/draft.ts";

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
