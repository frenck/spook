import type { Remote } from "../../../connection/session.ts";
import { mapping } from "../../../protocol/values.ts";
import { followEntities, type LiveEntities } from "../../home/entity-feed.ts";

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
  let stop: (() => void) | undefined;
  let states: LiveEntities = new Map();

  function cut() {
    stop?.();
    stop = undefined;
  }

  return {
    status: () => status,
    states: () => states,

    // With `keep`, the states from before stay until the new ones are in.
    follow(remote: Remote | undefined, ids: readonly string[], keep = false) {
      cut();
      if (keep && states.size) status = "past";
      else {
        states = new Map();
        status = "paused";
      }
      if (!remote || !ids.length) return;

      if (status !== "past") status = "connecting";
      stop = followEntities(
        remote.client,
        ids,
        (live, event) => {
          // The first event replaces what is on the screen in one go.
          states = live;
          status = "live";
          changed(touched(event, ids));
        },
        () => {
          status = "unavailable";
          states = new Map();
          changed(ids);
        },
      );
    },

    // The connection is gone, and the subscription went with it.
    lose() {
      cut();
      status = states.size ? "past" : "paused";
    },
  };
}
