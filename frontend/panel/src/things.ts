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
