import { validLinkId } from "../../connection/entity-link.ts";
import type { Remote } from "../../connection/session.ts";
import { followEntities, type LiveEntities } from "../home/entity-feed.ts";
import type { Leaf } from "./tree/inventory.ts";

export function pickerFeed(remote: Remote, changed: () => void) {
  let states: LiveEntities = new Map();
  let filter = "";
  let disposed = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let stop: (() => void) | undefined;

  function reset(keep?: ReadonlySet<string>) {
    clearTimeout(timer);
    stop?.();
    stop = undefined;
    states = new Map([...states].filter(([id]) => keep?.has(id)));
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
    if (!ids.length) return;
    timer = setTimeout(() => {
      // Keep prior readings visible until the first answer replaces them.
      stop = followEntities(
        remote.client,
        ids,
        (live) => {
          states = live;
          changed();
        },
        () => {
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
