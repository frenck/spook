import { isMap, isSeq, type YAMLMap } from "yaml";

import { rows } from "../../automations/automation-rows.ts";
import { dashboardCards } from "../layout.ts";
import { safeMaps } from "../reference-source.ts";

// Visibility uses dashboard conditions, not automation conditions. Include
// the group itself so its keys are available for completion and hover.
export function* visibilityRows(
  root: YAMLMap,
  safe: ReadonlySet<YAMLMap> = safeMaps(root),
): Generator<YAMLMap> {
  function* conditions(node: unknown): Generator<YAMLMap> {
    if (!isSeq(node)) return;
    for (const row of rows(node)) {
      if (!safe.has(row)) continue;
      yield row;
      const type = row.get("condition");
      if (type === "and" || type === "or" || type === "not")
        yield* conditions(row.get("conditions", true));
    }
  }

  for (const card of dashboardCards(root, true)) {
    if (!safe.has(card)) continue;
    yield* conditions(card.get("visibility", true));
    if (card.get("type") === "conditional")
      yield* conditions(card.get("conditions", true));
  }
  for (const view of rows(root.get("views", true))) {
    for (const container of [view, view.get("sidebar", true)]) {
      if (!isMap(container) || !safe.has(container)) continue;
      for (const section of rows(container.get("sections", true))) {
        if (
          !safe.has(section) ||
          (section.has("type") && section.get("type") !== "grid")
        )
          continue;
        yield* conditions(section.get("visibility", true));
      }
    }
  }
}
