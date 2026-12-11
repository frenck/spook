/**
 * The lines of the Connections lens on part of the home: a floor, or one
 * room. Every hop a route takes with at least one end here, between named
 * devices, and on every line how many lean on it.
 *
 * A line's count is `behind`: the devices whose way home goes over it.
 * What a line's far end is, when it is not here, a floor above or below,
 * or another room. The backend works them out.
 */
import type {
  XrayLinkStrength,
  XrayMeasured,
  XrayRealLink,
} from "@spook/shared/websocket/xray-focus";
import type { XraySignalStatus } from "@spook/shared/websocket/xray-links";
import type { Protocol, UnreachableBy } from "./xray-connections";

/**
 * Where an end of a line is:
 *
 * - `device`: a device here.
 * - `node`: a node without a device, like a border router Home Assistant
 *   has no device for. It has no room, so it is never here.
 * - `Away`: a device elsewhere, as the page says where.
 */
export type End<Away> =
  | { kind: "device"; id: string }
  | { kind: "node"; key: string; name: string }
  | Away;

export interface Line<Away> {
  key: string;
  /** Its network: `hub` for a hub whose own network nobody reads. */
  protocol: Protocol | "hub";
  /** `to` is the end nearer Home Assistant. */
  from: End<Away>;
  to: End<Away>;
  /** The weakest reading of every route over it. */
  strength: XrayLinkStrength;
  /**
   * Its strength is a bridge's word on a device, like a Hue Bridge's one
   * way, which measures nothing. Folded, only when every device that
   * rates it so says it by word.
   */
  strengthByWord: boolean;
  /** As old as its oldest reading: nobody knows when, when one does not say. */
  measured: XrayMeasured;
  /** Worked out from who hears whom: the likely way, not a sure one. */
  probably: boolean;
  /** The drawn devices that lean on it. Empty when its network does not say. */
  behind: string[];
  /**
   * To the hub Home Assistant registers its device behind: the hops in
   * between are not known. On a floor, two devices elsewhere behind the
   * same hub here are one line, and the backend says it as one.
   */
  throughHub: boolean;
  /** On a line to a hub, its network's word on whether it reaches it. */
  status: XraySignalStatus | undefined;
  /** Who says it does not reach it: see `UnreachableBy`. */
  unreachableBy: UnreachableBy;
  /**
   * Its status is the bridge's last word, from before Home Assistant lost
   * it: like a Hue Bridge whose stream dropped. Since when, nobody knows.
   */
  statusLast: boolean;
}

/** A node without a device, at the end of a line here. */
export interface LineNode {
  key: string;
  name: string;
  protocol: Protocol;
  /** Whether it is where its network reaches Home Assistant. */
  home: boolean;
}

export interface Lines<Away> {
  lines: Line<Away>[];
  nodes: LineNode[];
  /** The devices here where a network reaches Home Assistant. */
  homeEnds: string[];
  /** The drawn devices elsewhere at the far end of a line. */
  reached: Set<string>;
  /** The busiest line: the most devices lean on it. */
  busiest: Line<Away> | undefined;
  /** Whether a network here tells which way its messages go. */
  trunks: boolean;
  /** The links Home Assistant's devices use, of the networks X-ray draws. */
  links: XrayRealLink[];
  /** The drawn device a device of an answer is: itself, or its twin. */
  drawnOf: (id: string | null) => string | undefined;
}

/**
 * Whether others lean on a line, not only the device it starts at. A hop
 * of a network that routes by source can carry only another device: the
 * one it starts at goes home its own way. A start known by its device,
 * here or in another room, is that device; one without, like the floor
 * above, can be anyone.
 */
export const carriesOthers = (line: Line<{ kind: string }>): boolean => {
  const start = "id" in line.from ? line.from.id : undefined;
  return line.behind.some((id) => start === undefined || id !== start);
};
