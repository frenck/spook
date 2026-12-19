import { mapping } from "../../protocol/values.ts";
import { entityCatalog, type Entity } from "./entities.ts";

function timestamp(seconds: unknown) {
  if (typeof seconds === "number" && Math.abs(seconds) <= 8.64e12)
    return new Date(seconds * 1000).toISOString();
}

// Keep only the attributes used by the watch rows and entity cards.
const attributes = [
  "friendly_name",
  "unit_of_measurement",
  "icon",
  "device_class",
  "min",
  "max",
  "step",
  "brightness",
  "color_temp_kelvin",
  "current_temperature",
  "temperature",
  "current_humidity",
  "current_position",
  "percentage",
  "last_triggered",
];

type Snapshot = {
  state: string;
  attributes: Record<string, unknown>;
  last_changed?: string;
  last_updated?: string;
};

// subscribe_entities sends one complete snapshot, then compact patches.
// A new last_changed also resets last_updated unless explicitly supplied.
function patch(value: unknown, previous?: Snapshot, removed?: unknown) {
  if (!mapping(value)) return;
  const state = value.s ?? previous?.state;
  if (typeof state !== "string") return;
  const attrs = { ...previous?.attributes };
  if (mapping(value.a)) {
    for (const key of attributes) {
      const field = value.a[key];
      if (typeof field === "string" || typeof field === "number")
        attrs[key] = field;
      else if (Object.hasOwn(value.a, key)) delete attrs[key];
    }
  }
  if (Array.isArray(removed))
    for (const key of removed) if (typeof key === "string") delete attrs[key];
  const changed = timestamp(value.lc);
  return {
    state,
    attributes: attrs,
    last_changed: changed ?? previous?.last_changed,
    last_updated: timestamp(value.lu) ?? changed ?? previous?.last_updated,
  };
}

export function entityFeed(
  ids: readonly string[],
  states: Map<string, Entity | undefined>,
) {
  const values = new Map<string, Snapshot>();
  return (event: unknown) => {
    if (!mapping(event)) return false;
    const added = mapping(event.a) ? event.a : undefined;
    const changed = mapping(event.c) ? event.c : undefined;
    const removed = Array.isArray(event.r) ? event.r : [];
    let dirty = false;
    for (const id of ids) {
      const delta = changed?.[id];
      let next: Snapshot | undefined;
      if (removed.includes(id)) next = undefined;
      else if (added && (Object.hasOwn(added, id) || !states.has(id)))
        next = patch(added[id]);
      else if (mapping(delta) && values.has(id))
        next = patch(
          delta["+"],
          values.get(id),
          mapping(delta["-"]) ? delta["-"].a : undefined,
        );
      else continue;
      if (next) values.set(id, next);
      else values.delete(id);
      states.set(id, next && entityCatalog([{ entity_id: id, ...next }])[0]);
      dirty = true;
    }
    return dirty;
  };
}
