/**
 * Which lights the area dimmer is about, and where they stand.
 *
 * The same rules as Spook's `light.set_brightness`, which does the dimming:
 * a light group stands for its members, and only lights that are on and can
 * dim count. The slider shows what the action is going to change, nothing
 * more.
 */
import type { HassEntity, HomeAssistant } from "@spook/shared/hass";

// The colour modes of a light that has a brightness, as Home Assistant's own
// brightness feature reads them (`lightSupportsBrightness`, `data/light.ts`
// in the frontend). A light with only `onoff` has none.
const MODES_WITH_BRIGHTNESS = new Set([
  "brightness",
  "color_temp",
  "hs",
  "rgb",
  "rgbw",
  "rgbww",
  "white",
  "xy",
]);

// Where a light keeps its members: `entity_id` for a light group helper,
// `group_entities` for a group an integration made itself, like Hue's.
const MEMBER_KEYS = ["entity_id", "group_entities"] as const;

export const isLight = (entityId: string): boolean =>
  entityId.startsWith("light.");

/** Whether a light can dim: by what it can do, so an off one counts too. */
export const canDim = (stateObj: HassEntity): boolean => {
  const modes = stateObj.attributes.supported_color_modes;

  return (
    Array.isArray(modes) &&
    modes.some((mode) => MODES_WITH_BRIGHTNESS.has(mode as string))
  );
};

/** The lights a group holds, or `undefined` for a light that is no group. */
const membersOf = (stateObj: HassEntity): string[] | undefined => {
  for (const key of MEMBER_KEYS) {
    const members = stateObj.attributes[key];

    if (Array.isArray(members)) {
      return members.filter(
        (member): member is string =>
          typeof member === "string" && isLight(member),
      );
    }
  }

  return undefined;
};

/**
 * The lights behind these, with every group opened up, each light once.
 *
 * Groups can hold groups, and nothing stops one holding itself: the lights
 * already seen are what makes this end.
 *
 * The ones in `excluded` stay out at every depth. An area card told to
 * leave a lamp out means that lamp, also when a group in the area holds it.
 */
export const lightsBehind = (
  hass: HomeAssistant,
  entityIds: Iterable<string>,
  excluded: readonly string[] = [],
): HassEntity[] => {
  const found: HassEntity[] = [];
  const seen = new Set<string>(excluded);
  const todo = [...entityIds];

  while (todo.length) {
    const entityId = todo.shift()!;
    if (seen.has(entityId)) {
      continue;
    }
    seen.add(entityId);

    const stateObj = hass.states[entityId];
    if (!stateObj) {
      continue;
    }

    const members = membersOf(stateObj);
    if (members) {
      todo.push(...members);
      continue;
    }

    found.push(stateObj);
  }

  return found;
};

/** The area an entity is in: its own, or else the one of its device. */
const areaOf = (hass: HomeAssistant, entityId: string): string | undefined => {
  const entry = hass.entities[entityId];
  if (!entry) {
    return undefined;
  }
  if (entry.area_id) {
    return entry.area_id;
  }

  const device = entry.device_id ? hass.devices[entry.device_id] : undefined;
  if (!device) {
    return undefined;
  }

  // A device that is part of another sits where that one sits, the way
  // Home Assistant itself reads it.
  return (
    device.area_id ||
    (device.parent_device_id
      ? hass.devices[device.parent_device_id]?.area_id
      : undefined) ||
    undefined
  );
};

/**
 * The lights of an area, as the area card's own light button finds them:
 * from the entity registry, not hidden, not a configuration or diagnostic
 * entity, and not one the card was told to leave out.
 */
export const areaLights = (
  hass: HomeAssistant,
  areaId: string,
  excluded: readonly string[] = [],
): string[] =>
  Object.values(hass.entities)
    .filter(
      (entry) =>
        isLight(entry.entity_id) &&
        !entry.hidden &&
        !entry.entity_category &&
        !excluded.includes(entry.entity_id) &&
        areaOf(hass, entry.entity_id) === areaId,
    )
    .map((entry) => entry.entity_id);

/** The lights the dimmer changes: on, and able to dim. */
export const dimmableLightsThatAreOn = (lights: HassEntity[]): HassEntity[] =>
  lights.filter((light) => light.state === "on" && canDim(light));

/**
 * Where these lights stand, from 1 to 100, or `undefined` for none.
 *
 * The mean, the way Home Assistant's own light group reads the brightness of
 * its members. The brightest would make a room with one lamp at full and
 * four at a glow look like a room at full.
 */
export const brightnessOf = (lights: HassEntity[]): number | undefined => {
  const levels = lights
    .map((light) => light.attributes.brightness)
    .filter((level): level is number => typeof level === "number");

  if (!levels.length) {
    return undefined;
  }

  return percentOf(
    levels.reduce((sum, level) => sum + level, 0) / levels.length,
  );
};

/**
 * A brightness from 0 to 255 as a percentage, the way Home Assistant's own
 * brightness feature shows it: never 0 for a light that is on.
 */
export const percentOf = (brightness: unknown): number | undefined =>
  typeof brightness === "number"
    ? Math.max(Math.round((brightness * 100) / 255), 1)
    : undefined;
