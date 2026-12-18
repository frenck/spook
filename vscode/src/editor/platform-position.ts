import { isMap, isScalar, isSeq, type YAMLMap } from "yaml";
import { actionContext, at, positionAt } from "./action-position.ts";

import { automationSlots, triggerSlots } from "./automation-rows.ts";
import type { Scope } from "./platform-data.ts";
type PlatformRow = { scope: Scope; platform: string; row: YAMLMap };
type Section = "options" | "target";
export type PlatformContext = {
  scope: Scope;
  platform: string;
  existing: string[];
  section?: Section;
} & (
  | { kind: "platform" | "field" }
  | {
      kind: "option";
      field: string;
      entityIds?: string[];
      triggerIds?: string[];
    }
);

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

function entities(row: YAMLMap) {
  const target = row.get("target", true);
  const ids =
    row.get("entity_id", true) ??
    (isMap(target) ? target.get("entity_id", true) : undefined);
  const values = isSeq(ids) ? ids.items : [ids];
  return values.flatMap((item) =>
    isScalar(item) &&
    typeof item.value === "string" &&
    /^[a-z0-9_]+\.[a-z0-9_]+$/.test(item.value)
      ? [item.value]
      : [],
  );
}

function inRow(
  { scope, platform, row }: PlatformRow,
  offset: number,
  section?: Section,
): PlatformContext | undefined {
  const block = section ? row.get(section, true) : row;
  if (
    !isMap(block) ||
    !block.range ||
    offset < block.range[0] ||
    offset >= block.range[1]
  )
    return;
  const existing = block.items.flatMap(({ key }) =>
    isScalar(key) && typeof key.value === "string" && !at(key, offset)
      ? [key.value]
      : [],
  );
  for (const { key, value } of block.items) {
    if (!isScalar(key) || typeof key.value !== "string") continue;
    if (
      at(value, offset) &&
      !section &&
      (key.value === scope || (scope === "trigger" && key.value === "platform"))
    )
      return { scope, platform: "", kind: "platform", existing };
    const context = { scope, platform, existing, ...(section && { section }) };
    if (at(key, offset)) return { ...context, kind: "field" };
    if (at(value, offset)) {
      const entityIds = key.value === "entity_id" ? [] : entities(row);
      return {
        ...context,
        kind: "option",
        field: key.value,
        ...(entityIds.length && { entityIds }),
      };
    }
  }
}

function context(root: YAMLMap, offset: number) {
  for (const entry of platformRows(root)) {
    const result =
      inRow(entry, offset) ??
      inRow(entry, offset, "options") ??
      inRow(entry, offset, "target");
    if (!result) continue;
    if (
      result.kind === "option" &&
      result.scope === "condition" &&
      result.platform === "trigger" &&
      result.field === "id"
    ) {
      const ids = new Set<string>();
      for (const [, row] of triggerSlots(
        root.get("triggers", true) ?? root.get("trigger", true),
      )) {
        const id = row.get("id");
        if (typeof id === "string" && id && !/[{}\p{Cc}]/u.test(id))
          ids.add(id);
      }
      result.triggerIds = [...ids];
    }
    return result;
  }
}

export function platformPosition(text: string, cursor: number) {
  return positionAt(text, cursor, context);
}

export function automationPosition(text: string, cursor: number) {
  return positionAt(
    text,
    cursor,
    (root, offset) => context(root, offset) ?? actionContext(root, offset),
  );
}
