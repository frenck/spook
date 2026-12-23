import { t } from "../../../i18n.ts";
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

type Storage = Pick<Memento, "get" | "update">;
const writes = new WeakMap<Storage, Promise<void>>();

function key(home: string) {
  return "spook.watch:" + home;
}

// Signing out must also wait for writes started before the tree disconnected.
function enqueue(state: Storage, change: () => PromiseLike<void>) {
  const write = (writes.get(state) ?? Promise.resolve()).then(change);
  function finish() {
    if (writes.get(state) === pending) writes.delete(state);
  }
  const pending = write.then(finish, finish);
  writes.set(state, pending);
  return write;
}

export function clearEntityWatches(state: Storage, home: string) {
  return enqueue(state, () => state.update(key(home), undefined));
}

export function watchList(state: Storage, changed: () => void) {
  let remote: Remote | undefined;
  let visible = false;
  let disposed = false;
  let ids: readonly string[] = [];
  // Past means that these are the states from before the connection was lost.
  let status: "paused" | "connecting" | "live" | "unavailable" | "past" =
    "paused";
  let generation = 0;
  let stop: (() => void) | undefined;
  let away = false;
  let states = new Map<string, Entity | undefined>();

  function refresh(keep = false) {
    const version = ++generation;
    stop?.();
    stop = undefined;
    if (away) return changed();
    if (keep && states.size) status = "past";
    else {
      states = new Map();
      status = "paused";
    }
    // An empty filter in Core means every entity in the home.
    if (remote && visible && ids.length) {
      if (status !== "past") status = "connecting";
      // The first event replaces what is on the screen in one go.
      const fresh = new Map<string, Entity | undefined>();
      const update = entityFeed(ids, fresh);
      void remote.client
        .subscribe("subscribe_entities", { entity_ids: ids }, (event) => {
          if (version === generation && update(event)) {
            states = fresh;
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
            states = new Map();
            changed();
          },
        );
    }
    if (!disposed) changed();
  }

  function saved(home: string) {
    const stored = state.get(key(home));
    if (!Array.isArray(stored)) return [];
    const result = new Set<string>();
    for (const id of stored) {
      if (valid(id)) result.add(id);
      if (result.size === limit) break;
    }
    return [...result];
  }

  function sameOrder(other: string[]) {
    return ids.length === other.length && other.every((id, i) => ids[i] === id);
  }

  function update(id: string, operation: "add" | "remove" | "toggle" | -1 | 1) {
    const selected = remote;
    return enqueue(state, async () => {
      if (!selected || disposed || selected !== remote)
        throw new Error(t("Connect to the selected home first."));
      if (!valid(id)) throw new Error(t("Choose a valid entity ID."));
      // Another window may have cleared or edited these pins. Compare
      // inside the queue so earlier local toggles have already taken effect.
      const current = saved(selected.home);
      const present = current.includes(id);
      let next = current;
      try {
        if (typeof operation === "number") {
          if (!present || !sameOrder(current))
            throw new Error(
              t("This watch list changed. Review it and try again."),
            );
          const index = current.indexOf(id);
          const destination = index + operation;
          if (destination < 0 || destination >= current.length) return;
          const updated = [...current];
          updated[index] = current[destination];
          updated[destination] = id;
          await state.update(key(selected.home), updated);
          next = updated;
          return;
        }
        if (operation === "toggle" && present !== ids.includes(id))
          throw new Error(
            t("This watch changed in another window. Try again."),
          );
        if (operation === "add" && present) return;
        if (operation === "remove" && !present) return;
        if (!present && current.length >= limit)
          throw new Error(
            t(
              "Watch up to {0} entities per home. Remove an entity first.",
              limit,
            ),
          );
        const updated = present
          ? current.filter((item) => item !== id)
          : [...current, id];
        await state.update(key(selected.home), updated);
        next = updated;
      } finally {
        if (remote === selected && !disposed && !sameOrder(next)) {
          const reordered =
            ids.length === next.length && next.every((id) => ids.includes(id));
          ids = next;
          if (reordered) changed();
          else refresh();
        }
      }
    });
  }

  return {
    status: () => status,
    ids: () => ids,
    states: (): ReadonlyMap<string, Entity | undefined> => states,
    add: (id: string) => update(id, "add"),
    move: (id: string, direction: -1 | 1) => update(id, direction),
    toggle: (id: string, removeOnly = false) =>
      update(id, removeOnly ? "remove" : "toggle"),
    // The pins are stored here, so they can still change while it is away.
    lose() {
      generation++;
      stop = undefined;
      away = true;
      status = states.size ? "past" : "paused";
    },
    connect(value?: Remote) {
      if (disposed || remote === value) return;
      const returned = !!value && value.home === remote?.home;
      remote = value;
      away = false;
      function restore() {
        if (disposed || remote !== value) return;
        ids = value ? saved(value.home) : [];
        refresh(returned);
      }
      // A new session at this address can arrive while sign-out clears pins.
      const pending = value && writes.get(state);
      if (!pending) return restore();
      ids = [];
      void pending.then(restore);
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
