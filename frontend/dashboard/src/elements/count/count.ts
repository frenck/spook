/**
 * What the count badge reads of a count helper: which sensor is one, and
 * which entities it counts right now.
 */
import type { HassEntity, HomeAssistant } from "@spook/shared/hass";

/** The integration of the count helper. */
export const COUNT_PLATFORM = "spook_count";

/**
 * Whether an entity is the sensor of a count helper. The helper has a
 * binary sensor too, for "any", but that one has no number to show.
 */
export const isCountSensor = (hass: HomeAssistant, entityId: string): boolean =>
  entityId.startsWith("sensor.") &&
  hass.entities[entityId]?.platform === COUNT_PLATFORM;

/** The count, while there is one: unknown while Home Assistant starts. */
export const countOf = (stateObj: HassEntity): number | undefined => {
  const count = Number(stateObj.state);
  return stateObj.state !== "" && Number.isInteger(count) ? count : undefined;
};

/**
 * The entities that count right now, from the `entities` attribute of the
 * helper. Undefined when it has none, like before the first count, or on a
 * sensor that is not a count at all.
 */
export const countedEntities = (stateObj: HassEntity): string[] | undefined => {
  const entities = stateObj.attributes.entities;
  if (!Array.isArray(entities)) {
    return undefined;
  }

  return entities.filter(
    (entityId): entityId is string => typeof entityId === "string",
  );
};
