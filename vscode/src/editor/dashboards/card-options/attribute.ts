import { isScalar } from "yaml";

import { typedCards } from "../card-field-position.ts";
import { probeOption } from "./probe.ts";

const attributes = new Map([
  ["entity", "attribute"],
  ["gauge", "attribute"],
  ["weather-forecast", "secondary_info_attribute"],
  ["tile", "state_content"],
]);
const keys = new Set(attributes.values());

export function attributePosition(text: string, offset: number) {
  if (!text.includes("attribute") && !text.includes("state_content")) return;
  const match = probeOption(text, offset, keys, typedCards);
  if (!match?.type) return;
  const { map, type, field, start, end, quote, closed, space, list } = match;
  if (attributes.get(type) !== field || (list && type !== "tile")) return;
  const entity = map.get("entity", true);
  if (
    !isScalar(entity) ||
    entity.tag ||
    entity.anchor ||
    typeof entity.value !== "string" ||
    !/^[a-z0-9_]+\.[a-z0-9_]+$/.test(entity.value)
  )
    return;
  const existing: string[] = [];
  for (const item of list ?? []) {
    if (
      !isScalar(item) ||
      item.tag ||
      item.anchor ||
      typeof item.value !== "string" ||
      /[\p{Cc}\p{Cf}]|\{[{%#]|\[\[\[/u.test(item.value)
    )
      return;
    existing.push(item.value);
  }
  return {
    type,
    field,
    entity: entity.value,
    start,
    end,
    quote,
    prefix: space,
    suffix: closed ? "" : quote,
    existing,
  };
}
