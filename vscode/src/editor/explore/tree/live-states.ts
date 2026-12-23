import type { Remote } from "../../../connection/session.ts";
import { mapping } from "../../../protocol/values.ts";
import type { Entity } from "../../home/entities.ts";
import { entityFeed } from "../../home/entity-feed.ts";

// Past means that these are the states from before the connection was lost,
// or from before the last change in what is followed.
export type LiveStatus =
  "paused" | "connecting" | "live" | "unavailable" | "past";

function touched(event: unknown, ids: readonly string[]) {
  return mapping(event) && mapping(event.c) && !event.a && !event.r
    ? Object.keys(event.c)
    : ids;
}

// Follows some entities of one home, for as long as somebody looks at them.
// `changed` gets the entities in the message that just came in.
export function liveStates(changed: (ids: readonly string[]) => void) {
  let status: LiveStatus = "paused";
  let generation = 0;
  let stop: (() => void) | undefined;
  let states = new Map<string, Entity | undefined>();

  function cut() {
    generation++;
    stop?.();
    stop = undefined;
  }

  return {
    status: () => status,
    states: (): ReadonlyMap<string, Entity | undefined> => states,

    // With `keep`, the states from before stay until the new ones are in.
    follow(remote: Remote | undefined, ids: readonly string[], keep = false) {
      cut();
      if (keep && states.size) status = "past";
      else {
        states = new Map();
        status = "paused";
      }
      // An empty filter in Core means every entity in the home.
      if (!remote || !ids.length) return;

      if (status !== "past") status = "connecting";
      const version = generation;
      // The first event replaces what is on the screen in one go.
      const fresh = new Map<string, Entity | undefined>();
      const update = entityFeed(ids, fresh);
      void remote.client
        .subscribe("subscribe_entities", { entity_ids: ids }, (event) => {
          if (version !== generation || !update(event)) return;
          states = fresh;
          status = "live";
          changed(touched(event, ids));
        })
        .then(
          (unsubscribe) => {
            if (version === generation) stop = unsubscribe;
            else unsubscribe();
          },
          () => {
            if (version !== generation) return;
            status = "unavailable";
            states = new Map();
            changed(ids);
          },
        );
    },

    // The connection is gone, and the subscription went with it.
    lose() {
      generation++;
      stop = undefined;
      status = states.size ? "past" : "paused";
    },
  };
}
