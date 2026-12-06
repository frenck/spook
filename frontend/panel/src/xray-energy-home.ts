/**
 * The Energy lens, read for the page: per room what its meters place, how
 * many of its devices measure, and what is not known; for the whole home
 * what it uses, what the meters place, and who uses the most.
 *
 * Now from the states (`xray-energy.ts`), Today from the recorder's
 * statistics (`spook/xray/energy_today`). Both count what the energy
 * settings count, each meter once; sensors the settings do not name are
 * shown in their room, never added up.
 */
import type { HassEntity } from "@spook/shared/hass";
import type {
  XrayEnergy,
  XrayEnergySource,
} from "@spook/shared/websocket/xray-energy";
import type { XrayEnergyToday } from "@spook/shared/websocket/xray-energy-today";
import type { XrayOverview } from "@spook/shared/websocket/xray-overview";
import type { Icon } from "./spook-icons";
import type { DrawnArea, Home } from "./xray";
import { deviceIcon } from "./xray-area-icons";
import {
  devicesNow,
  estimatedDevices,
  powerNow,
  sourcesOn,
  valueOf,
} from "./xray-energy";

/** What the lens looks at: power right now, or energy since midnight. */
export type EnergyWhen = "now" | "today";

/** What the Energy lens shows: Now, Today, or what is always on. */
export type EnergyShows = EnergyWhen | "always_on";

/** One room, or No room yet, as the lens tells it. */
export interface EnergyRoom {
  /** Null for No room yet. */
  area: DrawnArea | null;
  /** A meter of the energy settings is here: the room has a number. */
  counted: boolean;
  /** W now or kWh today; null when not one of its meters has a number. */
  value: number | null;
  /** One of its meters has no number: the value is a lower bound. */
  atLeast: boolean;
  /** The parts of a meter here measured more than it did. */
  partsOver: boolean;
  /** Of what the home uses, from 0 to 1, when both are known. */
  share: number | null;
  /** Its devices with a power or energy sensor, by ID: measured or estimated. */
  measuring: Set<string>;
  /** Of `measuring`, the ones whose number is PowerCalc's estimate. */
  estimated: Set<string>;
  /** How many devices it holds. */
  devices: number;
  /** Its meters without a number: not reachable now, no statistics today. */
  missing: number;
  /** The devices of those meters, by ID: their square is drawn orange. */
  missingDevices: Set<string>;
  /** Its sensors of the kind the lens looks at, that nothing adds up. */
  notCounted: number;
  /** Nothing measures here: no device, no sensor. */
  nothing: boolean;
  /**
   * It measures, but the energy settings name nothing here: no meter of
   * either kind, no device of one, no source. Never without settings.
   */
  notOnDashboard: boolean;
}

/** A device that uses the most, beside the picture. */
export interface EnergyUser {
  id: string;
  name: string;
  /** Its icon, the way the focus page picks it. */
  icon: Icon;
  area: string | null;
  value: number;
  /** One of its meters has no number: the value is a lower bound. */
  atLeast: boolean;
}

/** Where the power of the home comes from right now. */
export interface EnergyFrom {
  key: string;
  type: XrayEnergySource["type"];
  name: string | null;
  /** W; for the grid, below zero is what goes out. Null without a number. */
  value: number | null;
}

export interface EnergyHome {
  when: EnergyWhen;
  setUp: boolean;
  /** What the home uses, null when not known. */
  home: number | null;
  /** The sources without a number, by name, counted as 0. */
  homeMissing: string[];
  placed: number | null;
  placedAtLeast: boolean;
  notPlaced: number | null;
  /** The meters place more than the home uses. */
  over: boolean;
  /** The rooms add up to more than the meters: a part above its meter. */
  partsOver: boolean;
  /** By area ID, null for No room yet. */
  rooms: Map<string | null, EnergyRoom>;
  /** Biggest first, at most three. */
  most: EnergyUser[];
  /** Sources with power, in the order of the energy settings. Now only. */
  from: EnergyFrom[];
  /** Sensors of the kind the lens looks at that nothing adds up. */
  notCounted: { sensors: number; rooms: number };
  /** Rooms where nothing measures. */
  nothing: DrawnArea[];
  /**
   * A room in the picture says at least, or has a meter without a number:
   * only then does the legend say what that means.
   */
  atLeastShown: boolean;
  /** The recorder could not answer. Today only. */
  noStatistics: boolean;
  /** Up to when Today is known, null when nothing is compiled yet. */
  until: string | null;
  /** What went to things that are always on today, kWh. Today only. */
  alwaysOnKwh: number | null;
}

/** Every area of the home, top floor first, then the ones on no floor. */
export const areasOf = (home: Home): DrawnArea[] => [
  ...home.floors.flatMap((floor) => floor.areas),
  ...home.loose,
];

const MOST = 3;

/** The device that stands for a physical thing: twins count once. */
export const standsFor = (overview: XrayOverview) => {
  const twinOf = new Map(
    overview.devices.map((device) => [device.id, device.twin_of ?? device.id]),
  );
  return (id: string) => twinOf.get(id) ?? id;
};

interface Reading {
  value: number | null;
  atLeast: boolean;
  partsOver: boolean;
}

/** What one reading says of each room, by area. */
type Rooms = Map<string | null, Reading>;

const nowRooms = (now: ReturnType<typeof powerNow>): Rooms =>
  new Map(
    [...now.placed.rooms].map(([area, added]) => [
      area,
      {
        value: valueOf(added),
        atLeast: added.atLeast,
        partsOver: added.partsOver,
      },
    ]),
  );

const todayRooms = (today: XrayEnergyToday): Rooms =>
  new Map(
    today.areas.map((room) => [
      room.area,
      {
        value: room.value,
        atLeast: room.at_least,
        partsOver: room.parts_over,
      },
    ]),
  );

/** What a device uses: W now or kWh today, by the device it stands for. */
export interface DeviceUsage {
  value: number;
  /** One of its meters has no number: the value is a lower bound. */
  atLeast: boolean;
  /** The name the energy settings give it, when one named meter counts it. */
  name: string | null;
}

/**
 * What each device uses, by the device it stands for. Twins are one
 * device. Only what the energy settings count as a device's consumption:
 * without settings, nothing uses anything. Now groups them itself;
 * Today's numbers come per device from the backend, the same way.
 */
export const deviceUsage = (
  energy: XrayEnergy,
  stand: (device: string) => string,
  now: ReturnType<typeof powerNow> | undefined,
  today: XrayEnergyToday | undefined,
): Map<string, DeviceUsage> => {
  const usage = new Map<string, DeviceUsage>();
  const use = (
    device: string,
    value: number,
    atLeast: boolean,
    name: string | null,
  ) => {
    const id = stand(device);
    const before = usage.get(id);
    usage.set(
      id,
      before === undefined
        ? { value, atLeast, name }
        : {
            value: before.value + value,
            atLeast: atLeast || before.atLeast,
            // Two of them: no one meter's name says it all.
            name: null,
          },
    );
  };
  if (now) {
    for (const [device, used] of devicesNow(energy, now.watts, stand)) {
      use(device, used.value, used.atLeast, used.name);
    }
  } else if (today?.statistics && energy.set_up) {
    for (const [device, used] of Object.entries(today.devices)) {
      if (used.kwh !== null) {
        use(device, used.kwh, used.at_least, used.name ?? null);
      }
    }
  }
  return usage;
};

/** What a source gives right now, in W; null when nothing of it reads. */
export const sourceNow = (
  source: XrayEnergySource,
  watts: ReadonlyMap<string, number | null>,
): number | null => {
  const flows = Object.entries(source.power_flows);
  if (source.power && (source.type !== "battery" || flows.length === 0)) {
    return watts.get(source.power) ?? null;
  }

  // A battery measured per direction, like the home adds it up: what it
  // gives, minus what it takes. Home Assistant's net sensor for it is
  // unavailable as soon as one direction is.
  const read = (flow: string) =>
    watts.get(source.power_flows[flow] ?? "") ?? null;
  const known = flows.some(([flow]) => read(flow) !== null);
  return known
    ? (read("battery_to_home") ?? 0) +
        (read("battery_to_grid") ?? 0) -
        (read("grid_to_battery") ?? 0) -
        (read("solar_to_battery") ?? 0)
    : null;
};

/**
 * Read the lens for the page. `states` for Now; `today` for Today, which
 * is undefined until its first answer.
 */
export const readEnergyHome = (
  home: Home,
  overview: XrayOverview,
  energy: XrayEnergy,
  when: EnergyWhen,
  states: Readonly<Record<string, HassEntity>>,
  today?: XrayEnergyToday,
): EnergyHome => {
  const stand = standsFor(overview);
  const kind = when === "now" ? "power" : "energy";
  const now = when === "now" ? powerNow(energy, states) : undefined;

  const measuring = new Set(Object.keys(energy.devices).map(stand));
  const estimated = estimatedDevices(energy, kind, stand);

  // A meter without a number, by the room its sensor is in.
  const missingIn = new Map<string | null, number>();
  const missingDevices = new Set<string>();
  for (const meter of energy.meters) {
    const unknown =
      when === "now"
        ? meter.power !== null && (now?.watts.get(meter.power) ?? null) === null
        : (today?.meters[meter.energy]?.kwh ?? null) === null;
    if (unknown && (when === "today" || meter.power !== null)) {
      missingIn.set(meter.area, (missingIn.get(meter.area) ?? 0) + 1);
      if (meter.device !== null) {
        missingDevices.add(stand(meter.device));
      }
    }
  }

  // Sensors nothing adds up, and the sensors there are at all, by room.
  const notCountedIn = new Map<string | null, number>();
  const sensorsIn = new Set<string | null>();
  for (const sensor of energy.sensors) {
    if (sensor.source) {
      continue;
    }
    sensorsIn.add(sensor.area);
    if (sensor.kind === kind && !(energy.set_up && sensor.counted)) {
      notCountedIn.set(sensor.area, (notCountedIn.get(sensor.area) ?? 0) + 1);
    }
  }

  const readings: Rooms = now
    ? nowRooms(now)
    : today && today.statistics
      ? todayRooms(today)
      : new Map();
  const countedIn = new Set(
    energy.set_up
      ? energy.meters
          .filter((meter) => when === "today" || meter.power !== null)
          .map((meter) => meter.area)
      : [],
  );
  const homeValue = now ? now.home : (today?.home ?? null);

  // What the energy settings name, of either kind, whatever the lens looks
  // at: the areas of their meters and sources, a source helper on no
  // device too, and the devices of their meters and of their meters' power
  // sensors. The devices of their sources go by `sourcesOn`, below.
  const namedIn = new Set([
    ...energy.meters.map((meter) => meter.area),
    ...energy.sources
      .filter((source) => source.area !== null)
      .map((source) => source.area),
  ]);
  const sensorDevice = new Map(
    energy.sensors.map((sensor) => [sensor.entity_id, sensor.device]),
  );
  const named = new Set(
    energy.meters
      .flatMap((meter) => [
        meter.device,
        meter.power === null ? null : (sensorDevice.get(meter.power) ?? null),
      ])
      .filter((device) => device !== null)
      .map(stand),
  );

  const roomOf = (
    area: DrawnArea | null,
    deviceIds: readonly string[],
  ): EnergyRoom => {
    const id = area?.id ?? null;
    const reading = readings.get(id);
    const counted = countedIn.has(id);
    const value = counted ? (reading?.value ?? null) : null;
    const inRoom = new Set(
      deviceIds.map(stand).filter((device) => measuring.has(device)),
    );
    const notCounted = notCountedIn.get(id) ?? 0;
    const nothing = inRoom.size === 0 && !counted && !sensorsIn.has(id);
    const leads = new Set(deviceIds.map(stand));
    const here = (device: string | null) =>
      device !== null && leads.has(stand(device));
    return {
      area,
      counted,
      value,
      atLeast: counted && (reading?.atLeast ?? false),
      partsOver: counted && (reading?.partsOver ?? false),
      share:
        value !== null && homeValue !== null && homeValue > 0
          ? Math.min(value / homeValue, 1)
          : null,
      measuring: inRoom,
      estimated: new Set([...inRoom].filter((device) => estimated.has(device))),
      devices: deviceIds.length,
      missing: counted ? (missingIn.get(id) ?? 0) : 0,
      // By the device, not the room the sensor counts in: a sensor can be
      // in another room than its device.
      missingDevices: new Set(
        deviceIds.map(stand).filter((device) => missingDevices.has(device)),
      ),
      notCounted,
      nothing,
      notOnDashboard:
        energy.set_up &&
        !nothing &&
        !namedIn.has(id) &&
        !deviceIds.some((device) => named.has(stand(device))) &&
        // A source on a device here, by any sensor it names.
        sourcesOn(energy, here).length === 0,
    };
  };

  const rooms = new Map<string | null, EnergyRoom>();
  for (const area of areasOf(home)) {
    rooms.set(
      area.id,
      roomOf(
        area,
        area.devices.map((device) => device.id),
      ),
    );
  }
  rooms.set(
    null,
    roomOf(
      null,
      home.noRoom.map((device) => device.id),
    ),
  );

  const names = new Map(overview.devices.map((device) => [device.id, device]));
  const areaOfDevice = new Map<string, string>();
  for (const area of areasOf(home)) {
    for (const device of area.devices) {
      areaOfDevice.set(device.id, area.name);
    }
  }

  const usage = deviceUsage(energy, stand, now, today);
  const most = [...usage]
    .filter(([, used]) => used.value > 0)
    .sort(([, one], [, other]) => other.value - one.value)
    .slice(0, MOST)
    .map(([id, used]) => ({
      id,
      // A channel of a meter that holds more goes by its name.
      name: used.name ?? names.get(id)?.name ?? id,
      icon: deviceIcon(names.get(id) ?? { kind: "device", domain: null }),
      area: areaOfDevice.get(id) ?? null,
      value: used.value,
      atLeast: used.atLeast,
    }));

  const from: EnergyFrom[] = now
    ? energy.sources
        .filter(
          (source) => source.power || Object.keys(source.power_flows).length,
        )
        .map((source, index) => ({
          key: `${source.type}:${index}`,
          type: source.type,
          name: source.name,
          value: sourceNow(source, now.watts),
        }))
    : [];

  const counting = (
    filter: (sensor: XrayEnergy["sensors"][number]) => boolean,
  ) => {
    const sensors = energy.sensors.filter(filter);
    return {
      sensors: sensors.length,
      rooms: new Set(sensors.map((sensor) => sensor.area)).size,
    };
  };

  const placedNow = now?.placedValue ?? null;
  const todayKnown = today?.statistics ? today : undefined;
  return {
    when,
    setUp: energy.set_up,
    home: homeValue,
    homeMissing: now ? now.homeMissing : (todayKnown?.home_missing ?? []),
    placed: now ? placedNow : (todayKnown?.placed ?? null),
    placedAtLeast: now
      ? now.placed.total.atLeast && placedNow !== null
      : (todayKnown?.placed_at_least ?? false),
    notPlaced: now ? now.notPlaced : (todayKnown?.not_placed ?? null),
    over: now ? now.over : (todayKnown?.over ?? false),
    partsOver: [...rooms.values()].some((room) => room.partsOver),
    rooms,
    most,
    from,
    notCounted: counting(
      (sensor) =>
        sensor.kind === kind &&
        !sensor.source &&
        !(energy.set_up && sensor.counted),
    ),
    nothing: areasOf(home).filter((area) => rooms.get(area.id)?.nothing),
    // No room yet is in the picture only when something is in it.
    atLeastShown: [...rooms].some(
      ([id, room]) =>
        (id !== null || home.noRoom.length > 0) &&
        (room.atLeast || room.missingDevices.size > 0),
    ),
    noStatistics: when === "today" && today !== undefined && !today.statistics,
    until: today?.until ?? null,
    alwaysOnKwh: todayKnown?.always_on_kwh ?? null,
  };
};
