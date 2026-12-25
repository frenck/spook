import { isMap, isScalar, isSeq, type YAMLMap } from "yaml";
import { rows } from "../../automations/automation-rows.ts";
import { cardSlots } from "../card-position.ts";
import { cardTypes } from "../card-types.ts";
import { filterFields, rowFields } from "./fields.ts";

export type RowSlot = {
  map: YAMLMap;
  kind: string;
  card?: string;
  fields: Record<string, string>;
};

function typeOf(row: YAMLMap) {
  const type = row.get("type");
  return typeof type === "string" ? type : undefined;
}

// Lists where an entry is either an ID or a mapping with settings.
export function* rowSlots(
  root: YAMLMap,
  safe: ReadonlySet<YAMLMap>,
): Generator<RowSlot> {
  function* entries(node: unknown) {
    if (!isSeq(node)) return;
    for (const item of node.items) {
      if (!isMap(item) || !safe.has(item)) continue;

      // In [light.hall, name: x] the pair has no braces, so it cannot take
      // a second key.
      const first = item.items[0]?.key;
      if (node.flow && isScalar(first) && first.range?.[0] === item.range?.[0])
        continue;
      yield item;
    }
  }

  function* listed(
    node: unknown,
    kind: string,
    card?: string,
    filtered = false,
  ): Generator<RowSlot> {
    for (const map of entries(node)) {
      const type = typeOf(map);
      const fields = (filtered ? filterFields : rowFields)(kind, type);
      if (Object.keys(fields).length) yield { map, kind, card, fields };

      if (kind === "entities" && type === "buttons")
        yield* listed(map.get("entities", true), "buttons", card);
      if (kind === "badges" && type === "entity-filter")
        yield* listed(map.get("entities", true), "badge-filter", card);
    }
  }

  for (const view of rows(root.get("views", true)))
    if (safe.has(view)) yield* listed(view.get("badges", true), "badges");

  for (const card of cardSlots(root, safe)) {
    const type = typeOf(card);
    if (!type || !Object.hasOwn(cardTypes, type)) continue;
    if (type === "heading") {
      yield* listed(card.get("badges", true), type, type);
      continue;
    }

    const entities = card.get("entities", true);
    if (type === "entity-filter") {
      const child = card.get("card", true);
      const shown = (isMap(child) && typeOf(child)) || "entities";
      yield* listed(entities, shown, type, true);
    } else yield* listed(entities, type, type);
    if (type === "map")
      yield* listed(
        card.get("geo_location_sources", true),
        "geo_location_sources",
        type,
      );
  }
}
