/**
 * Whether a button lights up for the state of its entity, and in which
 * colour: the way Home Assistant colours the icon of a tile.
 *
 * Home Assistant does not hand this to a card feature, so the rules are
 * copied from the frontend: `src/common/entity/state_active.ts` and
 * `src/common/entity/state_color.ts`. Keep them in step. The colours are
 * not copied: they are the theme's `--state-*-color` variables, so a theme
 * that changes them changes the buttons too.
 */
import type { HassEntity } from "@spook/shared/hass";

/** The domains Home Assistant gives a colour for their state. */
const COLOURED_DOMAINS = new Set([
  "alarm_control_panel",
  "alert",
  "automation",
  "binary_sensor",
  "calendar",
  "camera",
  "climate",
  "cover",
  "device_tracker",
  "fan",
  "group",
  "humidifier",
  "input_boolean",
  "lawn_mower",
  "light",
  "lock",
  "media_player",
  "person",
  "plant",
  "remote",
  "schedule",
  "script",
  "siren",
  "sun",
  "switch",
  "timer",
  "timer_list",
  "update",
  "vacuum",
  "valve",
  "water_heater",
  "weather",
]);

/** The states that are "not doing anything" for a domain, besides off. */
const RESTING_STATES: Record<string, string[]> = {
  alarm_control_panel: ["disarmed"],
  cover: ["closed"],
  device_tracker: ["not_home"],
  lawn_mower: ["docked", "paused", "idle"],
  lock: ["locked"],
  media_player: ["standby"],
  person: ["not_home"],
  vacuum: ["idle", "docked", "paused"],
  valve: ["closed"],
};

/**
 * The domains whose state is the time they last did something, like a
 * scene or a button. Active unless unavailable: `unknown` only means they
 * never did anything yet. From `src/common/const.ts` in the frontend.
 */
const TIMESTAMP_DOMAINS = new Set([
  "ai_task",
  "button",
  "conversation",
  "datetime",
  "event",
  "image",
  "infrared",
  "input_button",
  "notify",
  "radio_frequency",
  "scene",
  "stt",
  "tag",
  "tts",
  "wake_word",
]);

const domainOf = (entityId: string): string => entityId.split(".", 1)[0];

/** Whether the entity is on, open, playing: doing its thing. */
export const isActive = (stateObj: HassEntity): boolean => {
  const domain = domainOf(stateObj.entity_id);
  const { state } = stateObj;

  if (TIMESTAMP_DOMAINS.has(domain)) {
    return state !== "unavailable";
  }
  if (state === "unavailable" || state === "unknown") {
    return false;
  }

  // An alert that is off is acknowledged, not over.
  if (domain === "alert") {
    return state !== "idle";
  }
  if (state === "off") {
    return false;
  }

  switch (domain) {
    case "plant":
      return state === "problem";
    case "group":
      return ["on", "home", "open", "locked", "problem"].includes(state);
    case "timer":
      return state === "active";
    case "timer_list":
      return state !== "0";
    case "camera":
      return ["streaming", "recording"].includes(state);
  }

  return !RESTING_STATES[domain]?.includes(state);
};

const slug = (value: string): string =>
  value.toLowerCase().replace(/[^a-z0-9]+/g, "_");

/**
 * The colour a button lights up in for this entity, as a CSS value. Nothing
 * when it should not light up: off, unavailable, or a kind of entity Home
 * Assistant does not colour at all.
 */
export const activeColour = (stateObj: HassEntity): string | undefined => {
  const domain = domainOf(stateObj.entity_id);
  if (!COLOURED_DOMAINS.has(domain) || !isActive(stateObj)) {
    return undefined;
  }

  // Most specific first, the order Home Assistant looks them up in.
  const state = slug(stateObj.state);
  const deviceClass = stateObj.attributes.device_class;
  const properties = [
    ...(typeof deviceClass === "string"
      ? [`--state-${domain}-${slug(deviceClass)}-${state}-color`]
      : []),
    `--state-${domain}-${state}-color`,
    `--state-${domain}-active-color`,
    "--state-active-color",
  ];

  return properties.reduceRight<string>(
    (fallback, property) => `var(${property}, ${fallback})`,
    "var(--primary-color)",
  );
};
