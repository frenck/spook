/**
 * The icons X-ray draws inside a room: a device by what it is, an entity
 * by its domain, and a group by its name.
 *
 * Named the way Nuxt UI names them, which the build finds in the code. A
 * device Spook's own set draws better is one of its icons instead.
 */
import alarmKeypad from "virtual:spook-icon/alarm-keypad";
import contactSensor from "virtual:spook-icon/contact-sensor";
import leakSensor from "virtual:spook-icon/leak-sensor";
import motorizedValve from "virtual:spook-icon/motorized-valve";
import presenceSensor from "virtual:spook-icon/presence-sensor";
import radioGateway from "virtual:spook-icon/radio-gateway";
import vibrationSensor from "virtual:spook-icon/vibration-sensor";
import { spookIcon, type Icon } from "./spook-icons";
import type { GroupKey } from "./xray-area";

/** What a device is, by its main domain. */
const DOMAIN_ICONS: Readonly<Record<string, string>> = {
  alarm_control_panel: "i-mdi-shield-home-outline",
  binary_sensor: "i-mdi-checkbox-blank-circle-outline",
  button: "i-mdi-gesture-tap-button",
  camera: "i-mdi-cctv",
  climate: "i-mdi-thermostat",
  cover: "i-mdi-window-shutter",
  event: "i-mdi-gesture-double-tap",
  fan: "i-mdi-fan",
  humidifier: "i-mdi-air-humidifier",
  lawn_mower: "i-mdi-robot-mower-outline",
  light: "i-mdi-lightbulb-outline",
  lock: "i-mdi-lock-outline",
  media_player: "i-mdi-cast",
  number: "i-mdi-ray-vertex",
  remote: "i-mdi-remote",
  select: "i-mdi-format-list-bulleted",
  sensor: "i-mdi-eye-outline",
  siren: "i-mdi-alarm-light-outline",
  switch: "i-mdi-toggle-switch-variant",
  update: "i-mdi-package-up",
  vacuum: "i-mdi-robot-vacuum",
  valve: "i-mdi-valve",
  water_heater: "i-mdi-water-boiler",
};

/**
 * A device, where the icon of its domain pictures the entity, not the thing
 * on the wall: an alarm panel is a keypad, a valve has a motor on it.
 */
const DEVICE_ICONS: Readonly<Record<string, Icon>> = {
  alarm_control_panel: spookIcon("alarm-keypad", alarmKeypad),
  valve: spookIcon("motorized-valve", motorizedValve),
};

/**
 * A sensor, by what it senses: a motion sensor and a door contact are both
 * binary sensors, and look nothing alike.
 */
const CONTACT = spookIcon("contact-sensor", contactSensor);
const PRESENCE = spookIcon("presence-sensor", presenceSensor);
const SENSING_ICONS: Readonly<Record<string, Readonly<Record<string, Icon>>>> =
  {
    binary_sensor: {
      motion: "i-mdi-motion-sensor",
      occupancy: PRESENCE,
      presence: PRESENCE,
      door: CONTACT,
      garage_door: CONTACT,
      opening: CONTACT,
      window: CONTACT,
      moisture: spookIcon("leak-sensor", leakSensor),
      smoke: "i-mdi-smoke-detector",
      vibration: spookIcon("vibration-sensor", vibrationSensor),
    },
    sensor: {
      temperature: "i-mdi-thermometer",
      humidity: "i-mdi-water-percent",
      illuminance: "i-mdi-brightness-5",
      energy: "i-mdi-meter-electric-outline",
      power: "i-mdi-meter-electric-outline",
      gas: "i-mdi-meter-gas-outline",
      water: "i-mdi-water-outline",
    },
  };

/** A device or an entity of a domain without its own icon here. */
const FALLBACK = "i-mdi-devices";

/** A hub: devices reach Home Assistant through it. */
const HUB = spookIcon("radio-gateway", radioGateway);

export const GROUP_ICONS: Readonly<Record<GroupKey, string>> = {
  lights: "i-mdi-lightbulb-group-outline",
  media: "i-mdi-play-box-multiple-outline",
  climate: "i-mdi-thermostat",
  covers: "i-mdi-window-shutter",
  security: "i-mdi-shield-home-outline",
  appliances: "i-mdi-robot-vacuum",
  switches: "i-mdi-toggle-switch-variant",
  sensors: "i-mdi-motion-sensor",
  hubs: "i-mdi-access-point",
  other: "i-mdi-dots-horizontal",
};

export const deviceIcon = (device: {
  kind: string;
  domain: string | null;
  device_class?: string | null;
}): Icon => {
  if (device.kind === "hub") {
    return HUB;
  }

  const domain = device.domain ?? "";
  return (
    SENSING_ICONS[domain]?.[device.device_class ?? ""] ??
    DEVICE_ICONS[domain] ??
    DOMAIN_ICONS[domain] ??
    FALLBACK
  );
};

export const entityIcon = (domain: string): string =>
  DOMAIN_ICONS[domain] ?? FALLBACK;
