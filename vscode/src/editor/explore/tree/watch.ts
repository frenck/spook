import type { Memento } from "vscode";
import type { Remote } from "../../../connection/session.ts";
import { mapping } from "../../../protocol/values.ts";
import { entityCatalog, type Entity } from "../../home/entities.ts";

const limit = 50;
function valid(id: unknown): id is string {
  return (
    typeof id === "string" &&
    id.length <= 255 &&
    /^[a-z0-9_]+\.[a-z0-9_]+$/.test(id)
  );
}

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

export function watchList(
  state: Pick<Memento, "get" | "update">,
  changed: () => void,
) {
  let remote: Remote | undefined;
  let visible = false;
  let disposed = false;
  let ids: readonly string[] = [];
  let status: "paused" | "connecting" | "live" | "unavailable" = "paused";
  let generation = 0;
  let stop: (() => void) | undefined;
  let writes = Promise.resolve();
  const states = new Map<string, Entity | undefined>();

  function refresh() {
    const version = ++generation;
    stop?.();
    stop = undefined;
    states.clear();
    status = "paused";
    // An empty filter in Core means every entity in the home.
    if (remote && visible && ids.length) {
      status = "connecting";
      const update = entityFeed(ids, states);
      void remote.client
        .subscribe("subscribe_entities", { entity_ids: ids }, (event) => {
          if (version === generation && update(event)) {
            status = "live";
            changed();
          }
        })
        .then(
          (unsubscribe) => {
            if (version === generation) stop = unsubscribe;
            else unsubscribe();
          },
          () => {
            if (version !== generation) return;
            status = "unavailable";
            states.clear();
            changed();
          },
        );
    }
    if (!disposed) changed();
  }

  function key(home: string) {
    return "spook.watch:" + home;
  }

  function toggle(id: string, removeOnly = false) {
    const selected = remote;
    const write = writes.then(async () => {
      if (!selected || disposed || selected !== remote)
        throw new Error("Connect to the selected home first.");
      if (!valid(id)) throw new Error("Choose a valid entity ID.");
      if (removeOnly && !ids.includes(id)) return;
      const next = ids.includes(id)
        ? ids.filter((item) => item !== id)
        : [...ids, id];
      if (next.length > limit)
        throw new Error(
          `Watch up to ${limit} entities per home. Remove an entity first.`,
        );
      await state.update(key(selected.home), next);
      if (remote?.home !== selected.home || disposed) return;
      ids = next;
      refresh();
    });
    writes = write.catch(() => {});
    return write;
  }

  return {
    status: () => status,
    ids: () => ids,
    states: (): ReadonlyMap<string, Entity | undefined> => states,
    toggle,
    connect(value?: Remote) {
      if (disposed || remote === value) return;
      remote = value;
      const saved = value && state.get(key(value.home));
      ids = Array.isArray(saved)
        ? [...new Set(saved.filter(valid))].slice(0, limit)
        : [];
      refresh();
    },
    visible(value: boolean) {
      if (disposed || value === visible) return;
      visible = value;
      refresh();
    },
    dispose() {
      disposed = true;
      remote = undefined;
      ids = [];
      refresh();
    },
  };
}
