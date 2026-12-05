/**
 * Spook's happiness by thing, the way the panel shows it: by area, the
 * thing that costs most first.
 *
 * The backend says what hits each thing and why. This only finds the area,
 * groups, orders, and adds up the gains the model worked out.
 */
import type { HomeAssistant } from "@spook/shared/hass";
import type {
  HappinessThing,
  HappinessThingCheck,
} from "@spook/shared/websocket/happiness-list-things";
import type { SpookHappiness } from "@spook/shared/websocket/happiness-subscribe";

/**
 * The area a thing is in: its own for an area, the entity's or else its
 * device's for an entity. A device that is part of another, without an
 * area of its own, sits where that one sits, the way Home Assistant counts
 * it (`devicesInEffectiveArea` in its frontend). Anything else, like a
 * dashboard, is in none.
 */
export const areaOfThing = (
  thing: HappinessThing,
  hass: HomeAssistant,
): string | undefined => {
  switch (thing.kind) {
    case "area":
      return thing.thing_id;
    case "entity": {
      const entry = hass.entities[thing.thing_id];
      if (!entry) {
        return undefined;
      }
      if (entry.area_id) {
        return entry.area_id;
      }
      const device = entry.device_id
        ? hass.devices[entry.device_id]
        : undefined;
      const parent = device?.parent_device_id
        ? hass.devices[device.parent_device_id]
        : undefined;
      return device?.area_id || parent?.area_id || undefined;
    }
    default:
      return undefined;
  }
};

/**
 * What one check on this thing adds to the number once this thing is put
 * right: the check's gain when this is the only thing it fails on. With
 * others left, the check still fails, so nothing yet.
 */
export const checkGain = (
  check: HappinessThingCheck,
  happiness: SpookHappiness | null,
): number =>
  check.things === 1 ? (happiness?.checks[check.check]?.gain ?? 0) : 0;

/**
 * What putting this thing right adds to the number, as far as the model
 * says: the gains of the checks it alone fails, added up. Two together can
 * move the number a point more or less than their sum, by rounding: this
 * is for ordering, and a hint.
 */
export const thingGain = (
  thing: HappinessThing,
  happiness: SpookHappiness | null,
): number =>
  thing.checks.reduce((sum, check) => sum + checkGain(check, happiness), 0);

/** The things of one area, or of none. */
export interface ThingGroup {
  /** Null for the things in no area. */
  areaId: string | null;
  things: HappinessThing[];
}

/**
 * The things by area, the areas by name and the ones in none last. In an
 * area, the thing that would cheer Spook up most first, then the one most
 * checks hit, then by ID, so the order holds still between two asks.
 */
export const groupThings = (
  things: readonly HappinessThing[],
  hass: HomeAssistant,
  happiness: SpookHappiness | null,
): ThingGroup[] => {
  const byArea = new Map<string | null, HappinessThing[]>();
  for (const thing of things) {
    const area = areaOfThing(thing, hass) ?? null;
    const inArea = byArea.get(area);
    if (inArea) {
      inArea.push(thing);
    } else {
      byArea.set(area, [thing]);
    }
  }

  const areaName = (area: string | null) =>
    area === null ? "" : (hass.areas[area]?.name ?? area);

  return [...byArea.entries()]
    .sort(([first], [second]) => {
      if (first === null || second === null) {
        return first === null ? 1 : -1;
      }
      return areaName(first).localeCompare(areaName(second), hass.language);
    })
    .map(([areaId, grouped]) => ({
      areaId,
      things: [...grouped].sort(
        (first, second) =>
          thingGain(second, happiness) - thingGain(first, happiness) ||
          second.checks.length - first.checks.length ||
          first.thing_id.localeCompare(second.thing_id),
      ),
    }));
};

/** How the Things page names one finding. */
export interface FindingName {
  /** What a person calls it, or its ID when it has no name. */
  name: string;
  /** Whether the name is the ID itself, shown as the ID it is. */
  raw: boolean;
  /** The ID, under a name that is not the ID: what people search for. */
  detail?: string;
}

// An entity ID, maybe behind the option it was found in, like
// `temperature_entity_id:sensor.living_room_temperature`.
const ENTITY_FINDING = /^(?:[a-z0-9_]+:)?([a-z0-9_]+\.[a-z0-9_]+)$/;

// The checks whose findings are entities. Only those are looked up: a
// theme or an icon can be spelled like an entity ID, and would borrow the
// name of an entity it has nothing to do with.
const ENTITY_CHECKS = new Set([
  "alert_unknown_entity_references",
  "automation_unknown_entity_references",
  "automation_wrong_domain_targets",
  "group_unknown_members",
  "homekit_unknown_entity_references",
  "lovelace_unknown_entity_references",
  "min_max_unknown_sources",
  "person_unknown_device_trackers",
  "proximity_unknown_tracked_entities",
  "scene_unknown_entity_references",
  "script_unknown_entity_references",
  "script_wrong_domain_targets",
  "template_unknown_entity_references",
  "unknown_area_sensors",
  "unknown_customized_entities",
  "unknown_helper_source_references",
  "unknown_yaml_helper_sources",
]);

// The ID the device registry gives a device.
const DEVICE_ID = /^[0-9a-f]{32}$/;

/**
 * A finding the way a person reads it: the name first, the ID as the
 * detail. A device that is gone has no name left: it says so, and keeps
 * its ID. Anything else, like an icon, a theme or an area that is gone, is
 * its ID.
 */
export const findingName = (
  check: string,
  finding: string,
  hass: HomeAssistant,
  goneDevice: string,
): FindingName => {
  // Only an unknown device is gone. The old ID of a device Home Assistant
  // split is not in the registry either, yet it still reaches the new ones.
  if (check.includes("_unknown_device_") && DEVICE_ID.test(finding)) {
    const device = hass.devices[finding];
    if (!device) {
      return { name: goneDevice, raw: false, detail: finding };
    }

    const name = device.name_by_user || device.name;
    return name
      ? { name, raw: false, detail: finding }
      : { name: finding, raw: true };
  }

  if (check.includes("_area_")) {
    const name = hass.areas[finding]?.name;
    if (name) {
      return { name, raw: false, detail: finding };
    }
  }

  const entityId = ENTITY_CHECKS.has(check)
    ? ENTITY_FINDING.exec(finding)?.[1]
    : undefined;
  if (entityId) {
    const friendlyName = hass.states[entityId]?.attributes.friendly_name;
    if (typeof friendlyName === "string" && friendlyName) {
      return { name: friendlyName, raw: false, detail: entityId };
    }

    return { name: entityId, raw: true };
  }

  return { name: finding, raw: true };
};
