/**
 * The Connections lens on one floor: every way in at once, between named
 * devices, and on every line how many lean on it. Worked out by the
 * backend, `spook/xray/connections` with a `floor`, and read into these
 * types by `xray-connections-answer.ts`.
 *
 * A line is a hop a route takes, with at least one end on this floor. Its
 * count is `behind`: the devices whose way home goes over it.
 *
 * What comes in from elsewhere is said, not drawn: the devices of other
 * floors whose way crosses this one, by the device of this floor they come
 * in through. Only for networks that tell routes: Bluetooth says who
 * hears, not which way.
 */
import type { DrawnArea, DrawnFloor } from "./xray";
import {
  isProtocol,
  type ConnectedDevice,
  type Connections,
} from "./xray-connections";
import {
  carriesOthers,
  type End,
  type Line,
  type LineNode,
} from "./xray-connections-lines";

export { carriesOthers };

/**
 * Where an end of a line is:
 *
 * - `device`: a device on this floor.
 * - `node`: a node without a device, like a border router Home Assistant
 *   has no device for. It has no room, so it has no floor either.
 * - `above`, `below`: a device on a floor above this one, or below it.
 * - `loose`: a device on no floor, or in no room yet.
 */
export type FloorEnd = End<{ kind: Elsewhere }>;

/** Where else a device is: up, down, or on no floor at all. */
export type Elsewhere = "above" | "below" | "loose";

export type FloorLine = Line<{ kind: Elsewhere }>;

/** A node without a device, at the end of a line on this floor. */
export type FloorNode = LineNode;

/** A device of this floor others come in through, and how many. */
export interface Entry {
  id: string;
  name: string;
  count: number;
}

/**
 * Elsewhere, as far as this floor goes: where a line of it leads, and the
 * devices there whose way home crosses this floor.
 */
export interface Crossing {
  /** The floors, or the areas on no floor. */
  names: string[];
  /** Whether a device is in no room yet. */
  noRoom: boolean;
  /** Whose way home crosses this floor. Can be none: a line only leads there. */
  devices: number;
  /** Where they come in, most first. */
  through: Entry[];
}

export interface FloorConnections {
  floor: DrawnFloor;
  /** Its areas, in the order of the user, with their drawn devices. */
  rooms: { area: DrawnArea; devices: ConnectedDevice[] }[];
  lines: FloorLine[];
  nodes: FloorNode[];
  /** The devices of this floor where a network reaches Home Assistant. */
  homeEnds: string[];
  /** The floors above, then below, then the areas on none and no room yet. */
  above: Crossing | undefined;
  below: Crossing | undefined;
  loose: Crossing | undefined;
  /**
   * No network here tells which way its messages go: nothing to count on
   * a line. Like a floor of Bluetooth alone, or of a Zigbee2MQTT nobody
   * asked for its routes.
   */
  noTrunks: boolean;
  /** The busiest line: the most devices lean on it. */
  busiest: FloorLine | undefined;
  /**
   * On one room's picture: its own devices. Every other device drawn is
   * at the far end of a line, and that line's count sits there.
   */
  own?: Set<string>;
  /** The Connections of this floor alone, for the words beside it and the list. */
  connections: Connections;
}

/**
 * Whose way here is not known, for the words over a floor or a room.
 * Nothing carries others only where the way of every device is known: each
 * that talks over a network leans on a line here, or is where a network
 * reaches Home Assistant. One heard only, like over Bluetooth, may still
 * pass others on. A line to a hub is drawn, and says no way: its hops are
 * not known.
 *
 * A bridge that only says whether it reaches its devices, like a Hue
 * Bridge, is said by name: its devices do not make the rest unknown.
 */
export const waysUnknown = (
  read: Pick<FloorConnections, "lines" | "homeEnds"> & {
    connections: Pick<Connections, "devices">;
  },
): { unknown: boolean; reachedBy: Map<string, number> } => {
  const counted = new Set([
    ...read.lines
      .filter((line) => line.protocol !== "bluetooth" && !line.throughHub)
      .flatMap((line) => line.behind),
    ...read.homeEnds,
  ]);
  const uncounted = [...read.connections.devices.values()].filter(
    (device) =>
      isProtocol(device.way) && !counted.has(device.radio ?? device.id),
  );

  const reachedBy = new Map<string, number>();
  for (const device of uncounted) {
    if (device.says) {
      reachedBy.set(device.says.by, (reachedBy.get(device.says.by) ?? 0) + 1);
    }
  }
  return { unknown: uncounted.some((device) => !device.says), reachedBy };
};
