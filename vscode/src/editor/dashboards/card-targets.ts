import { isMap, isScalar, isSeq, type YAMLMap } from "yaml";

import type { TargetKind } from "../targets/target-registry.ts";
import { cardSlots } from "./card-position.ts";
import { pictureFields } from "./picture-fields.ts";

// These options only belong to cards, never badges, entity rows or elements.
export function cardTargets(
  root: YAMLMap,
  safe: ReadonlySet<YAMLMap>,
  read: (kind: TargetKind, node: unknown) => void,
) {
  function ids(kind: TargetKind, node: unknown) {
    if (isSeq(node) && (node.anchor || node.tag)) return;
    for (const item of isSeq(node) ? node.items : [node]) {
      if (isScalar(item) && !item.tag && !item.anchor) read(kind, item);
    }
  }

  for (const card of cardSlots(root, safe)) {
    const type = card.get("type");
    if (type === "logbook") {
      const target = card.get("target", true);
      if (!isMap(target) || !safe.has(target)) continue;
      for (const kind of [
        "entity",
        "device",
        "area",
        "floor",
        "label",
      ] as const)
        ids(kind, target.get(kind + "_id", true));
    } else if (type === "markdown") {
      ids("entity", card.get("entity_id", true));
    } else if (type === "area") {
      const excluded = card.get("exclude_entities", true);
      if (isSeq(excluded)) ids("entity", excluded);
    } else {
      for (const field of pictureFields(type)) {
        const value = card.get(field, true);
        if (isScalar(value)) ids("entity", value);
      }
    }
  }
}
