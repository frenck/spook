import { isMap, isScalar, isSeq, type YAMLMap } from "yaml";
import {
  actionName,
  actionSteps,
  at,
  positionAt,
} from "../completion/action-position.ts";
import { platformRows } from "../automations/automation-rows.ts";

export const targetFields = [
  "entity_id",
  "device_id",
  "area_id",
  "floor_id",
  "label_id",
] as const;

type Owner = {
  scope: "action" | "trigger" | "condition" | "dashboard";
  name: string;
};
export type TargetContext = Owner & {
  existing: string[];
  exclude: boolean;
} & (
    { kind: "field" } | { kind: "option"; field: (typeof targetFields)[number] }
  );

function siblings(items: unknown[], offset: number) {
  return items.flatMap((item) =>
    isScalar(item) && typeof item.value === "string" && !at(item, offset)
      ? [item.value]
      : [],
  );
}

export function inTarget(
  row: YAMLMap,
  owner: Owner,
  offset: number,
): TargetContext | undefined {
  const target = row.get("target", true);
  if (
    !isMap(target) ||
    !target.range ||
    offset < target.range[0] ||
    offset >= target.range[1]
  )
    return;
  for (const exclude of [false, true]) {
    const block = exclude ? target.get("exclude", true) : target;
    if (!isMap(block)) continue;
    if (block.items.some(({ key }) => at(key, offset))) {
      return {
        ...owner,
        kind: "field",
        exclude,
        existing: siblings(
          block.items.map(({ key }) => key),
          offset,
        ),
      };
    }
    for (const field of targetFields) {
      const value = block.get(field, true);
      if (at(value, offset)) {
        return {
          ...owner,
          kind: "option",
          field,
          exclude,
          existing: isSeq(value) ? siblings(value.items, offset) : [],
        };
      }
    }
  }
}

export function targetContext(
  root: YAMLMap,
  offset: number,
): TargetContext | undefined {
  if (root.has("use_blueprint")) return;
  for (const row of actionSteps(root)) {
    const name = actionName(row);
    if (!name) continue;
    const context = inTarget(row, { scope: "action", name }, offset);
    if (context) return context;
  }
  for (const { row, scope, platform } of platformRows(root)) {
    if (!platform.includes(".")) continue;
    const context = inTarget(row, { scope, name: platform }, offset);
    if (context) return context;
  }
}

export function targetPosition(text: string, offset: number) {
  return positionAt(text, offset, targetContext);
}
