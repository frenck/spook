import type { Remote } from "../../connection/session.ts";
import type { CompletionSource } from "../completion/source.ts";
import { entityFeed } from "../explore/tree/watch.ts";
import type { Entity } from "../home/entities.ts";
import type { States } from "./view.ts";

function sameStates(a: States, b: States) {
  if (!a || !b) return a === b;
  if (a.size !== b.size) return false;
  for (const [id, entity] of a) {
    const other = b.get(id);
    if (
      other?.state !== entity.state ||
      other.unit !== entity.unit ||
      other.name !== entity.name
    )
      return false;
  }
  return true;
}

type Session = {
  remote: Remote;
  linked: boolean;
  ids: Set<string>;
  source: CompletionSource;
  states?: States;
  fallback?: boolean;
  unsubscribe?: () => void;
};

// Keep the feed across edits while the set of IDs stays the same.
export function outlineStates(
  active: () => Remote | undefined,
  changed: (source: CompletionSource, states: States) => void,
) {
  let session: Session | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;

  function stop() {
    const previous = session;
    session = undefined;
    clearTimeout(timer);
    timer = undefined;
    previous?.unsubscribe?.();
  }

  function current(run: Session) {
    return session === run && active() === run.remote;
  }

  function publish(run: Session, states: States) {
    if (!current(run) || (states && sameStates(run.states, states))) return;
    run.states = states;
    if (run.source.current()) changed(run.source, states);
  }

  async function snapshot(run: Session) {
    const list = await run.source.data?.entities().catch(() => undefined);
    if (!list) return;
    const states = new Map<string, Entity>();
    for (const entity of list)
      if (run.ids.has(entity.id)) states.set(entity.id, entity);
    return states;
  }

  // Older homes may refuse the filtered subscription. Reuse the shared
  // entity cache only in that case, never subscribe without a filter.
  async function fallback(run: Session) {
    if (!current(run)) return;
    if (!run.source.current()) {
      stop();
      return;
    }
    run.fallback = true;
    const states = await snapshot(run);
    if (!current(run)) return;
    publish(run, states);
    timer = setTimeout(() => void fallback(run), 10_000);
  }

  async function follow(source: CompletionSource, ids: string[]) {
    const remote = active();
    const linked = !!source.documentEntities;
    if (!remote || !source.data || !ids.length) {
      stop();
      return;
    }
    const previous = session;
    if (
      previous &&
      previous.remote === remote &&
      previous.linked === linked &&
      ids.length === previous.ids.size &&
      ids.every((id) => previous.ids.has(id))
    ) {
      previous.source = source;
      return;
    }
    stop();
    const run: Session = { remote, source, linked, ids: new Set(ids) };
    session = run;
    if (!remote.client?.subscribe) return fallback(run);

    // Only send strings from local YAML that this home already advertised.
    if (linked) {
      run.states = await snapshot(run);
      if (!current(run)) return;
      if (!run.source.current() || !run.states) {
        stop();
        return;
      }
      changed(run.source, run.states);
      ids = [...run.states.keys()];
    }
    if (!ids.length) return;
    const values = new Map<string, Entity | undefined>();
    const update = entityFeed(ids, values);
    function paint() {
      timer = undefined;
      const states = new Map<string, Entity>();
      for (const [id, value] of values) if (value) states.set(id, value);
      publish(run, states);
    }
    void remote.client
      .subscribe("subscribe_entities", { entity_ids: ids }, (event) => {
        if (!current(run) || run.fallback || !update(event)) return;
        if (!run.states) paint();
        else timer ??= setTimeout(paint, 100);
      })
      .then(
        (unsubscribe) => {
          if (current(run)) run.unsubscribe = unsubscribe;
          else unsubscribe();
        },
        () => void fallback(run),
      );
  }

  return {
    follow,
    stop,
    get states() {
      return session?.states;
    },
    get pending() {
      return !!session && !session.fallback && !session.states;
    },
  };
}
