import { t } from "../../../i18n.ts";
import type { HomeData } from "../../home/home-data.ts";
import type { HoverCard } from "../../hover/hover-card.ts";
import { cardTypes } from "../card-types.ts";
import { attributePosition } from "./attribute.ts";
import { cardChoices } from "./position.ts";

export async function cardAttributes(
  data: HomeData,
  text: string,
  offset: number,
  hover = false,
) {
  const slot = attributePosition(text, offset);
  if (!slot || (hover && (offset < slot.start || offset >= slot.end))) return;
  if (slot.type === "weather-forecast" && !slot.entity.startsWith("weather."))
    return;
  const [entities, registry] = await Promise.all([
    data.entities().catch(() => []),
    slot.type === "tile" && data.supportsTargets
      ? data.targets().catch(() => undefined)
      : undefined,
  ]);
  const entity = entities.find((row) => row.id === slot.entity);
  if (!entity) return;
  const numeric = slot.type === "gauge";
  const names = numeric ? entity.numericAttributeNames : entity.attributeNames;
  const options = new Map<string, string>();
  for (const name of names ?? [])
    options.set(name, numeric ? "Numeric attribute" : "Attribute");
  if (slot.type === "tile") {
    for (const name of cardChoices(slot.type, slot.field) ?? [])
      options.delete(String(name));
    for (const name of registry?.contextFields?.(slot.entity) ?? [])
      options.set(name, "Registry field");
  }
  if (!hover) for (const name of slot.existing) options.delete(name);
  return { slot, options };
}

export async function cardAttributeHover(
  data: HomeData,
  text: string,
  offset: number,
) {
  const result = await cardAttributes(data, text, offset, true);
  if (!result) return;
  const { slot, options } = result;
  const title = text.slice(slot.start, slot.end);
  const kind = options.get(title);
  if (!kind) return;
  const card: HoverCard = {
    kind: "option",
    title,
    id: slot.entity,
    description: t("{0} of {1}.", t(kind), slot.entity),
    docs: cardTypes[slot.type].docs,
  };
  return { start: slot.start, end: slot.end, card };
}
