import type { Memento } from "vscode";

import type { Remote } from "../../../connection/session.ts";
import { t } from "../../../i18n.ts";
import { writeDown } from "../../../written.ts";
import { liveStates } from "./live-states.ts";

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

function savedIds(state: Storage, home: string) {
  const stored = state.get(key(home));
  if (!Array.isArray(stored)) return [];
  const result = new Set<string>();
  for (const id of stored) {
    if (valid(id)) result.add(id);
    if (result.size === limit) break;
  }
  return [...result];
}

// Two homes that become one, the one that stays first.
export function entityWatches(state: Storage) {
  const together = (from: string, into: string) => [
    ...new Set([...savedIds(state, into), ...savedIds(state, from)]),
  ];
  return {
    tooMany: (from: string, into: string) =>
      Math.max(0, together(from, into).length - limit),
    adopt: (from: string, into: string) =>
      enqueue(state, () =>
        writeDown(state, key(into), () => together(from, into)),
      ),
  };
}

export function clearEntityWatches(state: Storage, home: string) {
  return enqueue(state, () => state.update(key(home), undefined));
}

// `changed` gets the entities whose state came in. Without them, anything
// about the list can be different.
export function watchList(
  state: Storage,
  changed: (ids?: readonly string[]) => void,
) {
  let remote: Remote | undefined;
  let visible = false;
  let disposed = false;
  let ids: readonly string[] = [];
  let away = false;
  const live = liveStates(changed);

  function refresh(keep = false) {
    if (!away) live.follow(visible ? remote : undefined, ids, keep);
    if (!disposed) changed();
  }

  const saved = (home: string) => savedIds(state, home);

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
    status: live.status,
    ids: () => ids,
    states: live.states,
    add: (id: string) => update(id, "add"),
    move: (id: string, direction: -1 | 1) => update(id, direction),
    toggle: (id: string, removeOnly = false) =>
      update(id, removeOnly ? "remove" : "toggle"),
    // The pins are stored here, so they can still change while it is away.
    lose() {
      away = true;
      live.lose();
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
