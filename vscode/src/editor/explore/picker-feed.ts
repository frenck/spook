import { validLinkId } from "../../connection/entity-link.ts";
import type { Remote } from "../../connection/session.ts";
import type { Entity } from "../home/entities.ts";
import { entityFeed } from "../home/entity-feed.ts";
import type { Leaf } from "./tree/inventory.ts";

export function pickerFeed(remote: Remote, changed: () => void) {
  const states = new Map<string, Entity | undefined>();
  let filter = "";
  let generation = 0;
  let disposed = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let stop: (() => void) | undefined;

  function reset() {
    generation++;
    clearTimeout(timer);
    stop?.();
    stop = undefined;
    states.clear();
  }

  function follow(leaves: readonly Leaf[]) {
    if (disposed) return;
    const shown = new Set<string>();
    for (const leaf of leaves.slice(0, 250))
      if (!leaf.disabled && validLinkId("entity", leaf.id)) shown.add(leaf.id);
    const ids = [...shown].sort();
    const next = ids.join(",");
    if (next === filter) return;
    filter = next;
    reset();
    // An empty filter asks Home Assistant for every entity in the home.
    if (!ids.length) return;
    const version = generation;
    timer = setTimeout(() => {
      const update = entityFeed(ids, states);
      void remote.client
        .subscribe("subscribe_entities", { entity_ids: ids }, (event) => {
          if (version === generation && update(event)) changed();
        })
        .then(
          (unsubscribe) => {
            if (version === generation) stop = unsubscribe;
            else unsubscribe();
          },
          () => {
            if (version !== generation) return;
            // Events can arrive before the subscription acknowledgement.
            const refresh = states.size > 0;
            reset();
            if (refresh) changed();
          },
        );
    }, 120);
  }

  return {
    follow,
    current(leaf: Leaf): Leaf {
      if (leaf.disabled || !states.has(leaf.id)) return leaf;
      return { ...leaf, entity: states.get(leaf.id) };
    },
    dispose() {
      disposed = true;
      reset();
    },
  };
}
