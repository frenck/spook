import { isMap, isScalar, isSeq, parseDocument, type YAMLMap } from "yaml";
import { deviceContext } from "./platform-device.ts";
import { actionContext, at, positionAt } from "./action-position.ts";

import {
  platformRows,
  type PlatformRow,
} from "../automations/automation-rows.ts";
import {
  triggerDefinitions,
  type TriggerId,
} from "../automations/trigger-ids.ts";
import type { Scope } from "../home/platform-data.ts";
import { targetContext } from "../targets/target-position.ts";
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
      device?: ReturnType<typeof deviceContext>;
      triggerIds?: TriggerId[];
    }
);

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

function context(root: YAMLMap, offset: number, text: string) {
  for (const entry of platformRows(root)) {
    const result =
      inRow(entry, offset) ??
      inRow(entry, offset, "options") ??
      inRow(entry, offset, "target");
    if (!result) continue;
    if (
      result.kind === "option" &&
      result.platform === "device" &&
      !result.section &&
      (result.field === "type" || result.field === "subtype") &&
      !parseDocument(text, {
        stringKeys: true,
        prettyErrors: false,
        logLevel: "error",
      }).errors.length
    ) {
      const device = deviceContext(root, entry.row, result.field);
      if (device) result.device = device;
    }
    if (
      result.kind === "option" &&
      result.scope === "condition" &&
      result.platform === "trigger" &&
      result.field === "id"
    ) {
      const values = entry.row.get("id", true);
      const used = new Set(
        isSeq(values)
          ? values.items.flatMap((item) =>
              isScalar(item) && !at(item, offset) ? [String(item.value)] : [],
            )
          : [],
      );
      result.triggerIds = triggerDefinitions(root).filter(
        (entry) => !used.has(entry.id),
      );
    }
    return result;
  }
}

export function platformPosition(text: string, cursor: number) {
  return positionAt(text, cursor, (root, offset) =>
    context(root, offset, text),
  );
}

export function automationPosition(
  text: string,
  cursor: number,
  original?: ReturnType<typeof parseDocument>,
) {
  return positionAt(
    text,
    cursor,
    (root, offset) =>
      targetContext(root, offset) ??
      context(root, offset, text) ??
      actionContext(root, offset),
    original,
  );
}
