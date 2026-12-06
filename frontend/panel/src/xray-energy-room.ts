/**
 * One room through the Energy lens, read for its page: every device in it,
 * what it uses and how that counts, in groups, and in words what is counted
 * once, where, and what is not known.
 *
 * Built on what the whole home reads (`xray-energy-home.ts`): the room's
 * number is the one its tile shows, so the two pages cannot tell another
 * story. A device shows what it measures, never what is left of it after
 * its parts: that rest only counts for the room.
 */
import type { HassEntity } from "@spook/shared/hass";
import type { XrayArea } from "@spook/shared/websocket/xray-area";
import type {
  XrayEnergy,
  XrayEnergyMeter,
  XrayEnergySource,
} from "@spook/shared/websocket/xray-energy";
import type { XrayEnergyToday } from "@spook/shared/websocket/xray-energy-today";
import type { XrayOverview } from "@spook/shared/websocket/xray-overview";
import { readHome } from "./xray";
import { readRoom, type RoomDevice, type RoomGroup } from "./xray-area";
import {
  estimatedDevices,
  partOfNow,
  partOfToday,
  powerNow,
  sourceMeter,
  sourcesOn,
  usesIn,
} from "./xray-energy";
import {
  deviceUsage,
  readEnergyHome,
  sourceNow,
  standsFor,
  type EnergyRoom,
  type EnergyWhen,
} from "./xray-energy-home";

/**
 * How a device counts here: in the energy settings, where the home's
 * energy comes from, measured but on no energy dashboard, or not measured.
 */
export type EnergyRole = "counted" | "source" | "not_counted" | "nothing";

/** A meter, named the way the page says it. */
export interface NamedMeter {
  /** Its energy statistic, which is how the energy settings know it. */
  energy: string;
  name: string;
  /** The area its sensor is in, null for no room yet. */
  area: string | null;
}

export interface EnergyDevice {
  tile: RoomDevice;
  role: EnergyRole;
  /** W now or kWh today, null when it has no number. */
  value: number | null;
  /** One of its meters has no number: the value is a lower bound. */
  atLeast: boolean;
  /** A meter of it in the energy settings has no number: drawn orange. */
  missing: boolean;
  /** Counted, but it measures energy only: no power right now. */
  energyOnly: boolean;
  /** The meter in another room its meters count in. */
  partOf: NamedMeter | null;
  /** For a source: which one. */
  source: XrayEnergySource | null;
  /**
   * The name the energy settings give what it uses, when one named meter
   * counts it: a heat pump on a channel of the grid meter.
   */
  usedAs: string | null;
  /**
   * Its number is what a sensor the settings do not count reads, not what
   * it uses: counted for its energy, its power left out of the settings.
   */
  reads: boolean;
  /** Its number is PowerCalc's estimate, never a measurement. */
  estimated: boolean;
}

/**
 * What the sources of one device give right now, added up, like a hybrid
 * inverter's solar and battery; a battery measured per direction adds up
 * like on the whole home. A home meter measures use, not supply: it only
 * counts on a device with nothing else.
 *
 * A sum with a source missing is a lower bound only when what is missing
 * cannot take: solar. A battery or the grid without a number could take
 * any amount, so then there is no number at all.
 */
const sourcesNow = (
  sources: readonly XrayEnergySource[],
  watts: ReadonlyMap<string, number | null>,
): { value: number | null; atLeast: boolean } => {
  const supplies = sources.filter((source) => source.type !== "home");
  const counted = supplies.length > 0 ? supplies : sources;
  const read = counted.map((source) => ({
    source,
    watts: sourceNow(source, watts),
  }));
  const known = read.filter((each) => each.watts !== null);
  if (known.length === 0) {
    return { value: null, atLeast: false };
  }

  const value = known.reduce((sum, each) => sum + each.watts!, 0);
  const unknown = read.filter((each) => each.watts === null);
  if (unknown.length === 0) {
    return { value, atLeast: false };
  }

  const onlyGives = unknown.every((each) =>
    ["solar", "home"].includes(each.source.type),
  );
  return onlyGives && value >= 0
    ? { value, atLeast: true }
    : { value: null, atLeast: false };
};

/** The groups of the room, in the order they are drawn. */
export type EnergyGroupKey =
  "counted" | `part_of:${string}` | "sources" | "not_counted" | "nothing";

export interface EnergyGroup extends RoomGroup<EnergyGroupKey> {
  role: EnergyRole;
  /** For a group of parts: the meter in another room they are in. */
  partOf: NamedMeter | null;
}

/** Meters here inside one meter in another room. */
export interface CountedInside {
  parent: NamedMeter;
  parts: NamedMeter[];
}

/** A meter here with parts in other rooms. */
export interface CountedHolds {
  meter: NamedMeter;
  parts: NamedMeter[];
}

/** A meter here whose rest is not known: parts of it have no number. */
export interface RestUnknown {
  meter: NamedMeter;
  parts: NamedMeter[];
}

export interface EnergyRoomReading {
  when: EnergyWhen;
  setUp: boolean;
  /** The room, as its tile on the whole home says it. */
  room: EnergyRoom;
  /** What the home uses, for the room's share. */
  home: number | null;
  /** How many things are drawn. */
  count: number;
  devices: EnergyDevice[];
  groups: EnergyGroup[];
  /** Counted once: parts here of a meter elsewhere, by that meter. */
  inside: CountedInside[];
  /** Counted once: meters here with parts elsewhere. */
  holds: CountedHolds[];
  /** Meters here whose rest is not known right now, or today. */
  restUnknown: RestUnknown[];
  /** The device that uses the most here, when one uses anything. */
  most: EnergyDevice | undefined;
}

const ROLE_ORDER: readonly EnergyRole[] = [
  "counted",
  "source",
  "not_counted",
  "nothing",
];

/**
 * What sensors the energy settings do not count read, shown where they
 * sit: the biggest of them, at least that when one has no number. A
 * reading, never what a device uses: never added up, never ranked. The
 * one place that decides whether such a sensor shows its number at all.
 */
export const uncountedReading = (
  sensors: readonly string[],
  values: ReadonlyMap<string, number | null>,
): { value: number | null; atLeast: boolean } => {
  const known = sensors
    .map((sensor) => values.get(sensor) ?? null)
    .filter((value) => value !== null);
  if (known.length === 0) {
    return { value: null, atLeast: false };
  }
  return {
    value: Math.max(...known),
    atLeast: sensors.some(
      (sensor) => values.has(sensor) && values.get(sensor) === null,
    ),
  };
};

/**
 * What every device of one reading is read against, worked out once: the
 * room page reads each of its devices with it, the focus page its one.
 */
export interface EnergyLook {
  energy: XrayEnergy;
  when: EnergyWhen;
  stand: (device: string) => string;
  now: ReturnType<typeof powerNow> | undefined;
  todayKnown: XrayEnergyToday | undefined;
  usage: ReturnType<typeof deviceUsage>;
  meters: ReadonlyMap<string, XrayEnergyMeter>;
  partOf: ReadonlyMap<string, string | null>;
  named: (meter: XrayEnergyMeter) => NamedMeter;
  /** Now only meters with power take part, like on the whole home. */
  takesPart: (meter: XrayEnergyMeter) => boolean;
  /** What a meter measured, null for no number. */
  valueOfMeter: (meter: XrayEnergyMeter) => number | null;
  notCountedToday: ReadonlyMap<string, number>;
  notCountedMissing: ReadonlySet<string>;
  ownerOf: (meter: XrayEnergyMeter) => string | null;
  /** The devices whose number is PowerCalc's, by the device they stand for. */
  estimated: ReadonlySet<string>;
}

/**
 * Work out what the devices of one reading are read against. `states` for
 * Now; `today` for Today, which is undefined until its first answer.
 */
export const energyLook = (
  overview: XrayOverview,
  energy: XrayEnergy,
  when: EnergyWhen,
  states: Readonly<Record<string, HassEntity>>,
  today?: XrayEnergyToday,
): EnergyLook => {
  const stand = standsFor(overview);
  const now = when === "now" ? powerNow(energy, states) : undefined;
  const todayKnown = today?.statistics ? today : undefined;
  const usage = deviceUsage(energy, stand, now, todayKnown);

  const deviceNames = new Map(
    overview.devices.map((device) => [device.id, device.name]),
  );
  const named = (meter: XrayEnergyMeter): NamedMeter => ({
    energy: meter.energy,
    name:
      meter.name ??
      (meter.device === null ? undefined : deviceNames.get(meter.device)) ??
      meter.energy,
    area: meter.area,
  });
  const meters = new Map(energy.meters.map((meter) => [meter.energy, meter]));
  const partOf = when === "now" ? partOfNow(energy) : partOfToday(energy);
  const takesPart = (meter: XrayEnergyMeter) =>
    when === "today" || meter.power !== null;

  const valueOfMeter = (meter: XrayEnergyMeter): number | null =>
    now
      ? meter.power === null
        ? null
        : (now.watts.get(meter.power) ?? null)
      : (todayKnown?.meters[meter.energy]?.kwh ?? null);

  // Energy sensors nothing adds up, today, by the device they stand for:
  // the biggest, and whether one of them has no statistics.
  const notCountedToday = new Map<string, number>();
  const notCountedMissing = new Set<string>();
  if (todayKnown) {
    for (const sensor of energy.sensors) {
      if (sensor.device === null || sensor.source || sensor.kind !== "energy") {
        continue;
      }
      const id = stand(sensor.device);
      const kwh = todayKnown.sensors[sensor.entity_id];
      if (kwh === null || kwh === undefined) {
        notCountedMissing.add(id);
        continue;
      }
      notCountedToday.set(id, Math.max(notCountedToday.get(id) ?? 0, kwh));
    }
  }

  // Whose a meter is: Now by its power sensor's device, which is whose
  // number it adds to; Today by the meter itself. An energy sensor of a
  // helper in an area has no device, its power sensor may have one. A
  // source's power sensor adds to no one: then the meter is its own.
  const sensorDevice = new Map(
    energy.sensors.map((sensor) => [sensor.entity_id, sensor.device]),
  );
  const ownerOf = (meter: XrayEnergyMeter): string | null =>
    (now && usesIn(energy, meter, "now")
      ? sensorDevice.get(meter.power!)
      : undefined) ?? meter.device;

  return {
    energy,
    when,
    stand,
    now,
    todayKnown,
    usage,
    meters,
    partOf,
    named,
    takesPart,
    valueOfMeter,
    notCountedToday,
    notCountedMissing,
    ownerOf,
    estimated: estimatedDevices(
      energy,
      when === "now" ? "power" : "energy",
      stand,
    ),
  };
};

/** One device read through the Energy lens: all of it but its tile. */
export type EnergyOfDevice = Omit<EnergyDevice, "tile">;

/**
 * Read one device, by itself and its twins: how it counts, and what it
 * uses, gives or reads. `areaId` is where it is drawn: a meter in another
 * room it counts in is said by name.
 */
export const readEnergyDevice = (
  look: EnergyLook,
  ids: readonly string[],
  areaId: string | null,
): EnergyOfDevice => {
  const { energy, when, stand, now, todayKnown, usage, meters, partOf } = look;
  const kind = when === "now" ? "power" : "energy";

  // By the device each stands for: a twin in another room is the same
  // thing, and its meters are this device's, like its number is.
  const leads = new Set(ids.map(stand));
  const on = (device: string | null) =>
    device !== null && leads.has(stand(device));

  // A source's meter, like the grid import also set up as an individual
  // device, is not what the device uses: the device reads as the source.
  const itsMeters = energy.set_up
    ? energy.meters.filter(
        (meter) => on(look.ownerOf(meter)) && !sourceMeter(energy, meter),
      )
    : [];
  // Only what it uses in this reading: a consumption statistic with the
  // grid's power sensor uses today, not right now.
  const taking = itsMeters.filter(
    (meter) => look.takesPart(meter) && usesIn(energy, meter, when),
  );
  const sources = sourcesOn(energy, on);
  const sensors = energy.sensors.filter(
    (sensor) => on(sensor.device) && !sensor.source,
  );

  let role: EnergyRole = "nothing";
  if (itsMeters.length > 0) {
    role = "counted";
  } else if (sources.length > 0) {
    role = "source";
  } else if (sensors.length > 0) {
    role = "not_counted";
  }

  let value: number | null = null;
  let atLeast = false;
  let used = false;
  let reads = false;
  const names: (string | null)[] = [];
  if (role === "counted") {
    for (const lead of leads) {
      const its = usage.get(lead);
      if (its !== undefined) {
        value = (value ?? 0) + its.value;
        atLeast ||= its.atLeast;
        used = true;
        names.push(its.name);
      }
    }
    // Counted for its energy only, with a power sensor the settings
    // leave out: what that reads shows, it never uses.
    if (now && taking.length === 0 && value === null) {
      ({ value, atLeast } = uncountedReading(
        sensors
          .filter((sensor) => sensor.kind === "power")
          .map((sensor) => sensor.entity_id),
        now.watts,
      ));
      reads = value !== null;
    }
  } else if (role === "not_counted") {
    // What it reads, where it sits: never what it uses.
    ({ value, atLeast } = now
      ? uncountedReading(
          sensors
            .filter((sensor) => sensor.kind === "power")
            .map((sensor) => sensor.entity_id),
          now.watts,
        )
      : uncountedReading([...leads], look.notCountedToday));
    // One of its energy sensors without statistics today: what the
    // others read is a lower bound.
    atLeast ||=
      value !== null &&
      !now &&
      [...leads].some((lead) => look.notCountedMissing.has(lead));
    // A device the energy settings do not count, of the other kind
    // only, measures nothing this lens looks at.
    if (!sensors.some((sensor) => sensor.kind === kind)) {
      role = "nothing";
    }
  } else if (role === "source" && now) {
    ({ value, atLeast } = sourcesNow(sources, now.watts));
  }

  // Only once there is something to read: before Today's first answer
  // nothing has a number, and nothing is missing either. A meter
  // without a number that a known one covers leaves nothing out: what
  // the device uses says so itself.
  const missing =
    role === "counted" &&
    (now !== undefined || todayKnown !== undefined) &&
    taking.some((meter) => look.valueOfMeter(meter) === null) &&
    (!used || atLeast);
  const outside = taking
    .map((meter) => meters.get(partOf.get(meter.energy) ?? ""))
    .find((parent) => parent !== undefined && parent.area !== areaId);

  return {
    usedAs: names.length === 1 ? names[0]! : null,
    reads,
    // Only a number says so: a device that measures nothing here, or a
    // source, has no estimate to tell.
    estimated:
      (role === "counted" || role === "not_counted") &&
      value !== null &&
      [...leads].some((lead) => look.estimated.has(lead)),
    role,
    value,
    atLeast,
    missing,
    energyOnly:
      role === "counted" &&
      when === "now" &&
      taking.length === 0 &&
      value === null,
    partOf: outside ? look.named(outside) : null,
    // What it gives says how it reads: a home meter is no supply.
    source:
      sources.find((source) => source.type !== "home") ?? sources[0] ?? null,
  };
};

/**
 * Read one room for its page. `states` for Now; `today` for Today, which
 * is undefined until its first answer.
 */
export const readEnergyRoom = (
  answer: XrayArea,
  overview: XrayOverview,
  energy: XrayEnergy,
  when: EnergyWhen,
  states: Readonly<Record<string, HassEntity>>,
  today?: XrayEnergyToday,
): EnergyRoomReading => {
  const areaId = answer.area?.id ?? null;
  const drawn = readRoom(answer, overview);
  const homeReading = readEnergyHome(
    readHome(overview),
    overview,
    energy,
    when,
    states,
    today,
  );
  const look = energyLook(overview, energy, when, states, today);
  const { now, todayKnown, meters, partOf, named, takesPart, valueOfMeter } =
    look;

  const devices: EnergyDevice[] = [];
  for (const group of drawn.groups) {
    for (const tile of group.devices) {
      devices.push({
        tile,
        ...readEnergyDevice(
          look,
          [tile.id, ...tile.twins.map((twin) => twin.id)],
          areaId,
        ),
      });
    }
  }

  // The groups: what counts here, then per meter elsewhere what counts in
  // it, then the sources, what nothing adds up, and what measures nothing.
  const byName = (first: EnergyDevice, second: EnergyDevice) =>
    first.tile.name.localeCompare(second.tile.name);
  const groups: EnergyGroup[] = [];
  for (const role of ROLE_ORDER) {
    const ofRole = devices.filter((device) => device.role === role);
    if (role !== "counted") {
      if (ofRole.length > 0) {
        groups.push({
          key: role === "source" ? "sources" : role,
          role,
          partOf: null,
          devices: ofRole.sort(byName).map((device) => device.tile),
        });
      }
      continue;
    }

    const own = ofRole.filter((device) => device.partOf === null);
    if (own.length > 0) {
      groups.push({
        key: "counted",
        role,
        partOf: null,
        devices: own.sort(byName).map((device) => device.tile),
      });
    }
    const parents = new Map<string, NamedMeter>();
    for (const device of ofRole) {
      if (device.partOf !== null) {
        parents.set(device.partOf.energy, device.partOf);
      }
    }
    for (const parent of parents.values()) {
      groups.push({
        key: `part_of:${parent.energy}`,
        role,
        partOf: parent,
        devices: ofRole
          .filter((device) => device.partOf?.energy === parent.energy)
          .sort(byName)
          .map((device) => device.tile),
      });
    }
  }

  // Counted once, in words: both ways, and what is not known.
  const here = energy.set_up
    ? energy.meters.filter((meter) => meter.area === areaId && takesPart(meter))
    : [];
  const insideBy = new Map<string, CountedInside>();
  for (const meter of here) {
    const parent = meters.get(partOf.get(meter.energy) ?? "");
    if (parent === undefined || parent.area === areaId) {
      continue;
    }
    const entry = insideBy.get(parent.energy) ?? {
      parent: named(parent),
      parts: [],
    };
    entry.parts.push(named(meter));
    insideBy.set(parent.energy, entry);
  }

  const partsOf = (meter: XrayEnergyMeter) =>
    energy.meters.filter(
      (part) => takesPart(part) && partOf.get(part.energy) === meter.energy,
    );
  const holds: CountedHolds[] = [];
  const restUnknown: RestUnknown[] = [];
  for (const meter of here) {
    const parts = partsOf(meter);
    const elsewhere = parts.filter((part) => part.area !== areaId);
    if (elsewhere.length > 0) {
      holds.push({ meter: named(meter), parts: elsewhere.map(named) });
    }
    // Its own number is known, one of its parts has none: what is left of
    // it here is not known.
    const unknown = parts.filter((part) => valueOfMeter(part) === null);
    if (
      (now || todayKnown) &&
      valueOfMeter(meter) !== null &&
      unknown.length > 0
    ) {
      restUnknown.push({ meter: named(meter), parts: unknown.map(named) });
    }
  }

  // Only what the energy settings count uses anything: a sensor they do
  // not count can be a stove's heat or a phase of the grid meter.
  const most = devices
    .filter(
      (device) =>
        device.role === "counted" &&
        !device.reads &&
        device.value !== null &&
        device.value > 0,
    )
    .sort((first, second) => second.value! - first.value!)[0];

  return {
    when,
    setUp: energy.set_up,
    // The page asks the area and the overview together: an area that is
    // not in the overview yet has nothing counted.
    room: homeReading.rooms.get(areaId) ?? {
      area: null,
      counted: false,
      value: null,
      atLeast: false,
      partsOver: false,
      share: null,
      measuring: new Set(),
      estimated: new Set(),
      devices: drawn.count,
      missing: 0,
      missingDevices: new Set(),
      notCounted: 0,
      nothing: true,
      notOnDashboard: false,
    },
    home: homeReading.home,
    count: drawn.count,
    devices,
    groups,
    inside: [...insideBy.values()],
    holds,
    restUnknown,
    most,
  };
};
