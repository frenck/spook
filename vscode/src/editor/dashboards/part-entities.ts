import { isMap, isScalar, isSeq, type YAMLMap } from "yaml";
import { referenceSource } from "./reference-source.ts";
import { rows } from "../completion/action-position.ts";
import { validTargetId } from "../targets/target-references.ts";
import type { TargetKind } from "../targets/target-registry.ts";
import { dashboardCalls } from "./dashboard-calls.ts";
import { dashboardActions, dashboardCards } from "./dashboard-position.ts";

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
        !item.range ||
        item.tag ||
        item.anchor ||
        typeof item.value !== "string" ||
        !validTargetId(kind, item.value)
      )
        continue;
      const quote =
        item.type === "QUOTE_SINGLE" || item.type === "QUOTE_DOUBLE" ? 1 : 0;
      const start = item.range[0] + quote;
      const end = item.range[1] - quote;
      if (text.slice(start, end) === item.value)
        result.push({ kind, value: item.value, start, end });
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
  function visibility(value: unknown) {
    for (const row of rows(value)) {
      if (!safe.has(row)) continue;
      const type = row.get("condition");
      if (type === "and" || type === "or" || type === "not")
        visibility(row.get("conditions", true));
      else if (type === "location") target(row);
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
  }

  for (const view of rows(root.get("views", true))) {
    if (!safe.has(view)) continue;
    read("entity", view.get("badges", true));
    for (const container of [view, view.get("sidebar", true)]) {
      if (!isMap(container) || !safe.has(container)) continue;
      for (const section of rows(container.get("sections", true)))
        if (safe.has(section)) visibility(section.get("visibility", true));
    }
  }
  for (const card of dashboardCards(root, true)) {
    if (!safe.has(card)) continue;
    for (const key of ["entity", "entities", "badges"])
      read("entity", card.get(key, true));
    ids(card);
    if (card.get("type") === "area") read("area", card.get("area", true));
    visibility(card.get("visibility", true));
    if (card.get("type") === "conditional")
      visibility(card.get("conditions", true));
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
