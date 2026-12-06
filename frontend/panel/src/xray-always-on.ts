/**
 * Always on, read for the page: what the home, each room and each device
 * never goes below, from `spook/xray/always_on`. The numbers are the
 * backend's; this only puts them where the page draws them.
 *
 * What measures where, the squares and "Nothing measures here", come from
 * what Today reads of the energy settings (`xray-energy-home.ts`), so the
 * rooms tell the same story in every view of the lens.
 */
import type {
  XrayAlwaysOn,
  XrayAlwaysOnAnswer,
  XrayAlwaysOnDevice,
  XrayAlwaysOnReason,
} from "@spook/shared/websocket/xray-always-on";
import type { XrayEnergy } from "@spook/shared/websocket/xray-energy";
import type { XrayOverview } from "@spook/shared/websocket/xray-overview";
import type { Icon } from "./spook-icons";
import type { DrawnArea, Home } from "./xray";
import { deviceIcon } from "./xray-area-icons";
import {
  areasOf,
  readEnergyHome,
  standsFor,
  type EnergyRoom,
} from "./xray-energy-home";

/** One room, or No room yet, through Always on. */
export interface AlwaysOnRoom {
  /** What measures there, as Today reads it. */
  room: EnergyRoom;
  /** W; null with a reason, or for a room the energy settings do not count. */
  watts: number | null;
  kwhADay: number | null;
  /** A counted meter there has no number this week. */
  partMissing: boolean;
  /** Of what the home never goes below, from 0 to 1, when both are known. */
  share: number | null;
  reason: XrayAlwaysOnReason | null;
  from: string | null;
  /** Its devices that cannot tell yet, by ID: their square is drawn orange. */
  cannotTell: Set<string>;
}

/** A device with a counted meter, as the lists beside the picture show it. */
export interface AlwaysOnDevice {
  id: string;
  name: string;
  icon: Icon;
  /** Its area, by ID, and by name for the page; null for no room yet. */
  areaId: string | null;
  area: string | null;
  watts: number | null;
  kwhADay: number | null;
  reason: XrayAlwaysOnReason | null;
  from: string | null;
  /** The lowest hour of each day of the week, null for a day that did not count. */
  lows: (number | null)[];
  meantOn: boolean;
  /** Its number is PowerCalc's estimate, never a measurement. */
  estimated: boolean;
}

export interface AlwaysOnHome {
  setUp: boolean;
  /** False when the recorder could not answer. */
  statistics: boolean;
  home: XrayAlwaysOnAnswer;
  /** The statistics of the sources that miss some hours. */
  homeMissing: string[];
  placed: number | null;
  notPlaced: number | null;
  /** A counted meter has no number this week. */
  partMissing: boolean;
  /** How many counted meters have no number this week. */
  withoutNumber: number;
  /** By area ID, null for No room yet. */
  rooms: Map<string | null, AlwaysOnRoom>;
  /** Always on and not meant to be: biggest first. */
  alwaysOn: AlwaysOnDevice[];
  /** Somebody said these belong on. */
  meantOn: AlwaysOnDevice[];
  /** No number yet, with the reason, not meant to be on. */
  cannotTell: AlwaysOnDevice[];
  /** Every device with a counted meter, by the ID it stands for. */
  devices: Map<string, AlwaysOnDevice>;
  /** Rooms where nothing measures. */
  nothing: DrawnArea[];
}

/** The devices of one area, or of the whole home without one. */
export const devicesIn = (
  devices: readonly AlwaysOnDevice[],
  areaId: string | undefined,
): AlwaysOnDevice[] =>
  areaId === undefined
    ? [...devices]
    : devices.filter((device) => device.areaId === areaId);

/**
 * Read Always on for the page. `home` is the drawn house, `energy` what
 * measures where, `answer` what is always on.
 */
export const readAlwaysOnHome = (
  home: Home,
  overview: XrayOverview,
  energy: XrayEnergy,
  answer: XrayAlwaysOn,
): AlwaysOnHome => {
  // Today counts every meter of the energy settings, power or not: so
  // does Always on. Read without statistics: only what measures where.
  const base = readEnergyHome(home, overview, energy, "today", {});
  const stand = standsFor(overview);
  const homeWatts = answer.home.watts;

  const answers = new Map(answer.rooms.map((room) => [room.area, room]));
  const unsure = answer.devices.filter((device) => device.reason !== null);

  const rooms = new Map<string | null, AlwaysOnRoom>();
  for (const [id, room] of base.rooms) {
    const answered = room.counted ? answers.get(id) : undefined;
    // "0 W, a part is missing" says nothing: what can tell there is off,
    // the rest cannot tell yet. That room cannot tell yet either.
    const said =
      answered?.watts === 0 && answered.part_missing ? undefined : answered;
    const watts = said?.watts ?? null;
    const devicesHere = new Set(
      (room.area
        ? room.area.devices.map((device) => device.id)
        : home.noRoom.map((device) => device.id)
      ).map(stand),
    );
    rooms.set(id, {
      room,
      watts,
      kwhADay: said?.kwh_a_day ?? null,
      // Kept without its number: the missing part is still worth saying.
      partMissing: answered?.part_missing ?? false,
      share:
        watts !== null && homeWatts !== null && homeWatts > 0
          ? Math.min(watts / homeWatts, 1)
          : null,
      reason: said?.reason ?? null,
      from: said?.from ?? null,
      cannotTell: new Set(
        unsure
          .map((device) => device.device)
          .filter((device) => devicesHere.has(device)),
      ),
    });
  }

  const names = new Map(overview.devices.map((device) => [device.id, device]));
  const areaNames = new Map(areasOf(home).map((area) => [area.id, area.name]));
  const read = (device: XrayAlwaysOnDevice): AlwaysOnDevice => ({
    id: device.device,
    name: names.get(device.device)?.name ?? device.device,
    icon: deviceIcon(
      names.get(device.device) ?? { kind: "device", domain: null },
    ),
    areaId: device.area,
    area: device.area === null ? null : (areaNames.get(device.area) ?? null),
    watts: device.watts,
    kwhADay: device.kwh_a_day,
    reason: device.reason,
    from: device.from,
    lows: device.lows,
    meantOn: device.meant_on,
    estimated: device.estimated,
  });

  // The backend sorts them: biggest first, the ones meant to be on after.
  // A device of 0 W is not always on: it is in no list.
  const devices = answer.devices.map(read);
  return {
    setUp: answer.set_up && energy.set_up,
    statistics: answer.statistics,
    home: answer.home,
    homeMissing: answer.home_missing,
    placed: answer.placed,
    notPlaced: answer.not_placed,
    partMissing: answer.part_missing,
    withoutNumber: answer.without_number.length,
    rooms,
    alwaysOn: devices.filter(
      (device) => !device.meantOn && device.watts !== null && device.watts > 0,
    ),
    meantOn: devices.filter((device) => device.meantOn),
    cannotTell: devices.filter(
      (device) => !device.meantOn && device.reason !== null,
    ),
    devices: new Map(devices.map((device) => [device.id, device])),
    nothing: base.nothing,
  };
};

/** The devices that are always on, the biggest one by one, the small ones in one row. */
export interface AlwaysOnFolded {
  shown: AlwaysOnDevice[];
  /** The small ones after them; empty when nothing is folded. */
  folded: AlwaysOnDevice[];
}

/**
 * Below this a device is one of the small ones. A pick: a router or a
 * NAS is 20 W or more, a plug itself or a charger a few W.
 */
export const FOLD_UNDER = 20;

/** The biggest shown, at least this many, before the small ones fold. */
export const SHOWN_AT_LEAST = 3;

/**
 * Every device of 20 W or more by itself, and at least the three biggest.
 * The rest fold into one row, but only two or more: one would take a row
 * either way, so it shows by itself. They are all under 20 W, so the row
 * says so truthfully.
 */
export const foldSmall = (
  devices: readonly AlwaysOnDevice[],
): AlwaysOnFolded => {
  const big = devices.filter((device) => (device.watts ?? 0) >= FOLD_UNDER);
  const cut = Math.max(big.length, SHOWN_AT_LEAST);
  const folded = devices.slice(cut);
  return folded.length < 2
    ? { shown: [...devices], folded: [] }
    : { shown: devices.slice(0, cut), folded };
};
