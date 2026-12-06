/**
 * One device through the Energy lens, for its focus page: what it uses,
 * gives or reads right now and today, how the energy settings count it,
 * and which one power sensor its hours of today come from.
 *
 * Read the way the room reads each of its devices (`readEnergyDevice`), so
 * the two pages cannot tell another story.
 */
import type { HassEntity, HomeAssistant } from "@spook/shared/hass";
import type {
  XrayEnergy,
  XrayEnergyMeter,
} from "@spook/shared/websocket/xray-energy";
import type { XrayEnergyToday } from "@spook/shared/websocket/xray-energy-today";
import type { PowerHour } from "@spook/shared/websocket/recorder-statistics";
import type { XrayOverview } from "@spook/shared/websocket/xray-overview";
import { partOfToday, sourceMeter, sourcesOn, usesIn } from "./xray-energy";
import { standsFor } from "./xray-energy-home";
import {
  energyLook,
  readEnergyDevice,
  type EnergyOfDevice,
  type EnergyRole,
  type NamedMeter,
} from "./xray-energy-room";

/** How the energy settings count a device, whatever it measures now. */
export interface FocusCounting {
  role: Exclude<EnergyRole, "nothing">;
  /** The name of its one meter in the energy settings, when it has one. */
  countedAs: string | null;
  /** The meter on another device its meter counts in. */
  partOf: NamedMeter | null;
}

export interface FocusEnergy extends FocusCounting {
  now: EnergyOfDevice;
  /** Undefined until Today's first answer, and without statistics. */
  today: EnergyOfDevice | undefined;
  /** Up to when today's statistics go, null when none are compiled yet. */
  until: string | null;
  /**
   * The power sensor its hours of today come from: only for a device the
   * settings count, by exactly one power sensor, so the bars are what it
   * uses and nothing else.
   */
  powerSensor: string | null;
  /** That power sensor is PowerCalc's: its hours and highest are estimates. */
  powerSensorEstimated: boolean;
  /** A number it shows, now or today, is PowerCalc's estimate. */
  estimated: boolean;
  /** Something of its own measures it: a sensor that is not PowerCalc's. */
  measured: boolean;
}

/**
 * How the energy settings count a device and its twins, undefined when it
 * measures nothing they look at, or there are no energy settings at all.
 * From the settings alone: it does not change with a number.
 */
export const focusCounting = (
  deviceId: string,
  overview: XrayOverview,
  energy: XrayEnergy,
): FocusCounting | undefined => {
  if (!energy.set_up) {
    return undefined;
  }

  const stand = standsFor(overview);
  const lead = stand(deviceId);
  const on = (device: string | null) =>
    device !== null && stand(device) === lead;

  // Its meter: on it, or measured by a power sensor on it, like a helper
  // in an area that adds up what one of its sensors says. Not by a
  // source's power sensor: that adds to no one.
  const owns = (meter: XrayEnergyMeter) =>
    on(meter.device) ||
    (usesIn(energy, meter, "now") &&
      energy.sensors.some(
        (sensor) => sensor.entity_id === meter.power && on(sensor.device),
      ));
  // A source's meter, like the grid import also set up as an individual
  // device, is not its counted meter: it reads as the source it is.
  const meters = energy.meters.filter(
    (meter) => owns(meter) && !sourceMeter(energy, meter),
  );
  if (meters.length > 0) {
    const names = new Map(
      overview.devices.map((device) => [device.id, device.name]),
    );
    const byEnergy = new Map(
      energy.meters.map((meter) => [meter.energy, meter]),
    );
    const partOf = partOfToday(energy);
    // The meter its meters count in, on another device: the one above
    // that measures it too.
    const parent = meters
      .map((meter) => byEnergy.get(partOf.get(meter.energy) ?? ""))
      .find((up) => up !== undefined && !owns(up));
    const one = meters.length === 1 ? meters[0]! : undefined;
    return {
      role: "counted",
      countedAs:
        one === undefined
          ? null
          : (one.name ??
            (one.device === null ? undefined : names.get(one.device)) ??
            null),
      partOf:
        parent === undefined
          ? null
          : {
              energy: parent.energy,
              name:
                parent.name ??
                (parent.device === null
                  ? undefined
                  : names.get(parent.device)) ??
                parent.energy,
              area: parent.area,
            },
    };
  }
  if (sourcesOn(energy, on).length > 0) {
    return { role: "source", countedAs: null, partOf: null };
  }
  if (energy.sensors.some((sensor) => on(sensor.device) && !sensor.source)) {
    return { role: "not_counted", countedAs: null, partOf: null };
  }
  return undefined;
};

/** The device classes of what measures power or energy. */
const MEASURING = new Set(["power", "energy"]);

/**
 * Whether a device, or a twin of it, has a sensor that measures power or
 * energy, from what the frontend already holds: the entity registry for
 * whose an entity is, the states for its device class. Sensors only, like
 * the backend's `_async_measuring`: a binary sensor of power says whether
 * there is power, not how much. For when what measures could not be
 * asked: only then does a failed read concern it.
 */
export const measuresPower = (
  deviceId: string,
  overview: XrayOverview,
  hass: Pick<HomeAssistant, "entities" | "states">,
): boolean => {
  const stand = standsFor(overview);
  const lead = stand(deviceId);
  return Object.values(hass.entities).some(
    (entry) =>
      entry.entity_id.startsWith("sensor.") &&
      entry.device_id !== undefined &&
      stand(entry.device_id) === lead &&
      MEASURING.has(
        String(hass.states[entry.entity_id]?.attributes.device_class),
      ),
  );
};

/**
 * Whether its block has a Today: not for a source, which gives the whole
 * home, nor for a device that measures power only. From the settings
 * alone, so Today's statistics are only asked when it shows.
 */
export const hasToday = (
  deviceId: string,
  overview: XrayOverview,
  energy: XrayEnergy,
): boolean => {
  const counting = focusCounting(deviceId, overview, energy);
  if (counting === undefined || counting.role === "source") {
    return false;
  }

  const stand = standsFor(overview);
  const lead = stand(deviceId);
  // Today goes by the device of a meter's energy statistic: a plug that
  // only gives a helper its power used nothing today of its own.
  if (counting.role === "counted") {
    return energy.meters.some(
      (meter) =>
        meter.device !== null &&
        stand(meter.device) === lead &&
        usesIn(energy, meter, "today"),
    );
  }
  return energy.sensors.some(
    (sensor) =>
      sensor.device !== null &&
      stand(sensor.device) === lead &&
      !sensor.source &&
      sensor.kind === "energy",
  );
};

/**
 * Whether its block has Always on: only for a device with a meter the
 * energy settings count, the way `spook/xray/always_on` lists devices. A
 * source's statistic set up as a device too is the source's, never a use.
 * From the settings alone, so the week is only asked when it shows.
 */
export const hasAlwaysOn = (
  deviceId: string,
  overview: XrayOverview,
  energy: XrayEnergy,
): boolean => {
  if (focusCounting(deviceId, overview, energy)?.role !== "counted") {
    return false;
  }

  const stand = standsFor(overview);
  const lead = stand(deviceId);
  return energy.meters.some(
    (meter) =>
      meter.device !== null &&
      stand(meter.device) === lead &&
      usesIn(energy, meter, "today"),
  );
};

/**
 * Read a device for its focus page. `states` for Now; `today` once its
 * first answer is in.
 */
export const readFocusEnergy = (
  deviceId: string,
  overview: XrayOverview,
  energy: XrayEnergy,
  states: Readonly<Record<string, HassEntity>>,
  today?: XrayEnergyToday,
): FocusEnergy | undefined => {
  const counting = focusCounting(deviceId, overview, energy);
  if (counting === undefined) {
    return undefined;
  }

  // Where it is drawn does not matter here: what it counts in is said by
  // `partOf` above, on whatever device that is.
  const nowLook = energyLook(overview, energy, "now", states);
  const now = readEnergyDevice(nowLook, [deviceId], null);
  const todayLook = energyLook(overview, energy, "today", states, today);
  const known = todayLook.todayKnown !== undefined;

  const lead = nowLook.stand(deviceId);
  const powers = new Set(
    energy.meters
      .filter((meter) => {
        const owner = nowLook.ownerOf(meter);
        return (
          meter.power !== null &&
          owner !== null &&
          nowLook.stand(owner) === lead &&
          // A source's power gives or takes: not what a device used.
          usesIn(energy, meter, "now")
        );
      })
      .map((meter) => meter.power!),
  );

  const powerSensor =
    counting.role === "counted" && powers.size === 1 && !now.reads
      ? [...powers][0]!
      : null;
  const ofToday = known
    ? readEnergyDevice(todayLook, [deviceId], null)
    : undefined;
  return {
    ...counting,
    now,
    today: ofToday,
    until: known ? (today?.until ?? null) : null,
    powerSensor,
    powerSensorEstimated: energy.sensors.some(
      (sensor) => sensor.entity_id === powerSensor && sensor.estimated,
    ),
    estimated: now.estimated || (ofToday?.estimated ?? false),
    measured: energy.sensors.some(
      (sensor) =>
        sensor.device !== null &&
        nowLook.stand(sensor.device) === lead &&
        !sensor.source &&
        !sensor.estimated,
    ),
  };
};

/** One bar: an hour of today, and what it averaged, null for no number. */
export interface HourBar {
  hour: number;
  mean: number | null;
  /**
   * When its first row of the recorder starts, null for none. Not always
   * on the hour: in India the recorder's hours start at half past.
   */
  start: number | null;
}

/** Today by the hour: 24 bars, and the highest it measured. */
export interface FocusHours {
  bars: HourBar[];
  /** The highest it measured today, null without a number. */
  highest: number | null;
  /** The hour the highest average is in, for the words. */
  busiest: number | null;
}

/**
 * Today's hours of one power sensor, in the home's time zone. Rows of
 * yesterday are left out: the question asks a little before midnight, so
 * a change of the clock never loses the first hour. Without one row with
 * a number: undefined, no bars and no highest.
 */
export const readHours = (
  rows: readonly PowerHour[] | undefined,
  at: Date,
  timeZone: string | undefined,
): FocusHours | undefined => {
  const day = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
  const hourOf = new Intl.DateTimeFormat("en-GB", {
    timeZone,
    hour: "2-digit",
    hourCycle: "h23",
  });
  const today = day.format(at);
  const bars: HourBar[] = Array.from({ length: 24 }, (_, hour) => ({
    hour,
    mean: null,
    start: null,
  }));

  let highest: number | null = null;
  let found = false;
  // When the clock goes back, two hours of the recorder share one hour of
  // the day: that bar is what they averaged together.
  const means = new Map<number, number[]>();
  for (const row of rows ?? []) {
    const start = new Date(row.start);
    if (day.format(start) !== today) {
      continue;
    }
    const hour = Number(hourOf.format(start)) % 24;
    // A type the recorder has no number of can be missing, not only null.
    if (typeof row.mean === "number") {
      bars[hour]!.start ??= row.start;
      means.set(hour, [...(means.get(hour) ?? []), row.mean]);
      bars[hour]!.mean =
        means.get(hour)!.reduce((sum, mean) => sum + mean, 0) /
        means.get(hour)!.length;
      found = true;
    }
    if (typeof row.max === "number") {
      highest = Math.max(highest ?? row.max, row.max);
      found = true;
    }
  }
  if (!found) {
    return undefined;
  }

  const busiest = bars.reduce<HourBar | undefined>(
    (best, bar) =>
      bar.mean !== null && (best === undefined || bar.mean > best.mean!)
        ? bar
        : best,
    undefined,
  );
  return { bars, highest, busiest: busiest?.hour ?? null };
};

/** The hour it is now, in the home's time zone. */
export const hourNow = (at: Date, timeZone: string | undefined): number =>
  Number(
    new Intl.DateTimeFormat("en-GB", {
      timeZone,
      hour: "2-digit",
      hourCycle: "h23",
    }).format(at),
  ) % 24;
