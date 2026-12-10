/**
 * The last nine days of the X-ray home, hour by hour: what each meter of
 * its energy settings used, and where the energy came from. The setup
 * imports these as statistics, so Today and Always on have a week to read.
 *
 * In the home's own time: `day` is how many days before today, `hour` the
 * hour of that day. The shots are taken a little after one in the
 * afternoon, so today ends at noon's hour.
 *
 * The story, the way the alt texts tell it: a heat pump that never settles
 * at night, so Spook cannot tell what of it is always on. A homelab that is
 * the biggest of what never goes off. A fridge that is meant to be on. A
 * wash that started a little after noon. A dishwasher that dropped off the
 * network last night. The numbers of right now are the stand-ins' own, in
 * seed-xray: these hours lead up to them.
 */

/** One hour of the home: `day` days before today, starting at `hour`. */
export interface Hour {
  day: number;
  hour: number;
}

/** What a meter used in an hour, in W: the mean of that hour. */
type Watts = (at: Hour) => number;

export interface Meter {
  /** The stand-in's name, as in the unique IDs of its sensors. */
  name: string;
  watts: Watts;
  /** The highest it measured in an hour, when that is more than its mean. */
  highest?: (at: Hour) => number | undefined;
  /** The first hour without a row: a meter that stopped sending. */
  stopped?: Hour;
}

// The shots are taken in this hour of the home's day.
export const SHOT_HOUR = 13;

/** Whether an hour is in the morning, the evening, or a span of the day. */
const between = (at: Hour, from: number, to: number) =>
  at.hour >= from && at.hour < to;

// The heat pump's lowest hour of each of the last nine days, today first.
// It moves too much from night to night to name one number.
const HEAT_PUMP_NIGHTS = [40, 20, 80, 35, 70, 25, 60, 45, 50];

// The homelab's lowest hour of each day, today first: it never really
// changes.
const HOMELAB_NIGHTS = [96, 96, 95, 97, 96, 96, 95, 97, 96];

const heatPump: Meter = {
  name: "heat_pump_meter",
  watts: (at) => {
    if (at.hour === 3) return HEAT_PUMP_NIGHTS[at.day]!;
    if (between(at, 0, 6)) return HEAT_PUMP_NIGHTS[at.day]! + 250;
    if (between(at, 6, 9)) return 1300;
    if (between(at, 9, 13)) return 700;
    if (between(at, 13, 17)) return 900;
    if (between(at, 17, 22)) return 1400;
    return 600;
  },
};

const oven: Meter = {
  name: "oven",
  watts: (at) => {
    if (at.day === 0 && at.hour === 7) return 900;
    if (at.day > 0 && at.hour === 18) return 1500;
    return 0;
  },
};

const dishwasher: Meter = {
  name: "dishwasher",
  // 2 W on standby: an energy meter that only ever counts whole washes
  // counts in steps too big for Spook to tell its lowest hour by.
  watts: (at) => (at.hour === 20 ? 1100 : 2),
  // Off the network since last night, at ten.
  stopped: { day: 1, hour: 22 },
};

// The kitchen group, in the meter cupboard, measures the oven and the
// dishwasher, and 8 W of its own that never goes off.
const kitchenGroup: Meter = {
  name: "kitchen_group",
  watts: (at) => 8 + oven.watts(at) + dishwasher.watts(at),
};

const fridge: Meter = {
  name: "fridge_plug",
  watts: (at) => (at.hour === 3 ? 25 : at.hour % 2 ? 110 : 60),
};

const washingMachine: Meter = {
  name: "washing_machine_plug",
  watts: (at) => {
    if (at.day === 0 && at.hour === 12) return 1150;
    if ((at.day === 2 || at.day === 5) && at.hour === 10) return 900;
    return 0;
  },
  // A wash heats its water first.
  highest: (at) => (at.day === 0 && at.hour === 12 ? 2090 : undefined),
};

const tv: Meter = {
  name: "tv_plug",
  watts: (at) => {
    if (between(at, 19, 24)) return 120;
    if (at.day === 0 && at.hour === 7) return 85;
    return 31;
  },
};

const heater: Meter = {
  name: "heater_plug",
  watts: (at) => {
    if (at.hour === 6) return 800;
    if (at.hour === 7) return 600;
    if (at.day > 0 && between(at, 21, 23)) return 500;
    return 0;
  },
};

const homelab: Meter = {
  name: "homelab_plug",
  watts: (at) => {
    if (at.hour === 3) return HOMELAB_NIGHTS[at.day]!;
    return between(at, 9, 18) ? 125 : 105;
  },
  highest: (at) => (at.day === 0 && at.hour === 10 ? 186 : undefined),
};

const freezer: Meter = {
  name: "freezer_plug",
  watts: (at) => (at.hour === 3 ? 18 : at.hour % 3 ? 45 : 70),
};

/** The meters of the energy settings, the kitchen group's parts included. */
export const METERS: Meter[] = [
  heatPump,
  kitchenGroup,
  oven,
  dishwasher,
  fridge,
  washingMachine,
  tv,
  heater,
  homelab,
  freezer,
];

// What the meters at the top count. The oven and the dishwasher are in
// the kitchen group already.
const TOP = [
  heatPump,
  kitchenGroup,
  fridge,
  washingMachine,
  tv,
  heater,
  homelab,
  freezer,
];

/** What no meter measures: the lights, the hob, the router and the rest. */
const unmeasured = (at: Hour) => (between(at, 6, 23) ? 400 : 120);

/** What the whole home used in an hour, in W. */
const home = (at: Hour) =>
  TOP.reduce((sum, meter) => sum + meter.watts(at), 0) + unmeasured(at);

const SUN = [0, 0, 0, 0, 0, 0, 0, 0, 150, 450, 750, 950, 1100, 1500, 1200];

/** The solar panels: the inverter. */
const sun = (at: Hour) => SUN[at.hour] ?? (at.hour === 15 ? 700 : 0);

/** Where the energy comes from, by the stand-in's name. */
export const SOURCES: Meter[] = [
  { name: "inverter", watts: sun },
  {
    name: "p1_meter",
    watts: (at) => {
      const grid = home(at) - sun(at);
      if (grid < 0) {
        throw new Error(
          `The home gives back to the grid on day ${at.day}, hour ${at.hour}: no meter here counts that`,
        );
      }
      return grid;
    },
  },
];
