/**
 * The devices that dropped off, for the unavailable devices card and badge.
 *
 * Spook decides which devices are gone and since when, in the backend: only
 * it can remember that over a restart of Home Assistant, and only it knows
 * which entities are a device's own. See
 * `custom_components/spook/xray/device_availability.py`. What is left here is
 * what the card asks for itself: how long a device has to be gone before it
 * is a row, and how a row reads.
 */
import type { HomeAssistant } from "@spook/shared/hass";
import type { SpookUnavailableDevices } from "@spook/shared/websocket/unavailable-devices-subscribe";
import { areaWorthSaying, deviceAreaName, deviceName } from "../common/devices";

/** How long a device is gone before it is a row, unless the card says otherwise. */
export const DEFAULT_UNAVAILABLE_FOR = 24 * 60 * 60 * 1000;

/**
 * The least a card can ask for. Below a minute, the moment of a reload
 * would be a row, and so would every device of the integration with it.
 */
export const LEAST_UNAVAILABLE_FOR = 60 * 1000;

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;

const SECONDS_PER: Record<string, number> = {
  days: 86400,
  hours: 3600,
  minutes: 60,
  seconds: 1,
};

/**
 * A duration in milliseconds, written the way Home Assistant takes one: an
 * object of `days`, `hours`, `minutes` and `seconds`, what its duration
 * picker gives, or `HH:MM:SS`. Undefined for anything else.
 */
export const toMilliseconds = (duration: unknown): number | undefined => {
  if (typeof duration === "string") {
    const match = /^(\d+):(\d{1,2})(?::(\d{1,2}))?$/.exec(duration.trim());
    if (!match) {
      return undefined;
    }
    const [, hours, minutes, seconds = "0"] = match;
    return (
      (Number(hours) * 3600 + Number(minutes) * 60 + Number(seconds)) * 1000
    );
  }

  if (typeof duration !== "object" || duration === null) {
    return undefined;
  }

  let total = 0;
  for (const [unit, value] of Object.entries(duration)) {
    if (
      !(unit in SECONDS_PER) ||
      typeof value !== "number" ||
      !Number.isFinite(value) ||
      value < 0
    ) {
      return undefined;
    }
    total += value * SECONDS_PER[unit];
  }

  // Every part a number, the whole too big for one: not a duration either.
  return Number.isFinite(total * 1000) ? total * 1000 : undefined;
};

/** Refuses what is not a duration of a minute or more, the way `setConfig` refuses. */
export const checkUnavailableFor = (duration: unknown): void => {
  if (duration === undefined) {
    return;
  }

  const milliseconds = toMilliseconds(duration);
  if (milliseconds === undefined || milliseconds < LEAST_UNAVAILABLE_FOR) {
    throw new Error(
      "unavailable_for is a duration of a minute or more, like 24:00:00",
    );
  }
};

/** One row: a device, with what is behind it, or a whole integration. */
export interface UnavailableRow {
  /** The device ID, or the config entry ID of a whole integration. */
  key: string;
  kind: "device" | "integration";
  /** The device's name, or the integration's. */
  name: string;
  /** The area the device is in, when it says something the name does not. */
  area?: string;
  /** The integration's name, like "MQTT". */
  integration: string;
  /** When Spook saw it go, as an ISO 8601 time. */
  since: string;
  /** The devices behind a hub that went with it, or of the integration. */
  count: number;
  /** Where the label goes on: the device page, or the integration's. */
  path: string;
}

/** The name of an integration, once its title is loaded, else its domain. */
export const integrationTitle = (hass: HomeAssistant, domain: string): string =>
  hass.localize(`component.${domain}.title`) || domain;

/** The integrations the rows name, for loading their titles. */
export const domainsOf = (data: SpookUnavailableDevices): string[] => [
  ...new Set([
    ...data.devices.flatMap((device) => [
      device.domain,
      ...device.behind.map((member) => member.domain),
    ]),
    ...data.integrations.map((integration) => integration.domain),
  ]),
];

/** Whether a device or an integration is gone at least this long by now. */
const goneLongEnough = (since: string, unavailableFor: number, now: number) =>
  now - Date.parse(since) >= unavailableFor;

const deviceRow = (
  hass: HomeAssistant,
  deviceId: string,
  domain: string,
  since: string,
  count: number,
): UnavailableRow => {
  const entry = hass.devices[deviceId];
  const name = deviceName(entry) ?? deviceId;
  return {
    key: deviceId,
    kind: "device",
    name,
    area: areaWorthSaying(name, deviceAreaName(hass, entry)),
    integration: integrationTitle(hass, domain),
    since,
    count,
    path: `/config/devices/device/${deviceId}`,
  };
};

/**
 * The rows, longest gone first, of what is gone at least `unavailableFor`.
 *
 * A group, a hub with what is behind it or a whole integration, is one row
 * once it is gone long enough as a group. Until then, its members that are
 * gone long enough on their own are rows of their own: a device gone for
 * two days does not vanish because its hub went a minute ago.
 *
 * Names and areas come from the registries of the frontend, so a rename
 * shows at once.
 */
export const unavailableRows = (
  hass: HomeAssistant,
  data: SpookUnavailableDevices,
  unavailableFor: number,
  now: number,
): UnavailableRow[] => {
  const rows: UnavailableRow[] = [];
  const longEnough = (since: string) =>
    goneLongEnough(since, unavailableFor, now);

  for (const device of data.devices) {
    if (longEnough(device.since)) {
      rows.push(
        deviceRow(
          hass,
          device.device_id,
          device.domain,
          device.since,
          device.behind.length,
        ),
      );
      continue;
    }

    for (const member of device.behind.filter((item) =>
      longEnough(item.since),
    )) {
      rows.push(
        deviceRow(hass, member.device_id, member.domain, member.since, 0),
      );
    }
  }

  for (const integration of data.integrations) {
    if (longEnough(integration.since)) {
      rows.push({
        key: integration.config_entry_id,
        kind: "integration",
        name: integrationTitle(hass, integration.domain),
        integration: integrationTitle(hass, integration.domain),
        since: integration.since,
        count: integration.devices.length,
        path: `/config/integrations/integration/${integration.domain}`,
      });
      continue;
    }

    for (const member of integration.devices.filter((item) =>
      longEnough(item.since),
    )) {
      rows.push(
        deviceRow(hass, member.device_id, member.domain, member.since, 0),
      );
    }
  }

  return rows.sort(
    (first, second) =>
      Date.parse(first.since) - Date.parse(second.since) ||
      first.name.localeCompare(second.name),
  );
};

/**
 * The longest a browser waits on one timer, about 24.8 days. Longer, and
 * it fires at once. A card that wakes then looks again, and waits the rest.
 */
const LONGEST_WAIT = 2_147_483_647;

/**
 * When a card should look again by itself, with nothing new from Spook:
 * when the next device or group has been gone long enough to be a row, and
 * while there are rows, so their "gone" does not stand still. Every full
 * hour, or every minute while one of them is gone less than an hour, which
 * it says in minutes.
 */
export const nextWake = (
  data: SpookUnavailableDevices | undefined,
  unavailableFor: number,
  now: number,
): number | undefined => {
  if (!data) {
    return undefined;
  }

  const sinces = [
    ...data.devices.flatMap((device) => [
      device.since,
      ...device.behind.map((member) => member.since),
    ]),
    ...data.integrations.flatMap((integration) => [
      integration.since,
      ...integration.devices.map((member) => member.since),
    ]),
  ];
  const times = sinces.map((since) => Date.parse(since) + unavailableFor);
  const coming = times.filter((at) => at > now);
  const shown = sinces.filter(
    (since) => Date.parse(since) + unavailableFor <= now,
  );
  const inMinutes = shown.some((since) => now - Date.parse(since) < HOUR);
  const step = inMinutes ? MINUTE : HOUR;
  const wakes = [
    ...(coming.length ? [Math.min(...coming)] : []),
    ...(shown.length ? [Math.floor(now / step + 1) * step] : []),
  ];

  return wakes.length ? Math.min(...wakes, now + LONGEST_WAIT) : undefined;
};
