/**
 * The Connections lens on one room: every device in it by name, and every
 * way in or out at once, on every line how many lean on it.
 *
 * The lines are the floor's (`readLines`): one rule for both. What a line
 * leads to, when not to a device in this room, is the device at its far
 * end, drawn in the card of its own room. That room need not be next door:
 * it is only where the line ends. A device in no room yet goes in a card of
 * its own, and so does a node without a device, as on a floor.
 *
 * Laid out like a floor, so the floor's picture draws it: this room first,
 * then the rooms its way home goes to, then the others.
 *
 * Plain functions of what they get, like the rest of X-ray.
 */
import type { XrayLinks } from "@spook/shared/websocket/xray-links";
import type { XrayOverview } from "@spook/shared/websocket/xray-overview";
import type { DrawnArea, DrawnFloor, Home } from "./xray";
import type { ConnectedDevice, Connections } from "./xray-connections";
import {
  cutConnections,
  type FloorConnections,
  type FloorLine,
} from "./xray-connections-floor";
import { readLines, type Line } from "./xray-connections-lines";

/**
 * The card of the devices in no room yet, among the rooms. Not a slug:
 * Home Assistant makes "no_room" of a room someone called No room.
 */
export const NO_ROOM = ":no_room";

/** A device elsewhere: in another room, or in none. */
export interface RoomAway {
  kind: "away";
  id: string;
  /** Its area, or `NO_ROOM`. */
  place: string;
}

export type RoomLine = Line<RoomAway>;

export interface RoomConnections extends FloorConnections {
  area: DrawnArea;
  /** The floor it is on: none for an area on no floor. */
  roomFloor: DrawnFloor | undefined;
  /** The devices of this room. */
  own: Set<string>;
  /** The cards of elsewhere: an area, or `NO_ROOM`, by its floor if on one. */
  others: Map<string, { floor: DrawnFloor | undefined }>;
  /** From a device here, out: to a device elsewhere, or to a node. */
  leaves: RoomLine[];
  /** From a device elsewhere, or a node, into a device here. */
  comesIn: RoomLine[];
}

const isAway = (end: RoomLine["from"]): end is RoomAway => end.kind === "away";

/** Reads one room through the Connections lens. Undefined for a room that is gone. */
export const readRoom = (
  home: Home,
  overview: XrayOverview,
  answer: XrayLinks,
  connections: Connections,
  areaId: string,
  noRoomName: string,
): RoomConnections | undefined => {
  const placed: { area: DrawnArea; floor: DrawnFloor | undefined }[] = [
    ...home.floors.flatMap((floor) =>
      floor.areas.map((area) => ({ area, floor })),
    ),
    ...home.loose.map((area) => ({ area, floor: undefined })),
  ];
  const mine = placed.find((each) => each.area.id === areaId);
  if (mine === undefined) {
    return undefined;
  }
  const { area } = mine;

  const placeOf = new Map<string, string>();
  for (const each of placed) {
    for (const device of each.area.devices) {
      placeOf.set(device.id, each.area.id);
    }
  }
  const own = new Set(area.devices.map((device) => device.id));

  const read = readLines(overview, answer, connections, own, (id) => ({
    kind: "away" as const,
    id,
    place: placeOf.get(id) ?? NO_ROOM,
  }));

  // On the picture, a device elsewhere is drawn in its own room's card:
  // to the floor's picture, it is a device like any other.
  const drawnEnd = (end: RoomLine["from"]): FloorLine["from"] =>
    isAway(end) ? { kind: "device", id: end.id } : end;
  const lines: FloorLine[] = read.lines.map((line) => ({
    ...line,
    from: drawnEnd(line.from),
    to: drawnEnd(line.to),
  }));

  // Who is drawn where, elsewhere: only the devices at a line's far end.
  const farOf = new Map<string, Set<string>>();
  for (const id of read.reached) {
    const place = placeOf.get(id) ?? NO_ROOM;
    farOf.set(place, (farOf.get(place) ?? new Set()).add(id));
  }
  const deviceOf = (id: string): ConnectedDevice | undefined =>
    connections.devices.get(id);
  const others = new Map<string, { floor: DrawnFloor | undefined }>();
  const rooms: FloorConnections["rooms"] = [
    {
      area,
      devices: area.devices
        .map((device) => deviceOf(device.id))
        .filter((device) => device !== undefined),
    },
  ];
  // The way home first: the rooms a line out of this one goes to, next to
  // it, so they are in view when it opens. The one most lean on first, the
  // home's order between as many. Then the rest in the order of the home:
  // floors top down, then the areas on none, then no room yet. Within an
  // area, its own order.
  // Who leans on the lines to each room: a device behind two counts once.
  const wayHome = new Map<string, Set<string>>();
  for (const line of read.lines) {
    if (
      line.protocol !== "bluetooth" &&
      line.from.kind === "device" &&
      isAway(line.to)
    ) {
      const place = line.to.place;
      const leaning = wayHome.get(place) ?? new Set<string>();
      line.behind.forEach((id) => leaning.add(id));
      wayHome.set(place, leaning);
    }
  }
  const noRoom: { area: DrawnArea; floor: DrawnFloor | undefined } = {
    area: {
      id: NO_ROOM,
      name: noRoomName,
      icon: null,
      devices: home.noRoom,
      unreachable: [],
      low: [],
    },
    floor: undefined,
  };
  const everywhere = [...placed, noRoom];
  const inOrder = [
    // A stable sort: between as many, the home's order stays.
    ...everywhere
      .filter((each) => wayHome.has(each.area.id))
      .sort(
        (one, other) =>
          wayHome.get(other.area.id)!.size - wayHome.get(one.area.id)!.size,
      ),
    ...everywhere.filter((each) => !wayHome.has(each.area.id)),
  ];
  for (const each of inOrder) {
    const far = farOf.get(each.area.id);
    if (each.area.id === areaId || far === undefined) {
      continue;
    }
    const reached = each.area.devices.filter((device) => far.has(device.id));
    others.set(each.area.id, { floor: each.floor });
    rooms.push({
      area:
        each.area.id === NO_ROOM
          ? { ...each.area, devices: reached }
          : each.area,
      devices: reached
        .map((device) => deviceOf(device.id))
        .filter((device) => device !== undefined),
    });
  }

  // Where a network reaches Home Assistant, of every device drawn: here,
  // or at the far end of a line.
  const drawn = new Set([...own, ...read.reached]);
  const homeEnds = [
    ...new Set(
      read.links
        .filter((link) => link.to_home && link.protocol !== "bluetooth")
        .map((link) => read.drawnOf(link.to))
        .filter((id) => id !== undefined && drawn.has(id)),
    ),
  ] as string[];

  // A way in or out, in words: only a network that tells routes.
  const routed = read.lines.filter((line) => line.protocol !== "bluetooth");
  const outside = (end: RoomLine["from"]) => isAway(end) || end.kind === "node";
  const leaves = routed.filter(
    (line) => line.from.kind === "device" && outside(line.to),
  );
  const comesIn = routed.filter(
    (line) => outside(line.from) && line.to.kind === "device",
  );
  const byCount = (one: RoomLine, other: RoomLine) =>
    other.behind.length - one.behind.length;

  const busiest = read.busiest && {
    ...read.busiest,
    from: drawnEnd(read.busiest.from),
    to: drawnEnd(read.busiest.to),
  };

  return {
    floor: {
      id: area.id,
      name: area.name,
      areas: rooms.map((room) => room.area),
      devices: own.size,
    },
    rooms,
    lines,
    nodes: read.nodes,
    homeEnds,
    above: undefined,
    below: undefined,
    loose: undefined,
    noTrunks: own.size > 0 && !read.trunks,
    busiest,
    connections: cutConnections(connections, own, {
      areaOf: () => area.name,
      over: new Set(read.lines.map((line) => line.protocol)),
    }),
    area,
    roomFloor: mine.floor,
    own,
    others,
    leaves: leaves.sort(byCount),
    comesIn: comesIn.sort(byCount),
  };
};
