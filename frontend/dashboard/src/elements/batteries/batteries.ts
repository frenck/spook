/**
 * The batteries that need attention, for the batteries card and badge.
 *
 * Which entities are a battery, what is low and what charges is decided
 * the way Home Assistant's own Maintenance view decides it (frontend
 * `src/panels/maintenance/strategies/maintenance-view-strategy.ts` and
 * `findBatteryChargingEntity` in `src/data/entity/entity_registry.ts`):
 *
 * - A battery is a `sensor` or a `binary_sensor` with device class
 *   `battery`. A hidden one is not, like in that view.
 * - A sensor is low at or under the threshold. A binary sensor is low when
 *   it is on.
 * - A device that charges right now is left alone: it has an entity with
 *   device class `battery_charging` that is on.
 *
 * What Spook adds:
 *
 * - The threshold is the user's. 20 percent by default, like that view.
 * - One row per device, however many battery entities it has.
 * - What carries Spook's label is left out: the entity, its device, the
 *   device that device is part of, or its area. The same cascade as
 *   Spook's repairs, see `custom_components/spook/issues/exclusions.py`.
 * - Phones and tablets are left out: the batteries of the companion app,
 *   `mobile_app`. Somebody carries those around and charges them.
 * - Home batteries are never low: the ones of the energy dashboard, which
 *   store solar or grid energy and run down on purpose. Spook says which
 *   those are, see `level.ts`. One that went silent still shows.
 * - A battery that went silent: unavailable for a day. A home that starts,
 *   or an integration that reloads, makes it unavailable for a moment, and
 *   so does a device out of reach for an hour. Neither is a row.
 */
import type { HassEntity, HomeAssistant } from "@spook/shared/hass";
import { deviceAreaId, deviceName } from "../common/devices";

/** Low at or under this percentage, unless the card says otherwise. */
export const DEFAULT_THRESHOLD = 20;

/**
 * How long a battery is unavailable before the card says it went silent.
 *
 * A day: long past a start or a reload, which make every sensor
 * unavailable for a moment. And past what a battery device that sleeps is
 * allowed by its integration before it counts as gone, like six hours for
 * a Zigbee one in ZHA.
 */
export const SILENT_AFTER = 24 * 60 * 60 * 1000;

const MOBILE_APP = "mobile_app";

const HOUR = 60 * 60 * 1000;

/** The device IDs and entity IDs of the home batteries, together. */
export type HomeBatteries = ReadonlySet<string>;

/** One device, or one entity without a device, whose battery needs attention. */
export interface BatteryRow {
  /** The device ID, or the entity ID of a battery without a device. */
  key: string;
  /** The entity more info opens: the level, when there is one. */
  entityId: string;
  /** The device's name, or the entity's without a device. */
  name: string;
  /** The area it is in, when it is in one. */
  area?: string;
  /** The level in percent, when a sensor tells it. */
  level?: number;
  /** Since when nothing was heard, for a battery that went silent. */
  silentSince?: string;
}

/** What the batteries are read with, next to `hass`. */
export interface BatteryOptions {
  /** The ID of Spook's label, or null while there is none. */
  labelId: string | null;
  /** Low at or under this percentage. */
  threshold: number;
  /** Never low, whatever the threshold. None while Spook did not say. */
  homeBatteries?: HomeBatteries;
  /** The time it is now, in milliseconds. */
  now: number;
}

const domainOf = (entityId: string): string =>
  entityId.slice(0, entityId.indexOf("."));

/** Whether it is a battery, the way Home Assistant's Maintenance view says. */
export const isBattery = (stateObj: HassEntity): boolean =>
  stateObj.attributes.device_class === "battery" &&
  ["sensor", "binary_sensor"].includes(domainOf(stateObj.entity_id));

/** Whether it says if a battery charges, like Home Assistant reads it. */
export const isCharging = (stateObj: HassEntity): boolean =>
  stateObj.attributes.device_class === "battery_charging";

/**
 * The area an entity is in, the way Home Assistant counts it: its own, or
 * else its device's (`async_entries_for_area` in Home Assistant), see
 * `deviceAreaId` for the device's.
 */
const effectiveArea = (
  hass: HomeAssistant,
  entityId: string,
): string | undefined => {
  const entry = hass.entities[entityId];
  const device = entry?.device_id ? hass.devices[entry.device_id] : undefined;
  return entry?.area_id ?? deviceAreaId(hass, device);
};

/**
 * Whether Spook's label keeps it out: on the entity, its device, the device
 * that one is part of, or its area. One without a registry entry cannot
 * carry a label, so it never is.
 */
export const isExcluded = (
  hass: HomeAssistant,
  entityId: string,
  labelId: string | null,
): boolean => {
  const entry = hass.entities[entityId];
  if (!labelId || !entry) {
    return false;
  }

  const carries = (labels: string[] | undefined) =>
    labels?.includes(labelId) ?? false;

  if (carries(entry.labels)) {
    return true;
  }

  const device = entry.device_id ? hass.devices[entry.device_id] : undefined;
  if (carries(device?.labels)) {
    return true;
  }

  const parent = device?.parent_device_id
    ? hass.devices[device.parent_device_id]
    : undefined;
  if (carries(parent?.labels)) {
    return true;
  }

  const areaId = effectiveArea(hass, entityId);
  return Boolean(areaId && carries(hass.areas[areaId]?.labels));
};

/**
 * Whether it went silent: unavailable for longer than a day.
 *
 * Unavailable only, not unknown. A battery device that sleeps can go a day
 * or more without a word after Home Assistant started, and is unknown
 * until it wakes. Not a restored one either: that is an entity whose
 * integration is not there, which says nothing about the battery.
 */
const silentSince = (stateObj: HassEntity, now: number): string | undefined =>
  stateObj.state === "unavailable" &&
  stateObj.attributes.restored !== true &&
  now - Date.parse(stateObj.last_changed) >= SILENT_AFTER
    ? stateObj.last_changed
    : undefined;

const levelOf = (stateObj: HassEntity): number | undefined => {
  if (domainOf(stateObj.entity_id) !== "sensor") {
    return undefined;
  }

  const level = Number.parseFloat(stateObj.state);
  return Number.isFinite(level) ? level : undefined;
};

const nameOf = (hass: HomeAssistant, stateObj: HassEntity): string => {
  const deviceId = hass.entities[stateObj.entity_id]?.device_id;
  const name = deviceName(deviceId ? hass.devices[deviceId] : undefined);
  if (name) {
    return name;
  }

  const friendlyName = stateObj.attributes.friendly_name;
  return typeof friendlyName === "string" && friendlyName
    ? friendlyName
    : stateObj.entity_id;
};

const areaOf = (hass: HomeAssistant, entityId: string): string | undefined => {
  const areaId = effectiveArea(hass, entityId);
  return areaId ? hass.areas[areaId]?.name : undefined;
};

/** The battery entities and the charging ones, by device or by entity. */
const byDevice = (hass: HomeAssistant) => {
  const batteries = new Map<string, HassEntity[]>();
  const charging = new Set<string>();

  for (const stateObj of Object.values(hass.states)) {
    const battery = isBattery(stateObj);
    if (!battery && !isCharging(stateObj)) {
      continue;
    }

    const entry = hass.entities[stateObj.entity_id];
    const key = entry?.device_id ?? stateObj.entity_id;

    if (!battery) {
      if (stateObj.state === "on") {
        charging.add(key);
      }
      continue;
    }

    if (entry?.hidden || entry?.platform === MOBILE_APP) {
      continue;
    }

    batteries.set(key, [...(batteries.get(key) ?? []), stateObj]);
  }

  return { batteries, charging };
};

/**
 * The row of one device, from its battery entities, or none when its
 * battery is fine. Every entity that is excluded is left out first. A home
 * battery is never low, so only going silent gives it a row.
 */
const rowOf = (
  hass: HomeAssistant,
  key: string,
  entities: HassEntity[],
  { threshold, now }: BatteryOptions,
  homeBattery: boolean,
): BatteryRow | undefined => {
  const levels = entities.filter((stateObj) => levelOf(stateObj) !== undefined);
  const lowest = levels.sort(
    (first, second) => levelOf(first)! - levelOf(second)!,
  )[0];
  const level = lowest ? levelOf(lowest) : undefined;
  const binaryLow = entities.find(
    (stateObj) =>
      domainOf(stateObj.entity_id) === "binary_sensor" &&
      stateObj.state === "on",
  );

  const base = (stateObj: HassEntity) => ({
    key,
    entityId: stateObj.entity_id,
    name: nameOf(hass, stateObj),
    area: areaOf(hass, stateObj.entity_id),
  });

  if (!homeBattery && lowest && level! <= threshold) {
    return { ...base(lowest), level };
  }

  // A device that says its battery is low, with no level or one above the
  // threshold. The device knows its battery better than a percentage does,
  // so the row says low, not the level.
  if (!homeBattery && binaryLow) {
    return base(binaryLow);
  }

  // Silent only when every battery entity of the device is. One that still
  // reports is the device talking.
  const silent = entities.map((stateObj) => silentSince(stateObj, now));
  if (silent.every(Boolean)) {
    // Last heard when the last of them went quiet.
    const since = (silent as string[]).reduce((latest, time) =>
      Date.parse(time) > Date.parse(latest) ? time : latest,
    );
    const level = entities.find(
      (stateObj) => domainOf(stateObj.entity_id) === "sensor",
    );
    return { ...base(level ?? entities[0]), silentSince: since };
  }

  return undefined;
};

/**
 * Lowest first. Then the ones that say low without a level, then the ones
 * that went silent: less is known of those.
 */
const order = (row: BatteryRow): number =>
  row.level ?? (row.silentSince ? Infinity : Number.MAX_SAFE_INTEGER);

/** Every battery that needs attention, lowest first. */
export const batteryRows = (
  hass: HomeAssistant,
  options: BatteryOptions,
): BatteryRow[] => {
  const { batteries, charging } = byDevice(hass);
  const rows: BatteryRow[] = [];

  for (const [key, entities] of batteries) {
    if (charging.has(key)) {
      continue;
    }

    const kept = entities.filter(
      (stateObj) => !isExcluded(hass, stateObj.entity_id, options.labelId),
    );
    if (!kept.length) {
      continue;
    }

    const homeBattery = Boolean(options.homeBatteries?.has(key));
    const row = rowOf(hass, key, kept, options, homeBattery);
    if (row) {
      rows.push(row);
    }
  }

  return rows.sort(
    (first, second) =>
      order(first) - order(second) || first.name.localeCompare(second.name),
  );
};

/** The icon of a level, the way Home Assistant picks it for a battery. */
export const batteryIcon = (row: BatteryRow): string => {
  if (row.silentSince) {
    return "mdi:battery-unknown";
  }
  if (row.level === undefined) {
    return "mdi:battery-alert";
  }
  if (row.level <= 5) {
    return "mdi:battery-alert-variant-outline";
  }

  const rounded = Math.round(row.level / 10) * 10;
  return rounded >= 100 ? "mdi:battery" : `mdi:battery-${rounded}`;
};

/** The theme's colour for a level, the one Home Assistant gives a battery. */
export const batteryColour = (row: BatteryRow): string => {
  if (row.silentSince) {
    return "var(--disabled-text-color)";
  }
  if (row.level !== undefined && row.level >= 70) {
    return "var(--state-sensor-battery-high-color)";
  }
  if (row.level !== undefined && row.level >= 30) {
    return "var(--state-sensor-battery-medium-color)";
  }

  return "var(--state-sensor-battery-low-color)";
};

/**
 * What decides the rows, so a card works them out again only when one of
 * these changed, not on every state change in the house.
 */
export class BatteryReader {
  private _states?: HomeAssistant["states"];

  private _registries?: unknown[];

  private _options?: string;

  // A new set when they changed, the same one when not: see `level.ts`.
  private _homeBatteries?: HomeBatteries;

  // The battery and charging entities of the last read. A change to one of
  // these, or a new one, is what makes the rows change.
  private _watched = new Set<string>();

  private _rows: BatteryRow[] = [];

  /**
   * When the next battery goes silent, if one is on its way: unavailable,
   * and not for a day yet. Nothing changes in the states then, so the card
   * sets a timer for it.
   */
  public nextSilence?: number;

  /** How often the rows were worked out, for the tests. */
  public reads = 0;

  /**
   * The rows, worked out again only when a battery, a charging entity, a
   * registry, the label, the threshold, the home batteries or the time of
   * silence changed.
   */
  public rows(hass: HomeAssistant, options: BatteryOptions): BatteryRow[] {
    const registries = [hass.entities, hass.devices, hass.areas];
    const optionsKey = `${options.labelId}|${options.threshold}|${this._silenceKey(hass, options.now)}`;

    if (
      this._states !== undefined &&
      optionsKey === this._options &&
      options.homeBatteries === this._homeBatteries &&
      registries.every(
        (registry, index) => registry === this._registries![index],
      ) &&
      !this._batteryChanged(this._states, hass.states)
    ) {
      this._states = hass.states;
      return this._rows;
    }

    this._states = hass.states;
    this._registries = registries;
    this._options = optionsKey;
    this._homeBatteries = options.homeBatteries;
    this._rows = batteryRows(hass, options);
    this._watched = new Set(
      Object.values(hass.states)
        .filter((stateObj) => isBattery(stateObj) || isCharging(stateObj))
        .map((stateObj) => stateObj.entity_id),
    );
    this.nextSilence = this._nextSilence(hass, options.now);
    this.reads++;
    return this._rows;
  }

  /**
   * Whether a battery or a charging entity changed, came or went. Home
   * Assistant hands out the same object for an entity that did not change,
   * so this compares objects, and reads attributes only of those that did.
   */
  private _batteryChanged(
    before: HomeAssistant["states"],
    after: HomeAssistant["states"],
  ): boolean {
    if (before === after) {
      return false;
    }

    let count = 0;
    let arrived = false;
    for (const entityId in after) {
      count++;
      const stateObj = after[entityId];
      if (stateObj === before[entityId]) {
        continue;
      }
      if (!(entityId in before)) {
        arrived = true;
      }
      if (
        this._watched.has(entityId) ||
        isBattery(stateObj) ||
        isCharging(stateObj)
      ) {
        return true;
      }
    }

    // Something went: fewer entities, or as many with one new among them.
    // A battery, if one of those is gone.
    return (
      (arrived || count !== Object.keys(before).length) &&
      [...this._watched].some((entityId) => !(entityId in after))
    );
  }

  /**
   * When a card should look again by itself, with no state change to wake
   * it: when the next battery goes silent, and every full hour while one
   * is, so its "last heard" does not stand still.
   */
  public nextWake(now: number): number | undefined {
    const hourly = this._rows.some((row) => row.silentSince)
      ? Math.floor(now / HOUR + 1) * HOUR
      : undefined;
    const wakes = [this.nextSilence, hourly].filter(
      (at): at is number => at !== undefined,
    );
    return wakes.length ? Math.min(...wakes) : undefined;
  }

  private _nextSilence(hass: HomeAssistant, now: number): number | undefined {
    let next: number | undefined;

    for (const entityId of this._watched) {
      const stateObj = hass.states[entityId];
      if (
        !isBattery(stateObj) ||
        stateObj.state !== "unavailable" ||
        stateObj.attributes.restored === true
      ) {
        continue;
      }

      const at = Date.parse(stateObj.last_changed) + SILENT_AFTER;
      if (at > now && (next === undefined || at < next)) {
        next = at;
      }
    }

    return next;
  }

  /**
   * Which unavailable batteries have gone silent by now. Changes only when
   * one crosses the day, so it keeps the rows as they are until then.
   */
  private _silenceKey(hass: HomeAssistant, now: number): number {
    let silent = 0;
    for (const entityId of this._watched) {
      const stateObj = hass.states[entityId];
      if (stateObj && silentSince(stateObj, now)) {
        silent++;
      }
    }
    return silent;
  }
}
