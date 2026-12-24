import type { Entity } from "../home/entities.ts";
import type { Inventory } from "../targets/target-health.ts";
import type { TargetKind } from "../targets/target-registry.ts";
import { anything, type Use } from "./uses.ts";

export type Door =
  "lock" | "alarm" | "valve" | "door" | "garage" | "gate" | "cover";

const byDomain: Record<string, Door> = {
  alarm_control_panel: "alarm",
  lock: "lock",
  valve: "valve",
};
const covers: Record<string, Door> = {
  door: "door",
  garage: "garage",
  gate: "gate",
};

// What somebody wants to read about first. The integration tells them apart in
// the same way, in dry_run/doors.py. A cover that says nothing of itself can be
// any of them, the others shade or damp.
export function doorOf(id: string, entity?: Pick<Entity, "deviceClass">) {
  const domain = id.split(".")[0];
  if (domain !== "cover") return byDomain[domain];
  if (entity?.deviceClass === undefined) return "cover";
  return covers[entity.deviceClass];
}

// Triggers like door.opened are about these, whatever their domain is.
const doorTriggers: Record<string, Door> = {
  door: "door",
  garage_door: "garage",
  gate: "gate",
};

// What runs something else, which can do anything.
const startedBy: Record<string, string[]> = {
  script: [
    "script.turn_on",
    "script.toggle",
    "homeassistant.turn_on",
    "homeassistant.toggle",
  ],
  scene: ["scene.turn_on", "homeassistant.turn_on"],
  automation: ["automation.trigger"],
};

export const starts = (id: string, by: string | undefined) =>
  !!by && !!startedBy[id.split(".")[0]]?.includes(by);

export type Reached = {
  // Every entity it gets to, with what it goes through when it is not named.
  entities: Map<string, Use | undefined>;
  // What is written, under the ID it has in this home.
  named: Map<string, Use>;
  missing: Map<string, Use>;
  // Scripts, and scenes that do not say what they set.
  unknown: Set<string>;
};

export const keyOf = ({ kind, id }: Pick<Use, "kind" | "id">) =>
  `${kind} ${id}`;

export function reach(uses: Use[], { registry, states }: Inventory): Reached {
  const result: Reached = {
    entities: new Map(),
    named: new Map(),
    missing: new Map(),
    unknown: new Set(),
  };

  const known = (kind: TargetKind, id: string) =>
    !!registry.lookup(kind, id) || (kind === "entity" && states.has(id));

  // An action only does something to entities it is meant for.
  function takes(by: string | undefined, id: string) {
    const domain = by?.split(".")[0];
    if (domain === undefined) return false;
    if (domain === "homeassistant" || id.startsWith(domain + ".")) return true;
    if (registry.lookup("entity", id)?.integrations?.includes(domain))
      return true;
    const door = doorTriggers[domain];
    return !!door && doorOf(id, states.get(id)) === door;
  }

  function follow(id: string, by: string | undefined, through?: Use) {
    // The way that is written is the one to tell.
    if (!result.entities.has(id) || !through) result.entities.set(id, through);
    // A state trigger, a card or a template only looks at it.
    if (!by?.includes(".")) return;

    const domain = id.split(".")[0];
    const members = states.get(id)?.members;
    if (!members && starts(id, by)) result.unknown.add(id);

    for (const member of members ?? []) {
      if (result.entities.has(member)) continue;
      // A group passes an action on to the ones it is meant for.
      if (domain === "group" && !takes(by, member)) continue;
      // A scene sets each of them in its own way.
      const how = domain === "scene" ? anything : by;
      follow(member, how, through ?? { kind: "entity", id });
    }
  }

  for (const use of uses) {
    const { kind, by } = use;
    const id =
      kind === "entity" && !known(kind, use.id)
        ? (registry.renamedEntity?.(use.id) ?? use.id)
        : use.id;
    const now = { ...use, id };
    if (!known(kind, id)) {
      if (!use.guessed && !use.created) result.missing.set(keyOf(now), now);
      continue;
    }

    result.named.set(keyOf(now), now);
    if (kind === "entity") {
      follow(id, by);
      continue;
    }
    for (const member of registry.members?.(kind, id) ?? []) {
      const { disabled, hidden } = registry.lookup("entity", member) ?? {};
      // Home Assistant passes these by when they are not named themselves.
      if (disabled || hidden) continue;
      if (takes(by, member)) follow(member, by, now);
    }
  }
  return result;
}
