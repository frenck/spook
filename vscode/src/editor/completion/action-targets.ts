import { isMap, isScalar, isSeq, type Scalar, type YAMLMap } from "yaml";

import { actionName, actionSteps } from "../automations/automation-rows.ts";
import { dashboardCalls } from "../dashboards/dashboard-calls.ts";
import { parseTargetDocument } from "../explore/targets/target-explanation.ts";
import { targetFields } from "../targets/target-position.ts";
import { validTargetId } from "../targets/target-references.ts";

export function* actionCalls(root: YAMLMap) {
  if (root.has("views")) {
    if (root.has("action") || root.has("actions") || root.has("sequence"))
      return;
    yield* dashboardCalls(root);
    return;
  }
  for (const row of actionSteps(root)) {
    if (row.has("action") === row.has("service") || row.has("service_data"))
      continue;
    yield { row, name: actionName(row), data: row.get("data", true) };
  }
}

function contains(node: unknown, offset: number): boolean {
  if (isSeq(node)) return node.items.some((item) => contains(item, offset));
  return !!(
    isScalar(node) &&
    node.range &&
    node.range[0] <= offset &&
    offset < node.range[1]
  );
}

export function targetEntities(row: YAMLMap, data?: YAMLMap): Scalar<string>[] {
  // A dynamic key could add or replace a target at runtime.
  for (const map of [row, data]) {
    if (
      map?.items.some(
        ({ key }) =>
          !isScalar(key) ||
          typeof key.value !== "string" ||
          /\{[{%#]|\[\[\[/.test(key.value),
      )
    )
      return [];
  }
  if (
    row.has("service_template") ||
    row.has("data_template") ||
    row.has("exclude") ||
    data?.has("exclude") ||
    targetFields.some(
      (field) => row.has(field) || (field !== "entity_id" && data?.has(field)),
    )
  )
    return [];
  const target = row.get("target", true);
  if (
    row.has("target") &&
    (!isMap(target) || target.items.length !== 1 || data?.has("entity_id"))
  )
    return [];
  const values = (isMap(target) ? target : data)?.get("entity_id", true);
  const ids: Scalar<string>[] = [];
  for (const item of isSeq(values) ? values.items : [values]) {
    if (
      !isScalar<string>(item) ||
      typeof item.value !== "string" ||
      item.type === "BLOCK_LITERAL" ||
      item.type === "BLOCK_FOLDED" ||
      !validTargetId("entity", item.value)
    )
      return [];
    ids.push(item);
  }
  return ids;
}

// Give an empty field or option a source range. Keep existing keys intact
// so editing an entity_id or an indirect target cannot hide ambiguity.
function completionDocument(text: string, offset: number, key: boolean) {
  const before = text.slice(0, offset);
  const after = text.slice(offset);
  if (key) {
    if (/^[\w-]*[ \t]*:/.test(after)) return parseTargetDocument(text);
    return parseTargetDocument(
      before + "_field: " + after.replace(/^[\w-]*/, ""),
    );
  }
  // Complete an unfinished quoted token at the end of the line.
  const quote = /^[ \t]*(?:\r?\n|$)/.test(after)
    ? /:[ \t]+(["'])[\w.-]*$/.exec(before)?.[1]
    : undefined;
  return parseTargetDocument(before + "x" + (quote ?? "") + after);
}

export function actionTargets(
  text: string,
  offset: number,
  action: string,
  key = false,
): string[] {
  if (offset < 0 || offset > text.length) return [];
  const root = completionDocument(text, offset, key);
  if (!root) return [];
  for (const { row, name, data } of actionCalls(root)) {
    if (name !== action || !isMap(data)) continue;
    if (
      data.items.some(
        ({ key: field, value }) =>
          isScalar(field) &&
          field.value !== "entity_id" &&
          (key
            ? field.range &&
              field.range[0] <= offset &&
              offset <= field.range[1]
            : contains(value, offset)),
      )
    )
      return [...new Set(targetEntities(row, data).map((node) => node.value))];
  }
  return [];
}
