/**
 * The Connections lens on one room: every device in it by name, and every
 * way in or out at once, on every line how many lean on it.
 *
 * Worked out by the backend, `spook/xray/connections` with an `area`, and
 * read into these types by `xray-connections-answer.ts`. What a line leads
 * to, when not to a device in this room, is the device at its far
 * end, drawn in the card of its own room. That room need not be next door:
 * it is only where the line ends. A device in no room yet goes in a card of
 * its own, and so does a node without a device, as on a floor.
 *
 * Laid out like a floor, so the floor's picture draws it: this room first,
 * then the rooms its way home goes to, then the others.
 */
import type { DrawnArea, DrawnFloor } from "./xray";
import type { FloorConnections } from "./xray-connections-floor";
import type { Line } from "./xray-connections-lines";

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
