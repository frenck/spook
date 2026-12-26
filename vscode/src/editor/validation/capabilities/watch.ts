import type { Remote } from "../../../connection/session.ts";
import type { Entity } from "../../home/entities.ts";
import { followEntities } from "../../home/entity-feed.ts";

function capabilities(entity?: Entity) {
  return JSON.stringify([
    !!entity && entity.state !== "unknown" && entity.state !== "unavailable",
    entity?.deviceClass,
    entity?.supportedFeatures,
    entity?.colorModes,
    entity?.actionOptions,
    entity?.incompleteOptions,
    entity?.options,
    entity?.bounds,
    entity?.bounds && entity.unit,
  ]);
}

export function watchCapabilities(changed: () => void) {
  let remote: Remote | undefined;
  let selection = "";
  let disposed = false;
  let stop: (() => void) | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;

  function reset() {
    clearTimeout(timer);
    timer = undefined;
    stop?.();
    stop = undefined;
    remote = undefined;
    selection = "";
  }

  function follow(next: Remote | undefined, entities: readonly Entity[]) {
    if (disposed) return;
    const previous = new Map<string, Entity | undefined>();
    for (const entity of entities) {
      if (/^[a-z0-9_]+\.[a-z0-9_]+$/.test(entity.id))
        previous.set(entity.id, entity);
      if (previous.size === 100) break;
    }
    const ids = [...previous.keys()].sort();
    const key = ids.join(",");
    if (next === remote && key === selection) return;
    reset();
    if (!next || !ids.length) return;
    remote = next;
    selection = key;

    stop = followEntities(
      next.client,
      ids,
      (states) => {
        for (const [id, entity] of states) {
          const before = previous.get(id);
          if (before === entity) continue;
          previous.set(id, entity);
          if (
            timer === undefined &&
            capabilities(before) !== capabilities(entity)
          )
            timer = setTimeout(() => {
              timer = undefined;
              changed();
            }, 100);
        }
      },
      reset,
    );
  }

  return {
    follow,
    dispose() {
      disposed = true;
      reset();
    },
  };
}
