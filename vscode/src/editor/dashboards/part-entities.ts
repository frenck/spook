import { isMap, isScalar, isSeq, type YAMLMap } from "yaml";

import { rows } from "../automations/automation-rows.ts";
import { validTargetId } from "../targets/target-references.ts";
import type { TargetKind } from "../targets/target-registry.ts";
import { textRange } from "../yaml/text-range.ts";
import { cardTargets } from "./card-targets.ts";
import { dashboardCalls } from "./dashboard-calls.ts";
import { dashboardActions } from "./dashboard-position.ts";
import { dashboardCards } from "./layout.ts";
import { referenceSource } from "./reference-source.ts";
import { visibilityRows } from "./visibility/rows.ts";

type Reference = {
  kind: TargetKind;
  value: string;
  start: number;
  end: number;
};

export function partEntities(
  text: string,
  source = referenceSource(text),
): Reference[] {
  if (!source) return [];
  const { root, safe } = source;
  const result: Reference[] = [];
  function read(kind: TargetKind, node: unknown) {
    if (isSeq(node) && (node.tag || node.anchor)) return;
    for (const item of isSeq(node) ? node.items : [node]) {
      if (
        !isScalar(item) ||
        item.tag ||
        item.anchor ||
        typeof item.value !== "string" ||
        !validTargetId(kind, item.value)
      )
        continue;
      const range = textRange(text, item);
      if (range) result.push({ kind, value: item.value, ...range });
    }
  }

  function ids(row: YAMLMap) {
    for (const kind of ["entity", "area", "device", "floor", "label"] as const)
      read(kind, row.get(kind + "_id", true));
  }
  function target(row: YAMLMap) {
    const block = row.get("target", true);
    if (!isMap(block) || !safe.has(block)) return;
    ids(block);
    const exclude = block.get("exclude", true);
    if (isMap(exclude) && safe.has(exclude)) ids(exclude);
  }

  for (const row of visibilityRows(root, safe)) {
    const type = row.get("condition");
    if (type === "location") target(row);
    else if (
      type === "state" ||
      type === "numeric_state" ||
      (!row.has("condition") && (row.has("state") || row.has("state_not")))
    ) {
      if (row.has("entity") && row.has("entity_id")) continue;
      read("entity", row.get("entity", true) ?? row.get("entity_id", true));
      if (type === "numeric_state") {
        read("entity", row.get("above", true));
        read("entity", row.get("below", true));
      }
    }
  }

  for (const view of rows(root.get("views", true))) {
    if (safe.has(view)) read("entity", view.get("badges", true));
  }
  cardTargets(root, safe, read);
  for (const card of dashboardCards(root, true)) {
    if (!safe.has(card)) continue;
    for (const key of ["entity", "entities", "badges"])
      read("entity", card.get(key, true));
    if (card.get("type") !== "markdown") ids(card);
    if (card.get("type") === "area") read("area", card.get("area", true));
  }
  for (const row of dashboardActions(root, true)) {
    if (safe.has(row) && row.get("action") === "more-info")
      read("entity", row.get("entity", true));
  }
  for (const { row, data } of dashboardCalls(root)) {
    if (!safe.has(row)) continue;
    target(row);
    if (isMap(data) && safe.has(data))
      read("entity", data.get("entity_id", true));
  }
  return result.sort((a, b) => a.start - b.start);
}
