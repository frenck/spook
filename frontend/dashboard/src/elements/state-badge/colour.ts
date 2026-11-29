/**
 * The colour of the state badge, picked the way Home Assistant's own entity
 * badge picks it, so the two look the same when no rule holds.
 *
 * Home Assistant does not hand these to a badge, so they are copied from
 * the frontend: `src/common/entity/state_color.ts`,
 * `src/common/entity/color/battery_color.ts`, `src/common/color/compute-color.ts`
 * and `_computeStateColor` in `src/panels/lovelace/badges/hui-entity-badge.ts`.
 * Keep them in step. The colours themselves are the theme's variables, so a
 * theme that changes them changes the badge too.
 */
import type { HassEntity } from "@spook/shared/hass";
import { isActive } from "../action-buttons/state";
import type { StateRule } from "./rules";

/**
 * The colours Home Assistant has a variable for, so a theme decides what
 * they look like. Copied from the frontend,
 * `src/common/color/compute-color.ts`: keep them in step.
 */
const THEME_COLOURS = new Set([
  "primary",
  "accent",
  "red",
  "pink",
  "purple",
  "deep-purple",
  "indigo",
  "blue",
  "light-blue",
  "cyan",
  "teal",
  "green",
  "light-green",
  "lime",
  "yellow",
  "amber",
  "orange",
  "deep-orange",
  "brown",
  "light-grey",
  "grey",
  "dark-grey",
  "blue-grey",
  "black",
  "white",
  "primary-text",
  "secondary-text",
  "disabled",
]);

/** A colour as the colour picker hands it, as a CSS value. */
export const cssColour = (colour: string): string =>
  THEME_COLOURS.has(colour) ? `var(--${colour}-color)` : colour;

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
  "update",
  "vacuum",
  "valve",
  "water_heater",
  "weather",
]);

const domainOf = (entityId: string): string => entityId.split(".", 1)[0];

const slug = (value: string): string =>
  value.toLowerCase().replace(/[^a-z0-9]+/g, "_");

/** The domain of what a group holds, when all of it is one domain. */
const groupDomain = (stateObj: HassEntity): string | undefined => {
  const members = stateObj.attributes.entity_id;
  if (!Array.isArray(members)) {
    return undefined;
  }

  const domains = new Set(members.map((member) => domainOf(String(member))));
  return domains.size === 1 ? [...domains][0] : undefined;
};

/** A battery is high, medium or low by its level. */
const batteryProperty = (state: string): string | undefined => {
  const level = Number(state);
  if (Number.isNaN(level)) {
    return undefined;
  }
  if (level >= 70) {
    return "--state-sensor-battery-high-color";
  }
  if (level >= 30) {
    return "--state-sensor-battery-medium-color";
  }

  return "--state-sensor-battery-low-color";
};

/** The theme variables for a state, most specific first. */
const stateProperties = (stateObj: HassEntity): string[] | undefined => {
  const domain = domainOf(stateObj.entity_id);
  const deviceClass = stateObj.attributes.device_class;

  if (domain === "sensor" && deviceClass === "battery") {
    const property = batteryProperty(stateObj.state);
    if (property) {
      return [property];
    }
  }

  const colouredAs =
    domain === "group" && COLOURED_DOMAINS.has(groupDomain(stateObj) ?? "")
      ? groupDomain(stateObj)!
      : domain;
  if (!COLOURED_DOMAINS.has(colouredAs)) {
    return undefined;
  }

  const stateKey = slug(stateObj.state);
  const activeKey = isActive(stateObj) ? "active" : "inactive";

  return [
    ...(typeof deviceClass === "string"
      ? [`--state-${colouredAs}-${slug(deviceClass)}-${stateKey}-color`]
      : []),
    `--state-${colouredAs}-${stateKey}-color`,
    `--state-${colouredAs}-${activeKey}-color`,
    `--state-${activeKey}-color`,
  ];
};

/** The colour of a state, or nothing for an entity Home Assistant does not colour. */
export const stateColour = (stateObj: HassEntity): string | undefined => {
  if (stateObj.state === "unavailable") {
    return "var(--state-unavailable-color)";
  }

  return stateProperties(stateObj)?.reduceRight<string | undefined>(
    (fallback, property) =>
      `var(${property}${fallback ? `, ${fallback}` : ""})`,
    undefined,
  );
};

/**
 * The colour of a light that can show one, made easier to see the way the
 * entity badge does: a nearly white one is dimmed, a pale one more saturated.
 */
const lightColour = (stateObj: HassEntity): string | undefined => {
  const rgb = stateObj.attributes.rgb_color;
  if (
    domainOf(stateObj.entity_id) !== "light" ||
    !Array.isArray(rgb) ||
    rgb.length !== 3
  ) {
    return undefined;
  }

  const [red, green, blue] = rgb.map(Number);
  const value = Math.max(red, green, blue);
  const chroma = value - Math.min(red, green, blue);
  const sector =
    chroma &&
    (value === red
      ? (green - blue) / chroma
      : value === green
        ? 2 + (blue - red) / chroma
        : 4 + (red - green) / chroma);
  const hue = 60 * (sector < 0 ? sector + 6 : sector);
  let saturation = value && chroma / value;
  let brightness = value;

  if (saturation < 0.1) {
    brightness = 225;
  } else if (saturation < 0.4) {
    saturation = 0.4;
  }

  const channel = (offset: number) => {
    const k = (offset + hue / 60) % 6;
    const level =
      brightness - brightness * saturation * Math.max(Math.min(k, 4 - k, 1), 0);
    return Math.round(Math.min(Math.max(level, 0), 255));
  };

  return `rgb(${channel(5)}, ${channel(3)}, ${channel(1)})`;
};

/**
 * The colour of the badge without a rule. A colour of its own shows only
 * while the entity is on. Without one: the light's own colour, or the
 * colour of the state, or the badge's grey or primary.
 */
export const normalColour = (stateObj: HassEntity, colour?: string): string => {
  const active = isActive(stateObj);
  const chosen = colour && colour !== "state" ? cssColour(colour) : undefined;
  const own = chosen
    ? active
      ? chosen
      : undefined
    : (lightColour(stateObj) ?? stateColour(stateObj));

  return (
    own ?? (active ? "var(--primary-color)" : "var(--state-inactive-color)")
  );
};

/**
 * The colour of the badge while a rule holds. The rule's own, whether the
 * entity is on or not: that it holds is the point. Without one, or with
 * `state`, the badge keeps its normal colour.
 */
export const ruleColour = (
  rule: StateRule,
  stateObj: HassEntity,
  colour?: string,
): string =>
  rule.color && rule.color !== "state"
    ? cssColour(rule.color)
    : normalColour(stateObj, colour);
