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
import type {
  XrayLinkStrength,
  XrayRealLink,
} from "@spook/shared/websocket/xray-focus";
import type { XrayLinks } from "@spook/shared/websocket/xray-links";
import type { XrayOverview } from "@spook/shared/websocket/xray-overview";
import type { DrawnArea, DrawnFloor, Home } from "./xray";
import {
  isProtocol,
  isWeak,
  weaker,
  type ConnectedDevice,
  type Connections,
  type Protocol,
  type ProtocolSummary,
} from "./xray-connections";

/**
 * Where an end of a line is:
 *
 * - `device`: a device on this floor.
 * - `node`: a node without a device, like a border router Home Assistant
 *   has no device for. It has no room, so it has no floor either.
 * - `above`, `below`: a device on a floor above this one, or below it.
 * - `loose`: a device on no floor, or in no room yet.
 */
export type FloorEnd =
  | { kind: "device"; id: string }
  | { kind: "node"; key: string; name: string }
  | { kind: Elsewhere };

/** Where else a device is: up, down, or on no floor at all. */
export type Elsewhere = "above" | "below" | "loose";

export interface FloorLine {
  key: string;
  protocol: Protocol;
  /** `to` is the end nearer Home Assistant. */
  from: FloorEnd;
  to: FloorEnd;
  /** The weakest reading of every route over it. */
  strength: XrayLinkStrength;
  /** Worked out from who hears whom: the likely way, not a sure one. */
  probably: boolean;
  /** The drawn devices that lean on it. Empty when its network does not say. */
  behind: string[];
}

/** A node without a device, at the end of a line on this floor. */
export interface FloorNode {
  key: string;
  name: string;
  protocol: Protocol;
  /** Whether it is where its network reaches Home Assistant. */
  home: boolean;
}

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
  /** The Connections of this floor alone, for the words beside it and the list. */
  connections: Connections;
}

/**
 * Whether others lean on a line, not only the device it starts at. A hop
 * of a network that routes by source can carry only another device: the
 * one it starts at goes home its own way.
 */
export const carriesOthers = (line: FloorLine): boolean =>
  line.behind.some((id) => line.from.kind !== "device" || id !== line.from.id);

const endKey = (end: FloorEnd): string =>
  end.kind === "device" ? end.id : end.kind === "node" ? end.key : end.kind;

/**
 * The Connections of only these devices: the words beside a floor and its
 * list say what is on it. How old a network's oldest reading is, and what
 * could not be read, stay the network's own.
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
  const protocols: ProtocolSummary[] = connections.protocols
    .map((summary) => {
      const own = talking.filter((device) => device.way === summary.protocol);
      return {
        ...summary,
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

  const rows = new Map(overview.devices.map((device) => [device.id, device]));
  /** The drawn device a device of an answer is: itself, or its twin. */
  const drawnOf = (id: string | null): string | undefined => {
    if (id === null) {
      return undefined;
    }
    const drawnId = rows.get(id)?.twin_of ?? id;
    return connections.devices.has(drawnId) ? drawnId : undefined;
  };
  const nameOf = (id: string): string =>
    connections.devices.get(id)?.name ?? id;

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
  // Who is at the far end of a line: elsewhere gets named for them too.
  const reached = new Set<string>();
  const looseArea = new Map<string, DrawnArea>();
  for (const area of home.loose) {
    for (const device of area.devices) {
      looseArea.set(device.id, area);
    }
  }

  const endOf = (
    id: string | null,
    entry: string,
    node: string,
    name: string | null | undefined,
  ): FloorEnd | undefined => {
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
    return { kind: elsewhere(drawn) };
  };

  const links = answer.links.filter(
    (link) => link.uses && isProtocol(link.protocol),
  );

  // Every hop a route takes with an end here, once: many routes cross
  // one hop, and they all lean on it. What comes in from elsewhere is one
  // line per device here it comes in through.
  const lines = new Map<string, FloorLine & { leaning: Set<string> }>();
  const nodes = new Map<string, FloorNode>();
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
    // A proxy here that hears a device of another floor tells no way to
    // that floor: Bluetooth is hearing, not a route.
    if (
      protocol === "bluetooth" &&
      [from, to].some((end) => end.kind !== "device" && end.kind !== "node")
    ) {
      continue;
    }
    for (const [end, id] of [
      [from, link.from],
      [to, link.to],
    ] as const) {
      const drawn = drawnOf(id);
      if (end.kind !== "device" && end.kind !== "node" && drawn) {
        reached.add(drawn);
      }
    }
    for (const end of [from, to]) {
      if (end.kind === "node" && !nodes.has(end.key)) {
        nodes.set(end.key, {
          key: end.key,
          name: end.name,
          protocol,
          // A scanner hears: it is no place Bluetooth reaches home.
          home: end === to && link.to_home && protocol !== "bluetooth",
        });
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
      probably: (known?.probably ?? true) && link.known_from === "hearing",
      behind: [],
      leaning,
    });
  }

  const drawnLines: FloorLine[] = [...lines.values()].map(
    ({ leaning, ...line }) => ({ ...line, behind: [...leaning] }),
  );

  // Where a network reaches Home Assistant on this floor.
  const homeEnds = [
    ...new Set(
      links
        // A Bluetooth proxy hears, it is no place a network ends.
        .filter((link) => link.to_home && link.protocol !== "bluetooth")
        .map((link) => drawnOf(link.to))
        .filter((id) => id !== undefined && here.has(id)),
    ),
  ] as string[];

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

  const routed = drawnLines.filter((line) => line.protocol !== "bluetooth");
  // A device here that carries the most: its hop on carries every one it
  // takes in, so a line coming in only wins without one going on.
  const outOfHere = (line: FloorLine) => line.from.kind === "device";
  let busiest: FloorLine | undefined;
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
    floor,
    rooms: floor.areas.map((area) => ({
      area,
      devices: area.devices
        .map((device) => connections.devices.get(device.id))
        .filter((device) => device !== undefined),
    })),
    lines: drawnLines,
    nodes: [...nodes.values()],
    homeEnds,
    above: crossingOf("above"),
    below: crossingOf("below"),
    loose: crossingOf("loose"),
    noTrunks:
      floor.devices > 0 && !routed.some((line) => line.behind.length > 0),
    busiest,
    connections: cutConnections(connections, here, {
      areaOf: (id) => areaName.get(id),
      over: new Set(drawnLines.map((line) => line.protocol)),
    }),
  };
};
