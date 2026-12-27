import type { Remote } from "../../../connection/session.ts";
import type { Entity } from "../../home/entities.ts";
import { liveStates } from "./live-states.ts";

// Opening everything in a home with thousands of entities has to stay cheap.
export const liveLimit = 1000;

// Opening a branch opens what is in it one by one. Ask for them together.
const settling = 250;

// A snapshot has its times in microseconds, the feed in milliseconds.
const sameMoment = 5;

function sameEntity(before: Entity | undefined, after: Entity | undefined) {
  if (!before || !after) return before === after;
  const at = (entity: Entity) =>
    Date.parse(entity.updated ?? entity.changed ?? "") || 0;
  return (
    before.state === after.state &&
    before.name === after.name &&
    before.unit === after.unit &&
    before.icon === after.icon &&
    Math.abs(at(before) - at(after)) < sameMoment
  );
}

// Keeps the rows in open branches live, and leaves the rest of the home alone.
export function openRows(
  shown: () => Iterable<string>,
  known: (id: string) => Entity | undefined,
  changed: (ids: string[]) => void,
  noticed: () => void,
) {
  let remote: Remote | undefined;
  let visible = false;
  let followed = new Set<string>();
  let limited = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  // What was heard last, also of rows that are closed again.
  const latest = new Map<string, Entity | undefined>();

  const live = liveStates((ids) => {
    const states = live.states();
    const news = ids.filter((id) => {
      if (!states.has(id)) return false;
      const before = latest.has(id) ? latest.get(id) : known(id);
      latest.set(id, states.get(id));
      return !sameEntity(before, states.get(id));
    });
    if (news.length) changed(news);
    noticed();
  });

  function follow() {
    clearTimeout(timer);
    timer = undefined;
    const open = remote && visible ? [...shown()] : [];
    const next = new Set(open.slice(0, liveLimit));
    limited = open.length > liveLimit;

    const same =
      next.size === followed.size && [...next].every((id) => followed.has(id));
    if (!same || live.status() === "unavailable") {
      followed = next;
      live.follow(remote, [...next]);
    }
    noticed();
  }

  // A branch opened or closed, or the rows are new.
  function moved() {
    timer ??= setTimeout(follow, settling);
  }

  function stop() {
    clearTimeout(timer);
    timer = undefined;
    followed = new Set();
    limited = false;
  }

  return {
    has: (id: string) => latest.has(id),
    entity: (id: string) => latest.get(id),
    limited: () => limited,
    failed: () => live.status() === "unavailable",

    moved,

    // The whole home was read again, so only what is live can be newer.
    reread() {
      latest.clear();
      for (const [id, entity] of live.states()) latest.set(id, entity);
    },

    show(value: boolean) {
      visible = value;
      if (value) moved();
      else follow();
    },

    lose() {
      stop();
      remote = undefined;
      live.lose();
    },

    // With `keep`, the same home is back and its old rows are still here.
    connect(value: Remote | undefined, keep: boolean) {
      stop();
      live.follow(undefined, []);
      if (!keep) latest.clear();
      remote = value;
    },
  };
}
