import type { Memento } from "vscode";
import type { Remote } from "../../../connection/session.ts";
import { entityFeed } from "../../home/entity-feed.ts";
import type { Entity } from "../../home/entities.ts";

const limit = 50;
function valid(id: unknown): id is string {
  return (
    typeof id === "string" &&
    id.length <= 255 &&
    /^[a-z0-9_]+\.[a-z0-9_]+$/.test(id)
  );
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
