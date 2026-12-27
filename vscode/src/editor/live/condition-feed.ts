import type { EditorClient } from "../../protocol/client.ts";
import type { Entity } from "../home/entities.ts";
import { followEntities, type LiveEntities } from "../home/entity-feed.ts";
import { conditionEntities } from "./condition-rule.ts";

function referencedIds(conditions: unknown[]) {
  const ids = new Set<string>();
  for (const config of conditions)
    for (const id of conditionEntities(config))
      if (id.length <= 255) ids.add(id);
  return [...ids].sort();
}

type Client = Pick<EditorClient, "subscribe">;

// A verdict only changes at a threshold. A separate filtered subscription
// keeps readings current even while every condition continues to pass.
export function conditionFeed(repaint: () => void) {
  let client: Client | undefined;
  let key = "";
  let stop: (() => void) | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let states: LiveEntities = new Map();

  function follow(next: Client | undefined, conditions: unknown[]) {
    const ids = referencedIds(conditions);
    const selection = ids.join(",");
    if (client === next && key === selection) return;
    client = next;
    key = selection;
    clearTimeout(timer);
    timer = undefined;
    stop?.();
    stop = undefined;
    states = new Map();
    repaint();
    if (!next) return;

    stop = followEntities(
      next,
      ids,
      (live) => {
        // A keyboard user can open the hover straight from the checks
        // picker. Publish the initial evidence before batching later changes.
        if (states !== live) {
          states = live;
          repaint();
          return;
        }
        timer ??= setTimeout(() => {
          timer = undefined;
          repaint();
        }, 100);
      },
      () => {
        // Forget the question, so the next follow() asks it again.
        key = "";
        states = new Map();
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
