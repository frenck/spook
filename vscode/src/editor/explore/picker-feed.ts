import { validLinkId } from "../../connection/entity-link.ts";
import type { Remote } from "../../connection/session.ts";
import type { Entity } from "../home/entities.ts";
import { entityFeed } from "../home/entity-feed.ts";
import type { Leaf } from "./tree/inventory.ts";

export function pickerFeed(remote: Remote, changed: () => void) {
  let states = new Map<string, Entity | undefined>();
  let filter = "";
  let generation = 0;
  let disposed = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let stop: (() => void) | undefined;

  function reset(keep?: ReadonlySet<string>) {
    generation++;
    clearTimeout(timer);
    stop?.();
    stop = undefined;
    for (const id of states.keys()) if (!keep?.has(id)) states.delete(id);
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
    reset(shown);
    // An empty filter asks Home Assistant for every entity in the home.
    if (!ids.length) return;
    const version = generation;
    timer = setTimeout(() => {
      // Start with an empty map so the initial snapshot also accounts for
      // missing entities. Keep prior readings visible until that snapshot.
      const fresh = new Map<string, Entity | undefined>();
      const update = entityFeed(ids, fresh);
      void remote.client
        .subscribe("subscribe_entities", { entity_ids: ids }, (event) => {
          if (version !== generation || !update(event)) return;
          states = fresh;
          changed();
        })
        .then(
          (unsubscribe) => {
            if (version === generation) stop = unsubscribe;
            else unsubscribe();
          },
          () => {
            if (version !== generation) return;
            // Let the next search retry even if it matches the same IDs.
            filter = "";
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
