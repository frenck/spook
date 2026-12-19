import { stateReference } from "./condition-rule.ts";
import type { EditorClient } from "../../protocol/client.ts";
import { mapping } from "../../protocol/values.ts";
import type { Entity } from "../home/entities.ts";
import { entityFeed } from "../home/entity-feed.ts";

function referencedIds(conditions: unknown[]) {
  const ids = new Set<string>();
  for (const config of conditions) {
    if (!mapping(config)) continue;
    for (const value of [
      config.entity_id,
      config.above,
      config.below,
      ...[config.state].flat().filter(stateReference),
    ].flat()) {
      if (
        typeof value === "string" &&
        value.length <= 255 &&
        /^[a-z0-9_]+\.[a-z0-9_]+$/.test(value)
      )
        ids.add(value);
    }
  }
  return [...ids].sort();
}

type Client = Pick<EditorClient, "subscribe">;

// A verdict only changes at a threshold. A separate filtered subscription
// keeps readings current even while every condition continues to pass.
export function conditionFeed(repaint: () => void) {
  let client: Client | undefined;
  let key = "";
  let revision = 0;
  let stop: (() => void) | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const states = new Map<string, Entity | undefined>();

  function follow(next: Client | undefined, conditions: unknown[]) {
    const ids = referencedIds(conditions);
    const selection = ids.join(",");
    if (client === next && key === selection) return;
    const generation = ++revision;
    client = next;
    key = selection;
    clearTimeout(timer);
    timer = undefined;
    stop?.();
    stop = undefined;
    states.clear();
    repaint();
    // Home Assistant treats an empty filter as a request for the entire home.
    if (!next || !ids.length) return;
    const update = entityFeed(ids, states);
    void next
      .subscribe("subscribe_entities", { entity_ids: ids }, (event) => {
        if (generation !== revision || !update(event)) return;
        timer ??= setTimeout(() => {
          timer = undefined;
          repaint();
        }, 100);
      })
      .then(
        (unsubscribe) => {
          if (generation === revision) stop = unsubscribe;
          else unsubscribe();
        },
        () => {
          if (generation !== revision) return;
          states.clear();
          repaint();
        },
      );
  }
  return {
    follow,
    values: () =>
      Array.from(states.values()).filter((value): value is Entity => !!value),
  };
}
