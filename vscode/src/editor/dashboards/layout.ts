import { isMap, type YAMLMap } from "yaml";

import { rows } from "../automations/automation-rows.ts";

// What a card does when it is touched.
export const gestureKeys = [
  "tap_action",
  "hold_action",
  "double_tap_action",
  "icon_tap_action",
  "icon_hold_action",
  "icon_double_tap_action",
];

// Only follow layout slots. A custom card's other settings and action
// payloads can contain arbitrary mappings with the same keys.
// Strategy payloads never describe a static layout, even for simple values.
export function opaque(node: YAMLMap) {
  const type = node.get("type");
  return (
    node.has("strategy") ||
    (typeof type === "string" && type.startsWith("custom:"))
  );
}

function* cards(node: unknown): Generator<YAMLMap> {
  for (const card of rows(node)) {
    if (opaque(card)) continue;
    yield card;
    for (const key of ["cards", "card", "entities", "badges", "elements"])
      yield* cards(card.get(key, true));
  }
}

export function* dashboardCards(root: YAMLMap) {
  if (root.has("strategy")) return;
  for (const view of rows(root.get("views", true))) {
    if (opaque(view)) continue;
    const header = view.get("header", true);
    if (isMap(header) && !opaque(header))
      yield* cards(header.get("card", true));
    yield* cards(view.get("badges", true));
    yield* cards(view.get("cards", true));
    for (const container of [view, view.get("sidebar", true)]) {
      if (!isMap(container) || opaque(container)) continue;
      for (const section of rows(container.get("sections", true))) {
        if (opaque(section)) continue;
        yield* cards(section.get("cards", true));
      }
    }
  }
}
