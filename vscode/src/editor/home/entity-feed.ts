import type { EditorClient } from "../../protocol/client.ts";
import { mapping } from "../../protocol/values.ts";
import { optionAttributes } from "../completion/entity-options.ts";
import {
  type Entity,
  entityCatalog,
  optionValues,
  runMode,
} from "./entities.ts";

function timestamp(seconds: unknown) {
  if (typeof seconds === "number" && Math.abs(seconds) <= 8.64e12)
    return new Date(seconds * 1000).toISOString();
}

// Only retain attributes used by the editor.
const attributes = [
  "friendly_name",
  "editable",
  "unit_of_measurement",
  "icon",
  "device_class",
  "supported_features",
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
  incompleteOptions?: string[];
  last_changed?: string;
  last_updated?: string;
};

// subscribe_entities sends one complete snapshot, then compact patches.
// A new last_changed also resets last_updated unless explicitly supplied.
function patch(
  id: string,
  value: unknown,
  previous?: Snapshot,
  removed?: unknown,
) {
  if (!mapping(value)) return;
  const state = value.s ?? previous?.state;
  if (typeof state !== "string") return;
  const attrs = { ...previous?.attributes };
  const incomplete = new Set(previous?.incompleteOptions);
  if (mapping(value.a)) {
    for (const key of attributes) {
      const field = value.a[key];
      if (
        key === "editable"
          ? typeof field === "boolean"
          : typeof field === "string" || typeof field === "number"
      )
        attrs[key] = field;
      else if (Object.hasOwn(value.a, key)) delete attrs[key];
    }
    // These names also occur on unrelated integrations with arbitrary values.
    if (id.startsWith("automation.") || id.startsWith("script.")) {
      if (Object.hasOwn(value.a, "mode")) {
        const mode = runMode(value.a.mode);
        if (mode) attrs.mode = mode;
        else delete attrs.mode;
      }
      if (Object.hasOwn(value.a, "current")) {
        if (typeof value.a.current === "number")
          attrs.current = value.a.current;
        else delete attrs.current;
      }
    }
    if (id.startsWith("climate."))
      for (const key of ["target_temp_low", "target_temp_high"]) {
        if (!Object.hasOwn(value.a, key)) continue;
        if (typeof value.a[key] === "number") attrs[key] = value.a[key];
        else delete attrs[key];
      }
    for (const key of optionAttributes(id)) {
      if (!Object.hasOwn(value.a, key)) continue;
      const choices = optionValues(value.a[key]);
      if (choices) attrs[key] = choices.values;
      else delete attrs[key];
      if (choices && !choices.complete) incomplete.add(key);
      else incomplete.delete(key);
    }
  }
  if (Array.isArray(removed))
    for (const key of removed) {
      if (typeof key !== "string") continue;
      delete attrs[key];
      incomplete.delete(key);
    }
  const changed = timestamp(value.lc);
  return {
    state,
    attributes: attrs,
    incompleteOptions: incomplete.size ? [...incomplete] : undefined,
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
    const removed =
      Array.isArray(event.r) && event.r.length ? new Set(event.r) : undefined;
    // Snapshots also establish which requested entities are missing. Ordinary
    // patches only touch IDs with a cached snapshot, even in a large outline.
    const candidates =
      changed && !added && !removed ? Object.keys(changed) : ids;
    let dirty = false;
    for (const id of candidates) {
      const delta = changed?.[id];
      let next: Snapshot | undefined;
      if (removed?.has(id)) next = undefined;
      else if (added && (Object.hasOwn(added, id) || !states.has(id)))
        next = patch(id, added[id]);
      else if (mapping(delta) && values.has(id))
        next = patch(
          id,
          delta["+"] ?? {},
          values.get(id),
          mapping(delta["-"]) ? delta["-"].a : undefined,
        );
      else continue;
      if (next) values.set(id, next);
      else values.delete(id);
      const entity = next && entityCatalog([{ entity_id: id, ...next }])[0];
      // The compact snapshot already dropped invalid values before caching.
      if (entity && next?.incompleteOptions)
        entity.incompleteOptions = next.incompleteOptions;
      states.set(id, entity);
      dirty = true;
    }
    return dirty;
  };
}

export type LiveEntities = ReadonlyMap<string, Entity | undefined>;

// Follows some entities until the caller calls what it returns, also when the
// home did not answer yet. `changed` gets every entity known so far: the first
// time that is all of them, with undefined for the ones the home does not have.
export function followEntities(
  client: Pick<EditorClient, "subscribe">,
  ids: readonly string[],
  changed: (states: LiveEntities, event: unknown) => void,
  failed: () => void,
) {
  // An empty filter asks Home Assistant for every entity in the home.
  if (!ids.length) return () => {};

  const states = new Map<string, Entity | undefined>();
  const update = entityFeed(ids, states);
  let stopped = false;
  let unsubscribe: (() => void) | undefined;

  void client
    .subscribe("subscribe_entities", { entity_ids: ids }, (event) => {
      if (!stopped && update(event)) changed(states, event);
    })
    .then(
      (value) => {
        if (stopped) value();
        else unsubscribe = value;
      },
      () => {
        if (stopped) return;
        stopped = true;
        failed();
      },
    );

  return () => {
    stopped = true;
    unsubscribe?.();
    unsubscribe = undefined;
  };
}
