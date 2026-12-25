import { isMap, type YAMLMap } from "yaml";

import { rows } from "../automations/automation-rows.ts";

// Only follow layout slots. A custom card's other settings and action
// payloads can contain arbitrary mappings with the same keys.
// Strategy payloads never describe a static layout, even for simple values.
export function opaque(node: YAMLMap, builtIn = true) {
  const type = node.get("type");
  return (
    node.has("strategy") ||
    (builtIn && typeof type === "string" && type.startsWith("custom:"))
  );
}

function* cards(node: unknown, builtIn: boolean): Generator<YAMLMap> {
  for (const card of rows(node)) {
    if (opaque(card, builtIn)) continue;
    yield card;
    for (const key of ["cards", "card", "entities", "badges", "elements"])
      yield* cards(card.get(key, true), builtIn);
  }
}

export function* dashboardCards(root: YAMLMap, builtIn = false) {
  if (root.has("strategy")) return;
  for (const view of rows(root.get("views", true))) {
    if (opaque(view, builtIn)) continue;
    const header = view.get("header", true);
    if (isMap(header) && !opaque(header, builtIn))
      yield* cards(header.get("card", true), builtIn);
    yield* cards(view.get("badges", true), builtIn);
    yield* cards(view.get("cards", true), builtIn);
    for (const container of [view, view.get("sidebar", true)]) {
      if (!isMap(container) || opaque(container, builtIn)) continue;
      for (const section of rows(container.get("sections", true))) {
        if (opaque(section, builtIn)) continue;
        yield* cards(section.get("cards", true), builtIn);
      }
    }
  }
}
