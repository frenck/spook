/**
 * One floor through the Energy lens: what its rooms add up to, and its part
 * of the whole home. Never measured per floor: the sum of the numbers its
 * tiles show, so the floor cannot say otherwise than its rooms.
 *
 * Now and Today add up `EnergyRoom`s, Always on adds up `AlwaysOnRoom`s.
 * Both the same way: a room that is a lower bound, or has no number while
 * a meter there counts, makes the floor a lower bound too.
 */
import type { DrawnArea, DrawnFloor } from "./xray";
import type { AlwaysOnHome } from "./xray-always-on";
import type { EnergyHome } from "./xray-energy-home";

export interface EnergyFloor {
  floor: DrawnFloor;
  /** W now, kWh today, W always on; null when not one room has a number. */
  value: number | null;
  /**
   * A room on it is a lower bound, or has no number while a meter there
   * counts: the floor is a lower bound. Always on calls it a part missing.
   */
  atLeast: boolean;
  /** Of what the whole home uses, from 0 to 1, when both are known. */
  share: number | null;
  /** Its rooms where nothing measures. */
  nothing: DrawnArea[];
  /** Its sensors of the kind the lens looks at, that nothing adds up. */
  notCounted: { sensors: number; rooms: number };
}

/** A room, the way a floor adds it up. */
interface Adding {
  /** A meter of the energy settings counts there. */
  counted: boolean;
  value: number | null;
  /** Its number is a lower bound, or a part of it is missing. */
  lower: boolean;
}

/** What rooms add up to: the known numbers, and whether that is all. */
export const addUp = (
  rooms: readonly Adding[],
): { value: number | null; atLeast: boolean } => {
  const counted = rooms.filter((room) => room.counted);
  const known = counted.filter((room) => room.value !== null);
  return {
    value: known.length
      ? known.reduce((sum, room) => sum + room.value!, 0)
      : null,
    atLeast:
      known.length < counted.length || counted.some((room) => room.lower),
  };
};

const shareOf = (value: number | null, home: number | null) =>
  value !== null && home !== null && home > 0
    ? Math.min(value / home, 1)
    : null;

/** One floor of Now or Today, from the reading of the whole home. */
export const energyFloor = (
  reading: EnergyHome,
  floor: DrawnFloor,
): EnergyFloor => {
  const rooms = floor.areas.map((area) => reading.rooms.get(area.id)!);
  const { value, atLeast } = addUp(
    rooms.map((room) => ({
      counted: room.counted,
      value: room.value,
      lower: room.atLeast,
    })),
  );
  const notCounted = rooms.filter((room) => room.notCounted > 0);
  return {
    floor,
    value,
    atLeast,
    share: shareOf(value, reading.home),
    nothing: rooms.filter((room) => room.nothing).map((room) => room.area!),
    notCounted: {
      sensors: notCounted.reduce((sum, room) => sum + room.notCounted, 0),
      rooms: notCounted.length,
    },
  };
};

/** One floor of Always on, from the reading of the whole home. */
export const alwaysOnFloor = (
  reading: AlwaysOnHome,
  floor: DrawnFloor,
): EnergyFloor => {
  const rooms = floor.areas.map((area) => reading.rooms.get(area.id)!);
  const { value, atLeast } = addUp(
    rooms.map((room) => ({
      // A counted room without a number cannot tell yet: a part missing.
      counted: room.room.counted,
      value: room.watts,
      lower: room.partMissing,
    })),
  );
  return {
    floor,
    value,
    atLeast,
    share: shareOf(value, reading.home.watts),
    nothing: rooms
      .filter((room) => room.room.nothing)
      .map((room) => room.room.area!),
    // Always on counts what the energy settings count: nothing else.
    notCounted: { sensors: 0, rooms: 0 },
  };
};
