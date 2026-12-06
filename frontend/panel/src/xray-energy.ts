/**
 * What the home uses right now, added up in the browser from the states.
 *
 * Never through X-ray's tick: power changes every second, and a tick asks
 * the whole answer again. `spook/xray/energy` says which sensors count and
 * where; the states say how much. The same sums as the backend's, ported
 * from `custom_components/spook/xray_energy.py` (`power_in_watts`,
 * `place`, `home_flows`, `home_use`). Both read their cases from one table,
 * `tests/xray_energy_cases.json`, so the two cannot drift apart.
 *
 * So the page says what the energy dashboard says: each meter once, a home
 * meter as the answer, a source without a number as 0. Only where nothing
 * has a number, X-ray says it does not know, where the dashboard says 0.
 */
import type { HassEntity } from "@spook/shared/hass";
import type {
  XrayEnergy,
  XrayEnergyMeter,
  XrayEnergySource,
} from "@spook/shared/websocket/xray-energy";

/** In W, by the units Home Assistant's power converter knows. */
const IN_WATTS: Readonly<Record<string, number>> = {
  W: 1,
  mW: 0.001,
  kW: 1_000,
  MW: 1_000_000,
  GW: 1_000_000_000,
  TW: 1_000_000_000_000,
  "BTU/h": 0.29307107,
};

// What Python's `float` reads, and nothing more: JavaScript's `Number` also
// takes "" as 0 and "0x10" as 16, which a sensor never means. Like Python,
// an underscore may sit between two digits: "1_000" is 1000.
const DIGITS = String.raw`\d+(?:_\d+)*`;
const A_NUMBER = new RegExp(
  String.raw`^\s*[+-]?(${DIGITS}(\.(${DIGITS})?)?|\.${DIGITS})([eE][+-]?${DIGITS})?\s*$`,
);

/**
 * The power a sensor measures now in W, null when it says none.
 *
 * Unavailable, unknown or not a number is no power at all, not 0 W, and so
 * is nan or inf. A unit that is not one of power is none either.
 */
export const wattsOf = (state: HassEntity | undefined): number | null => {
  if (!state || !A_NUMBER.test(state.state)) {
    return null;
  }

  const factor = IN_WATTS[String(state.attributes.unit_of_measurement)];
  if (factor === undefined) {
    return null;
  }

  const watts = Number(state.state.split("_").join("")) * factor;
  return Number.isFinite(watts) ? watts : null;
};

/** A sum of meters, and whether one of them had nothing to give. */
export interface Added {
  value: number;
  /** One of them had no number: the value is a lower bound. */
  atLeast: boolean;
  /** The parts of a meter in it measured more than the meter did. */
  partsOver: boolean;
  /** One of them gave a number. */
  known: boolean;
}

const nothingAdded = (): Added => ({
  value: 0,
  atLeast: false,
  partsOver: false,
  known: false,
});

const add = (added: Added, value: number | null) => {
  if (value === null) {
    added.atLeast = true;
  } else {
    added.value += value;
    added.known = true;
  }
};

/** A sum for the page: null when not one meter gave a number, never 0. */
export const valueOf = (added: Added): number | null =>
  !added.known && added.atLeast ? null : added.value;

/** A meter, as far as placing it goes. */
export interface Placeable {
  energy: string;
  area: string | null;
}

export interface Placed {
  /** The rest of each meter: what it measured minus its parts. */
  rests: Map<string, number | null>;
  /** By area, null for the meters in no room. */
  rooms: Map<string | null, Added>;
  /** What the meters at the top add up to: what the energy dashboard counts. */
  total: Added;
  /** The meters whose parts measured more than they did. */
  partsOver: Set<string>;
}

/**
 * Place what each meter measured in its room, each part once.
 *
 * `values` holds what each meter that takes part measured, null for one
 * that had nothing to give. `partOf` holds the meter each counts inside. A
 * room gets the rest of each of its meters, so a part counts in its own
 * room and only the rest at its parent. A rest below zero is zero, and the
 * meter and its room say `partsOver`. A part with nothing to give makes its
 * parent's rest not known: whatever it used is in there.
 */
export const place = (
  meters: readonly Placeable[],
  values: ReadonlyMap<string, number | null>,
  partOf: ReadonlyMap<string, string | null>,
): Placed => {
  const takingPart = meters.filter((meter) => values.has(meter.energy));
  const inside = new Map<string, Added>();
  const insideOf = (energy: string) => {
    let added = inside.get(energy);
    if (!added) {
      added = nothingAdded();
      inside.set(energy, added);
    }
    return added;
  };

  const total = nothingAdded();
  for (const meter of takingPart) {
    const value = values.get(meter.energy) ?? null;
    const parent = partOf.get(meter.energy) ?? null;
    if (parent === null) {
      add(total, value);
      continue;
    }

    add(insideOf(parent), value);
    if (value !== null) {
      alsoOffAbove(insideOf, values, partOf, parent, value);
    }
  }

  const rests = new Map<string, number | null>();
  const rooms = new Map<string | null, Added>();
  const partsOver = new Set<string>();
  for (const meter of takingPart) {
    const value = values.get(meter.energy) ?? null;
    const parts = inside.get(meter.energy) ?? nothingAdded();
    const rest =
      value === null || parts.atLeast ? null : Math.max(value - parts.value, 0);
    rests.set(meter.energy, rest);

    let room = rooms.get(meter.area);
    if (!room) {
      room = nothingAdded();
      rooms.set(meter.area, room);
    }
    add(room, rest);

    if (value !== null && parts.value > value) {
      partsOver.add(meter.energy);
      room.partsOver = true;
    }
  }

  return { rests, rooms, total, partsOver };
};

/**
 * Take a part off the meters above a parent that has no number.
 *
 * What the part measured is in its parent, and so in the parent's parent:
 * with the parent's number missing, it comes off the nearest one above that
 * has one. Else the part counts twice.
 */
const alsoOffAbove = (
  insideOf: (energy: string) => Added,
  values: ReadonlyMap<string, number | null>,
  partOf: ReadonlyMap<string, string | null>,
  parent: string,
  value: number,
) => {
  const seen = new Set([parent]);
  let up: string | null = parent;
  // A meter not taking part has a number as far as this goes: the walk ends.
  while (up !== null && values.has(up) && values.get(up) === null) {
    up = partOf.get(up) ?? null;
    if (up === null || seen.has(up)) {
      return;
    }
    seen.add(up);
    insideOf(up).value += value;
  }
};

/** The flows of the home, in one unit. Null is a meter the settings lack. */
interface Flows {
  fromGrid: number | null;
  toGrid: number | null;
  solar: number | null;
  fromBattery: number;
  toBattery: number;
  measured: Map<string, number> | null;
  home: number | null;
}

/** The battery flows measured per direction, by the energy dashboard's name. */
const BATTERY_FLOWS = [
  "grid_to_battery",
  "solar_to_battery",
  "battery_to_home",
  "battery_to_grid",
];

/** Enough to tell what the home uses by, once one of them has a number. */
const TELLING = new Set(["home", "from_grid", "to_grid", "solar"]);

type Part = readonly [part: string, value: number | null];

/** What the home used: the frontend's `computeConsumptionSingle`, never below zero. */
const homeUse = (flows: Flows): number => {
  if (flows.home !== null) {
    return Math.max(flows.home, 0);
  }

  const fromGrid = Math.max(flows.fromGrid ?? 0, 0);
  const toGrid = Math.max(flows.toGrid ?? 0, 0);
  const solar = Math.max(flows.solar ?? 0, 0);
  let fromBattery = Math.max(flows.fromBattery, 0);
  let toBattery = Math.max(flows.toBattery, 0);

  if (flows.measured) {
    const flow = (name: string) => Math.max(flows.measured?.get(name) ?? 0, 0);
    // A battery flow over a meter the settings do not have stays out.
    toBattery +=
      (flows.fromGrid !== null ? flow("grid_to_battery") : 0) +
      (flows.solar !== null ? flow("solar_to_battery") : 0);
    fromBattery +=
      flow("battery_to_home") +
      (flows.toGrid !== null ? flow("battery_to_grid") : 0);
  }

  return Math.max(fromGrid + solar + fromBattery - toGrid - toBattery, 0);
};

const flowsOf = (parts: readonly Part[]): Flows => {
  const totals = new Map<string, number>();
  for (const [part, value] of parts) {
    totals.set(part, (totals.get(part) ?? 0) + (value ?? 0));
  }

  const net = totals.get("battery_net") ?? 0;
  const measured = new Map(
    BATTERY_FLOWS.filter((flow) => totals.has(flow)).map(
      (flow) => [flow, totals.get(flow)!] as const,
    ),
  );
  return {
    fromGrid: totals.get("from_grid") ?? null,
    toGrid: totals.get("to_grid") ?? null,
    solar: totals.get("solar") ?? null,
    fromBattery: (totals.get("from_battery") ?? 0) + Math.max(net, 0),
    toBattery: (totals.get("to_battery") ?? 0) + Math.max(-net, 0),
    measured: measured.size > 0 ? measured : null,
    home: totals.get("home") ?? null,
  };
};

/** The parts one power number of a source plays, by its sign. */
const signedParts = (type: string, value: number | null): Part[] => {
  if (value === null) {
    return signedParts(type, 0).map(([part]) => [part, null] as const);
  }
  switch (type) {
    case "grid":
      return [
        ["from_grid", Math.max(value, 0)],
        ["to_grid", Math.max(-value, 0)],
      ];
    case "solar":
      return [["solar", Math.max(value, 0)]];
    case "battery":
      return [["battery_net", value]];
    default:
      return [["home", value]];
  }
};

/**
 * The parts a source plays in the home's power now, the way the energy
 * dashboard's power view reads them. A power sensor without a number goes
 * into `missing`, and counts as 0; a home meter without one is left out.
 */
const powerParts = (
  source: Pick<XrayEnergySource, "type" | "power" | "power_flows">,
  watts: ReadonlyMap<string, number | null>,
  missing: string[],
): Part[] => {
  const read = (entityId: string) => {
    const value = watts.get(entityId) ?? null;
    if (value === null) {
      missing.push(entityId);
    }
    return value;
  };

  const flows = Object.entries(source.power_flows);
  if (source.type === "battery" && flows.length > 0) {
    return flows.map(
      ([flow, entityId]) => [flow, Math.max(read(entityId) ?? 0, 0)] as const,
    );
  }
  if (!source.power) {
    return [];
  }

  const value = read(source.power);
  if (value === null && source.type === "home") {
    return [];
  }
  return signedParts(source.type, value);
};

/**
 * What the home uses now, the energy dashboard's way, and the power sensors
 * of the sources that had no number. Null when not one grid, sun or home
 * meter has a number: a home whose meters say nothing does not use nothing.
 */
export const homePower = (
  sources: readonly Pick<XrayEnergySource, "type" | "power" | "power_flows">[],
  watts: ReadonlyMap<string, number | null>,
): { home: number | null; missing: string[] } => {
  const missing: string[] = [];
  const parts = sources.flatMap((source) => powerParts(source, watts, missing));
  const told = parts.some(
    ([part, value]) => TELLING.has(part) && value !== null,
  );
  return { home: told ? homeUse(flowsOf(parts)) : null, missing };
};

/** What the home and each room use right now. */
export interface PowerNow {
  /** Null when no power tells it, or the energy settings are not set up. */
  home: number | null;
  /** The power sensors of the sources without a number, counted as 0. */
  homeMissing: string[];
  placed: Placed;
  /** What the meters place in all, null when not one has a number. */
  placedValue: number | null;
  /** What the home uses that no meter places, never below zero. */
  notPlaced: number | null;
  /** The meters place more than the home uses. */
  over: boolean;
  /** The power of every power sensor in the answer, in W. */
  watts: Map<string, number | null>;
}

/**
 * The nearest meter up from one that takes part, or null. A port of
 * `nearest_up` in `xray_energy.py`: a meter that does not take part, like
 * one without power, is stepped over to the one above it, and a meter
 * whose chain comes back round to itself is at the top.
 */
const nearestUp = (
  includedIn: ReadonlyMap<string, string | null>,
  start: string,
  takesPart: ReadonlySet<string>,
): string | null => {
  const seen = new Set([start]);
  let nearest: string | null = null;
  let current = includedIn.get(start) ?? null;
  while (current !== null && includedIn.has(current) && !seen.has(current)) {
    if (nearest === null && takesPart.has(current)) {
      nearest = current;
    }
    seen.add(current);
    current = includedIn.get(current) ?? null;
  }
  return current === start ? null : nearest;
};

/**
 * The meter each meter counts in today, as the backend works out its
 * `part_of_today`: the nearest one up that the energy settings have.
 */
export const partOfToday = (energy: XrayEnergy): Map<string, string | null> => {
  const includedIn = new Map(
    energy.meters.map((meter) => [meter.energy, meter.included_in]),
  );
  const all = new Set(energy.meters.map((meter) => meter.energy));
  return new Map(
    energy.meters.map((meter) => [
      meter.energy,
      nearestUp(includedIn, meter.energy, all),
    ]),
  );
};

/**
 * The meter each meter with power counts in right now, as the backend
 * works out its `part_of_now`: walking `included_in` up to the nearest
 * meter with power. By the energy statistic, so two meters on the same
 * power sensor stay two meters.
 */
export const partOfNow = (energy: XrayEnergy): Map<string, string | null> => {
  const includedIn = new Map(
    energy.meters.map((meter) => [meter.energy, meter.included_in]),
  );
  const withPower = new Set(
    energy.meters.filter((meter) => meter.power).map((meter) => meter.energy),
  );
  return new Map(
    energy.meters.map((meter) => [
      meter.energy,
      meter.power ? nearestUp(includedIn, meter.energy, withPower) : null,
    ]),
  );
};

/** Every sensor and statistic a source names: its power, flows and energy. */
const namedBySource = (source: XrayEnergySource): string[] => [
  ...(source.power === null ? [] : [source.power]),
  ...Object.values(source.power_flows),
  ...Object.values(source.energy),
];

/**
 * Whether a sensor or statistic is a source's, like the grid's: it gives
 * or takes, it never uses. By what the sources name too, not only by the
 * sensors read, like the backend's `_of_a_source`: an external statistic
 * is a source's all the same.
 */
export const ofASource = (energy: XrayEnergy, id: string): boolean =>
  energy.sensors.some((sensor) => sensor.entity_id === id && sensor.source) ||
  energy.sources.some((source) => namedBySource(source).includes(id));

/**
 * Whether a meter is what its device uses in this reading, the way the
 * backend reads each on its own: right now by its power sensor
 * (`devices_now`), today by its energy statistic (`today_answer`). A
 * consumption statistic with the grid's power sensor still used today.
 */
export const usesIn = (
  energy: XrayEnergy,
  meter: XrayEnergyMeter,
  when: "now" | "today",
): boolean =>
  when === "now"
    ? meter.power !== null && !ofASource(energy, meter.power)
    : !ofASource(energy, meter.energy);

/**
 * Whether a meter is a source's in every reading, like the grid import
 * also set up as an individual device: never what its device uses. That
 * device reads as the source it is.
 */
export const sourceMeter = (
  energy: XrayEnergy,
  meter: XrayEnergyMeter,
): boolean =>
  ofASource(energy, meter.energy) &&
  (meter.power === null || ofASource(energy, meter.power));

/**
 * The sources on a device: the one the backend places there, and any
 * source a sensor on it belongs to. A source picks one device, the first
 * of its sensors that has one; its other sensors' devices are its too.
 *
 * Whose an entity is comes from the sensors, and from the meters for an
 * energy statistic that is in no sensor, like a disabled one: the meter
 * still has its device, so the source is on that device too.
 */
export const sourcesOn = (
  energy: XrayEnergy,
  on: (device: string | null) => boolean,
): XrayEnergySource[] => {
  const deviceOf = new Map<string, string | null>(
    energy.meters.map((meter) => [meter.energy, meter.device]),
  );
  for (const sensor of energy.sensors) {
    deviceOf.set(sensor.entity_id, sensor.device);
  }
  return energy.sources.filter(
    (source) =>
      on(source.device) ||
      namedBySource(source).some((id) => on(deviceOf.get(id) ?? null)),
  );
};

/** What the home and each room use right now, from the states. */
export const powerNow = (
  energy: XrayEnergy,
  states: Readonly<Record<string, HassEntity>>,
): PowerNow => {
  const watts = new Map<string, number | null>();
  const read = (entityId: string) => {
    if (!watts.has(entityId)) {
      watts.set(entityId, wattsOf(states[entityId]));
    }
    return watts.get(entityId) ?? null;
  };
  for (const sensor of energy.sensors) {
    if (sensor.kind === "power") {
      read(sensor.entity_id);
    }
  }

  const values = new Map(
    energy.meters
      .filter((meter) => meter.power)
      .map((meter) => [meter.energy, read(meter.power!)] as const),
  );
  const placed = place(energy.meters, values, partOfNow(energy));

  const sourceWatts = new Map<string, number | null>();
  for (const source of energy.sources) {
    for (const entityId of [
      source.power,
      ...Object.values(source.power_flows),
    ]) {
      if (entityId) {
        sourceWatts.set(entityId, read(entityId));
      }
    }
  }
  const { home, missing } = energy.set_up
    ? homePower(energy.sources, sourceWatts)
    : { home: null, missing: [] };

  const placedValue = energy.set_up ? valueOf(placed.total) : null;
  return {
    home,
    homeMissing: missing,
    placed,
    placedValue,
    notPlaced:
      home === null || placedValue === null
        ? null
        : Math.max(home - placed.total.value, 0),
    over: home !== null && placedValue !== null && placed.total.value > home,
    watts,
  };
};

/** What a device uses right now. */
export interface DeviceNow {
  value: number;
  /** One of its counted sensors has no number: the value is a lower bound. */
  atLeast: boolean;
  /** The name the energy settings give it, when one named meter counts it. */
  name: string | null;
}

/**
 * Whether a meter above it, on the same device, has a number right now:
 * like a power strip measuring in all and per outlet. What the device uses
 * is the strip's, not the strip's and its outlets'. A port of
 * `covered_on_its_device` in `xray_energy.py`.
 */
const coveredNow = (
  meter: XrayEnergyMeter,
  meters: ReadonlyMap<string, XrayEnergyMeter>,
  partOf: ReadonlyMap<string, string | null>,
  watts: ReadonlyMap<string, number | null>,
  deviceOf: (entityId: string | null) => string | null,
): boolean => {
  const seen = new Set([meter.energy]);
  let parent = partOf.get(meter.energy) ?? null;
  while (parent !== null && !seen.has(parent)) {
    seen.add(parent);
    const up = meters.get(parent);
    if (up === undefined) {
      return false;
    }
    if (
      deviceOf(up.power) === deviceOf(meter.power) &&
      up.power !== null &&
      (watts.get(up.power) ?? null) !== null
    ) {
      return true;
    }
    parent = partOf.get(up.energy) ?? null;
  }
  return false;
};

/**
 * What each device uses right now, for "using the most", by the device it
 * stands for: twins are one. The energy settings are leading: only a power
 * sensor they count as a device's consumption uses anything. A sensor of
 * power is not always electricity used: it can be a stove's heat, a phase
 * of the grid meter, or a solar string. So a sensor they do not count is
 * never a user, and without energy settings nothing is. A sensor of a
 * source gives or takes, it never uses. A meter that a meter above on its
 * device covers counts once. The backend does the same (`devices_now`),
 * from the same cases.
 */
export const devicesNow = (
  energy: XrayEnergy,
  watts: ReadonlyMap<string, number | null>,
  /** The device a device stands for: twins are one. */
  standFor: (device: string) => string = (device) => device,
): Map<string, DeviceNow> => {
  const sensorOf = new Map(
    energy.sensors.map((sensor) => [sensor.entity_id, sensor]),
  );
  const deviceOf = (entityId: string | null) => {
    const device =
      entityId === null ? null : (sensorOf.get(entityId)?.device ?? null);
    return device === null ? null : standFor(device);
  };
  const meters = new Map(energy.meters.map((meter) => [meter.energy, meter]));
  // A power sensor can belong to more than one meter, like a meter and its
  // tariff meter on the same sensor.
  const metersOf = new Map<string, XrayEnergyMeter[]>();
  for (const meter of energy.meters) {
    if (meter.power !== null) {
      metersOf.set(meter.power, [...(metersOf.get(meter.power) ?? []), meter]);
    }
  }
  const partOf = partOfNow(energy);
  // A source's sensor gives or takes: it covers nothing.
  const covering = new Map(
    [...watts].filter(([entityId]) => !sensorOf.get(entityId)?.source),
  );

  // Twins are one device: their sensors go together before anything adds up.
  const sensorsOf = new Map<string, string[]>();
  for (const [device, its] of Object.entries(energy.devices)) {
    const id = standFor(device);
    sensorsOf.set(id, [...(sensorsOf.get(id) ?? []), ...its.its_power]);
  }

  const used = new Map<string, DeviceNow>();
  if (!energy.set_up) {
    return used;
  }

  for (const [device, its] of sensorsOf) {
    const adding = its.filter((entityId) => {
      const sensor = sensorOf.get(entityId);
      // Covered only when every meter on the sensor is: one left uncovered
      // still counts it.
      const on = metersOf.get(entityId) ?? [];
      return (
        sensor?.counted === true &&
        !sensor.source &&
        (on.length === 0 ||
          !on.every((meter) =>
            coveredNow(meter, meters, partOf, covering, deviceOf),
          ))
      );
    });
    const values = adding.map((entityId) => watts.get(entityId) ?? null);
    const known = values.filter((value) => value !== null);
    if (known.length === 0) {
      continue;
    }

    // A channel of a meter that holds more, like the heat pump on the grid
    // meter, goes by the name the settings give it.
    // Only what adds: a tariff meter that its meter covers names nothing.
    const names = adding.flatMap((entityId) =>
      (metersOf.get(entityId) ?? [])
        .filter(
          (meter) => !coveredNow(meter, meters, partOf, covering, deviceOf),
        )
        .map((meter) => meter.name),
    );
    used.set(device, {
      value: known.reduce((sum, value) => sum + value, 0),
      atLeast: known.length < values.length,
      name: names.length === 1 ? names[0]! : null,
    });
  }
  return used;
};

/**
 * The devices whose number is PowerCalc's, by the device they stand for.
 *
 * By the sensors the number comes from, never by the device alone: a
 * device with a real plug and a PowerCalc sensor is measured when the
 * plug is what counts. Of the kind asked, the ones the energy settings
 * count: one estimate among them makes the number one. When they count
 * none of that kind, only all of them being PowerCalc's does: a real
 * meter beside measures it. A device without one of that kind goes by the
 * other kind the same way. A source's sensor is never a device's number.
 * The backend does the same (`estimated_devices`).
 */
export const estimatedDevices = (
  energy: XrayEnergy,
  kind: "power" | "energy",
  /** The device a device stands for: twins are one. */
  standFor: (device: string) => string = (device) => device,
): Set<string> => {
  const sensorsOf = new Map<string, XrayEnergy["sensors"]>();
  for (const sensor of energy.sensors) {
    if (sensor.device === null || sensor.source) {
      continue;
    }
    const id = standFor(sensor.device);
    sensorsOf.set(id, [...(sensorsOf.get(id) ?? []), sensor]);
  }

  const other = kind === "power" ? "energy" : "power";
  const found = new Set<string>();
  for (const [device, sensors] of sensorsOf) {
    const ofKind = [kind, other]
      .map((wanted) => sensors.filter((sensor) => sensor.kind === wanted))
      .find((each) => each.length > 0);
    if (ofKind === undefined) {
      continue;
    }

    const counted = ofKind.filter((sensor) => sensor.counted);
    const estimated =
      counted.length > 0
        ? counted.some((sensor) => sensor.estimated)
        : ofKind.every((sensor) => sensor.estimated);
    if (estimated) {
      found.add(device);
    }
  }
  return found;
};
