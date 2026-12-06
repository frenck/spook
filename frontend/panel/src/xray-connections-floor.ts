/**
 * The Connections lens on one floor: every way in at once, between named
 * devices, and on every line how many lean on it.
 *
 * A line is a hop a route takes, with at least one end on this floor. Its
 * count is `behind` from `spook/xray/links`: the devices whose way home
 * goes over it, mapped to the device the picture draws, so twins count
 * once. The rule of who that is lives in the backend, next to the tool for
 * AI agents, and only there.
 *
 * What comes in from elsewhere is said, not drawn: the devices of other
 * floors whose way crosses this one, by the device of this floor they come
 * in through. Only for networks that tell routes: Bluetooth says who
 * hears, not which way.
 *
 * Plain functions of what they get, like the rest of X-ray.
 */
import type { XrayRealLink } from "@spook/shared/websocket/xray-focus";
import type { XrayLinks } from "@spook/shared/websocket/xray-links";
import type { XrayOverview } from "@spook/shared/websocket/xray-overview";
import type { DrawnArea, DrawnFloor, Home } from "./xray";
import {
  isWeak,
  oldestOf,
  type ConnectedDevice,
  type Connections,
  type Protocol,
  type ProtocolSummary,
} from "./xray-connections";
import {
  carriesOthers,
  readLines,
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
   * a line. Like a floor of Zigbee2MQTT or Bluetooth alone.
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
 * The Connections of only these devices: the words beside a floor and its
 * list say what is on it. How old a network's oldest reading is: of its
 * sources with a device here, like a Hue Bridge and not the Zigbee mesh in
 * a room of Hue lamps only. What could not be read stays the network's own.
 */
export const cutConnections = (
  connections: Connections,
  ids: Set<string>,
  options: {
    /** The area of a device of these, for a weak row that moves to it. */
    areaOf?: (id: string) => string | undefined;
    /**
     * The networks a line of these goes over. A device is drawn by one of
     * its networks, and can talk over another too.
     */
    over?: Set<Protocol>;
  } = {},
): Connections => {
  const { areaOf = () => undefined, over = new Set() } = options;
  const devices = new Map(
    [...connections.devices].filter(([id]) => ids.has(id)),
  );
  const talking = [...devices.values()];
  // A part talks over another device's radio, maybe in another room: its
  // readings are that device's.
  const heardAs = new Set([
    ...ids,
    ...talking.flatMap((device) => (device.radio ? [device.radio] : [])),
  ]);
  const protocols: ProtocolSummary[] = connections.protocols
    .map((summary) => {
      const own = talking.filter((device) => device.way === summary.protocol);
      const ages = summary.ages?.filter((age) =>
        age.devices.some((id) => heardAs.has(id)),
      );
      return {
        ...summary,
        // Only the sources with a device here: none of them, no age. The
        // whole network's age is for a summary without them.
        measured: ages ? oldestOf(ages) : summary.measured,
        devices: own.length,
        weak: own.filter((device) => isWeak(device.strength)).length,
        rated: own.filter((device) => device.strength != null).length,
        // Of these devices only: a number downstairs says nothing of how
        // well a bulb upstairs is heard, when only its bridge speaks of it.
        heard: own.some((device) => device.heard),
      };
    })
    .filter((summary) => summary.devices > 0 || over.has(summary.protocol));

  // Not the ones that only listen, like the whole home: their own card says.
  const listening = new Set(connections.listenOnly);
  const behind = new Map<string, number>();
  for (const device of talking) {
    if (device.way === "hub" && device.hub && !listening.has(device.id)) {
      behind.set(device.hub, (behind.get(device.hub) ?? 0) + 1);
    }
  }
  const hidden = connections.hidden
    .filter((hub) => behind.has(hub.id))
    .map((hub) => ({ ...hub, devices: behind.get(hub.id)! }));

  // A bridge that says whether it reaches its devices: of these, only.
  const reachOnly = connections.reachOnly
    .map((bridge) => ({
      ...bridge,
      devices: bridge.devices.filter((id) => ids.has(id)),
    }))
    .filter((bridge) => bridge.devices.length > 0);

  const backbones = connections.backbones.filter(
    (hop) => ids.has(hop.from) || (hop.to !== undefined && ids.has(hop.to)),
  );
  const ending = new Set(backbones.map((hop) => hop.node));

  return {
    ...connections,
    devices,
    backbones,
    nodes: connections.nodes.filter((node) => ending.has(node.key)),
    protocols,
    hidden,
    reachOnly,
    listenOnly: connections.listenOnly.filter((id) => ids.has(id)),
    weak: connections.weak.flatMap((way) => {
      if (ids.has(way.device.id)) {
        return [way];
      }
      // A hop of a device elsewhere, or of a node without one, is
      // everyone's who leans on it: here it is the first of these that
      // does, going over the one whose hop it is.
      const own = way.leaning?.find((id) => ids.has(id));
      return own === undefined
        ? []
        : [
            {
              ...way,
              device: { id: own, name: devices.get(own)?.name ?? own },
              area: areaOf(own),
              via: way.via ?? way.device.name,
            },
          ];
    }),
  };
};

/** Reads one floor through the Connections lens. Undefined for a floor that is gone. */
export const readFloor = (
  home: Home,
  overview: XrayOverview,
  answer: XrayLinks,
  connections: Connections,
  floorId: string,
): FloorConnections | undefined => {
  const floor = home.floors.find((each) => each.id === floorId);
  if (floor === undefined) {
    return undefined;
  }

  const here = new Set(
    floor.areas.flatMap((area) => area.devices.map((device) => device.id)),
  );
  const areaName = new Map(
    floor.areas.flatMap((area) =>
      area.devices.map((device) => [device.id, area.name] as const),
    ),
  );
  // The floors go top down: one before this one is above it.
  const level = home.floors.indexOf(floor);
  const onOtherFloor = new Map<string, DrawnFloor>();
  const placeOf = new Map<string, Elsewhere>();
  home.floors.forEach((other, index) => {
    if (other === floor) {
      return;
    }
    for (const area of other.areas) {
      for (const device of area.devices) {
        onOtherFloor.set(device.id, other);
        placeOf.set(device.id, index < level ? "above" : "below");
      }
    }
  });
  const elsewhere = (id: string): Elsewhere => placeOf.get(id) ?? "loose";
  const looseArea = new Map<string, DrawnArea>();
  for (const area of home.loose) {
    for (const device of area.devices) {
      looseArea.set(device.id, area);
    }
  }
  const nameOf = (id: string): string =>
    connections.devices.get(id)?.name ?? id;

  const {
    lines: drawnLines,
    nodes,
    homeEnds,
    reached,
    busiest,
    trunks,
    links,
    drawnOf,
  } = readLines(overview, answer, connections, here, (id) => ({
    kind: elsewhere(id),
  }));

  // The devices of elsewhere whose way crosses this floor, each by where
  // it comes in: the first device here on its way home. Its hops, followed
  // from where its way starts: a relay without a device says nothing of
  // where it is, and past where the way came in, routes split. Not for
  // Bluetooth: a proxy hears, it tells no way.
  const hopsOf = new Map<string, XrayRealLink[]>();
  for (const link of links) {
    if (link.protocol === "bluetooth") {
      continue;
    }
    for (const id of link.behind ?? []) {
      const drawn = drawnOf(id);
      if (drawn === undefined || here.has(drawn)) {
        continue;
      }
      hopsOf.set(drawn, [...(hopsOf.get(drawn) ?? []), link]);
    }
  }

  const nodeAt = (link: XrayRealLink, end: "from" | "to") =>
    `${link.entry_id} ${end === "from" ? link.from_node : link.to_node}`;
  /** The first device here on a way, from the hop it starts with. */
  const entryOnWay = (
    start: XrayRealLink,
    next: Map<string, XrayRealLink>,
  ): string | undefined => {
    const walked = new Set<XrayRealLink>();
    let hop: XrayRealLink | undefined = start;
    while (hop !== undefined && !walked.has(hop)) {
      walked.add(hop);
      const to = drawnOf(hop.to);
      if (to !== undefined && here.has(to)) {
        return to;
      }
      hop = next.get(nodeAt(hop, "to"));
    }
    return undefined;
  };

  const entryOf = new Map<string, string>();
  for (const [device, hops] of hopsOf) {
    const next = new Map(hops.map((hop) => [nodeAt(hop, "from"), hop]));
    const reachedNodes = new Set(hops.map((hop) => nodeAt(hop, "to")));
    // Where its ways start: hops no other of its hops leads to. A device
    // with a twin has a way on each network: the first that comes in here,
    // in the same order whatever order the links came in.
    const starts = hops
      .filter((each) => !reachedNodes.has(nodeAt(each, "from")))
      .sort((one, other) =>
        nodeAt(one, "from").localeCompare(nodeAt(other, "from")),
      );
    for (const start of starts) {
      const entry = entryOnWay(start, next);
      if (entry !== undefined) {
        entryOf.set(device, entry);
        break;
      }
    }
  }

  const crossingOf = (place: Elsewhere): Crossing | undefined => {
    const devices = [...entryOf.keys()].filter((id) => elsewhere(id) === place);
    const there = new Set([
      ...devices,
      ...[...reached].filter((id) => elsewhere(id) === place),
    ]);
    if (there.size === 0) {
      return undefined;
    }
    const names =
      place === "loose"
        ? home.loose
            .filter((area) =>
              area.devices.some((device) => there.has(device.id)),
            )
            .map((area) => area.name)
        : home.floors
            .filter((each) =>
              [...there].some((id) => onOtherFloor.get(id) === each),
            )
            .map((each) => each.name);
    const noRoom =
      place === "loose" && [...there].some((id) => !looseArea.has(id));
    const counts = new Map<string, number>();
    for (const device of devices) {
      const entry = entryOf.get(device)!;
      counts.set(entry, (counts.get(entry) ?? 0) + 1);
    }
    const through = [...counts]
      .map(([id, count]) => ({ id, name: nameOf(id), count }))
      .sort(
        (one, other) =>
          other.count - one.count || one.name.localeCompare(other.name),
      );
    return { names, noRoom, devices: devices.length, through };
  };

  return {
    floor,
    rooms: floor.areas.map((area) => ({
      area,
      devices: area.devices
        .map((device) => connections.devices.get(device.id))
        .filter((device) => device !== undefined),
    })),
    lines: drawnLines,
    nodes,
    homeEnds,
    above: crossingOf("above"),
    below: crossingOf("below"),
    loose: crossingOf("loose"),
    noTrunks: floor.devices > 0 && !trunks,
    busiest,
    connections: cutConnections(connections, here, {
      areaOf: (id) => areaName.get(id),
      over: new Set(drawnLines.map((line) => line.protocol)),
    }),
  };
};
