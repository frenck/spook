/**
 * The icons X-ray draws inside a room: a device by what it is, an entity
 * by its domain, and a group by its name.
 *
 * Named the way Nuxt UI names them. Its scan of the code reads `.vue`
 * files, not this one, so the build lists them (`vite.config.ts`), and
 * fails on a name the set does not have.
 */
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

/** A device or an entity of a domain without its own icon here. */
const FALLBACK = "i-mdi-devices";

/** A hub: devices reach Home Assistant through it. */
const HUB = "i-mdi-access-point";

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
}): string =>
  device.kind === "hub" ? HUB : (DOMAIN_ICONS[device.domain ?? ""] ?? FALLBACK);

export const entityIcon = (domain: string): string =>
  DOMAIN_ICONS[domain] ?? FALLBACK;

/** Every icon of this file, for the build to carry along. */
export const ROOM_ICONS: readonly string[] = [
  ...new Set([
    ...Object.values(DOMAIN_ICONS),
    ...Object.values(GROUP_ICONS),
    FALLBACK,
    HUB,
  ]),
];
