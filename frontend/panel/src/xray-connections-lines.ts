/**
 * The lines of the Connections lens on part of the home: a floor, or one
 * room. Every hop a route takes with at least one end here, between named
 * devices, and on every line how many lean on it.
 *
 * A line's count is `behind` from `spook/xray/links`: the devices whose
 * way home goes over it, mapped to the device the picture draws, so twins
 * count once. The rule of who that is lives in the backend, next to the
 * tool for AI agents, and only there.
 *
 * What a line's far end is, when it is not here, the page says: a floor
 * above or below, or another room. The rest is the same rule for both.
 *
 * Plain functions of what they get, like the rest of X-ray.
 */
import type {
  XrayLinkStrength,
  XrayMeasured,
  XrayRealLink,
} from "@spook/shared/websocket/xray-focus";
import type { XrayLinks } from "@spook/shared/websocket/xray-links";
import type { XrayOverview } from "@spook/shared/websocket/xray-overview";
import {
  isProtocol,
  weaker,
  type Connections,
  type Protocol,
} from "./xray-connections";
import { older } from "./xray-route";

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
  protocol: Protocol;
  /** `to` is the end nearer Home Assistant. */
  from: End<Away>;
  to: End<Away>;
  /** The weakest reading of every route over it. */
  strength: XrayLinkStrength;
  /** As old as its oldest reading: nobody knows when, when one does not say. */
  measured: XrayMeasured;
  /** Worked out from who hears whom: the likely way, not a sure one. */
  probably: boolean;
  /** The drawn devices that lean on it. Empty when its network does not say. */
  behind: string[];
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

const endKey = (end: End<{ kind: string }>): string =>
  end.kind === "device"
    ? (end as { id: string }).id
    : end.kind === "node"
      ? (end as { key: string }).key
      : JSON.stringify(end);

/**
 * Reads the lines with an end on these devices. `away` says where a drawn
 * device that is not one of these is.
 */
export const readLines = <Away extends { kind: string }>(
  overview: XrayOverview,
  answer: XrayLinks,
  connections: Connections,
  here: Set<string>,
  away: (id: string) => Away,
): Lines<Away> => {
  const rows = new Map(overview.devices.map((device) => [device.id, device]));
  const drawnOf = (id: string | null): string | undefined => {
    if (id === null) {
      return undefined;
    }
    const drawnId = rows.get(id)?.twin_of ?? id;
    return connections.devices.has(drawnId) ? drawnId : undefined;
  };

  const endOf = (
    id: string | null,
    entry: string,
    node: string,
    name: string | null | undefined,
  ): End<Away> | undefined => {
    const drawn = drawnOf(id);
    if (drawn === undefined) {
      // A device the picture does not draw, like a service, is nowhere.
      return id === null
        ? {
            kind: "node",
            key: JSON.stringify([entry, node]),
            name: name ?? node,
          }
        : undefined;
    }
    if (here.has(drawn)) {
      return { kind: "device", id: drawn };
    }
    return away(drawn);
  };
  const isAway = (end: End<Away>) =>
    end.kind !== "device" && end.kind !== "node";

  const links = answer.links.filter(
    (link) => link.uses && isProtocol(link.protocol),
  );

  // Every hop a route takes with an end here, once: many routes cross
  // one hop, and they all lean on it. What comes in from elsewhere is one
  // line per device here it comes in through.
  const lines = new Map<string, Line<Away> & { leaning: Set<string> }>();
  const nodes = new Map<string, LineNode>();
  const reached = new Set<string>();
  for (const link of links) {
    const protocol = link.protocol as Protocol;
    const from = endOf(
      link.from,
      link.entry_id,
      link.from_node,
      link.from_name,
    );
    const to = endOf(link.to, link.entry_id, link.to_node, link.to_name);
    if (from === undefined || to === undefined) {
      continue;
    }
    if (from.kind !== "device" && to.kind !== "device") {
      continue;
    }
    if (endKey(from) === endKey(to)) {
      continue;
    }
    // A proxy here that hears a device elsewhere tells no way there:
    // Bluetooth is hearing, not a route.
    if (protocol === "bluetooth" && [from, to].some(isAway)) {
      continue;
    }
    for (const [end, id] of [
      [from, link.from],
      [to, link.to],
    ] as const) {
      const drawn = drawnOf(id);
      if (isAway(end) && drawn) {
        reached.add(drawn);
      }
    }
    for (const end of [from, to]) {
      if (end.kind === "node") {
        const node = end as { key: string; name: string };
        if (!nodes.has(node.key)) {
          nodes.set(node.key, {
            key: node.key,
            name: node.name,
            protocol,
            // A scanner hears: it is no place Bluetooth reaches home.
            home: end === to && link.to_home && protocol !== "bluetooth",
          });
        }
      }
    }

    const key = JSON.stringify([protocol, endKey(from), endKey(to)]);
    const known = lines.get(key);
    const leaning = known?.leaning ?? new Set<string>();
    for (const id of link.behind ?? []) {
      const drawn = drawnOf(id);
      if (drawn !== undefined) {
        leaning.add(drawn);
      }
    }
    lines.set(key, {
      key,
      protocol,
      from,
      to,
      strength: known ? weaker(known.strength, link.strength) : link.strength,
      measured: known ? older(known.measured, link.measured) : link.measured,
      probably: (known?.probably ?? true) && link.known_from === "hearing",
      behind: [],
      leaning,
    });
  }

  const drawnLines: Line<Away>[] = [...lines.values()].map(
    ({ leaning, ...line }) => ({ ...line, behind: [...leaning] }),
  );

  // Where a network reaches Home Assistant here.
  const homeEnds = [
    ...new Set(
      links
        // A Bluetooth proxy hears, it is no place a network ends.
        .filter((link) => link.to_home && link.protocol !== "bluetooth")
        .map((link) => drawnOf(link.to))
        .filter((id) => id !== undefined && here.has(id)),
    ),
  ] as string[];

  const routed = drawnLines.filter((line) => line.protocol !== "bluetooth");
  // A device here that carries the most: its hop on carries every one it
  // takes in, so a line coming in only wins without one going on.
  const outOfHere = (line: Line<Away>) => line.from.kind === "device";
  let busiest: Line<Away> | undefined;
  for (const line of routed.filter(carriesOthers)) {
    if (
      busiest === undefined ||
      line.behind.length > busiest.behind.length ||
      (line.behind.length === busiest.behind.length &&
        outOfHere(line) &&
        !outOfHere(busiest))
    ) {
      busiest = line;
    }
  }

  return {
    lines: drawnLines,
    nodes: [...nodes.values()],
    homeEnds,
    reached,
    busiest,
    trunks: routed.some((line) => line.behind.length > 0),
    links,
    drawnOf,
  };
};
