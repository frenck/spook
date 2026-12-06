/**
 * Today's readers of the Connections lens, said the way
 * `spook/xray/connections` answers: what the backend has to match.
 *
 * Only for recording `tests/xray_connections_cases.json` from the panel's
 * own readers, before they go. Goes with them, when the panel reads the
 * backend.
 */
import type { Home } from "../src/xray";
import type {
  ConnectedDevice,
  Connections,
  ProtocolSummary,
  WeakWay,
} from "../src/xray-connections";
import type { Crossing, FloorConnections } from "../src/xray-connections-floor";
import type { RoomConnections } from "../src/xray-connections-room";

// `NO_ROOM` of the room reader, said here: this module is loaded while
// that one is being recorded.
const NO_ROOM = ":no_room";

const deviceRow = (device: ConnectedDevice, here: boolean) => ({
  id: device.id,
  here,
  way: device.way,
  radio: device.radio ?? null,
  hub: device.hub ?? null,
  passes_on: device.passesOn,
  strength: device.strength ?? null,
  measured: device.measured ?? null,
  sleeps: device.sleeps,
  says: device.says ?? null,
});

const networkRow = (summary: ProtocolSummary) => ({
  protocol: summary.protocol,
  devices: summary.devices,
  weak: summary.weak,
  rated: summary.rated,
  measured: summary.measured ?? null,
  routes: summary.routes,
  heard: summary.heard,
  problems: summary.problems.map((source) => ({
    entry_id: source.entry_id,
    title: source.title,
    problem: source.problem,
  })),
});

/** Where each drawn device is: its area, by ID. */
const areaIds = (home: Home): Map<string, string> => {
  const areas = new Map<string, string>();
  for (const area of [
    ...home.floors.flatMap((floor) => floor.areas),
    ...home.loose,
  ]) {
    for (const device of area.devices) {
      areas.set(device.id, area.id);
    }
  }
  return areas;
};

const weakRow = (way: WeakWay, areas: Map<string, string>) => ({
  key: way.key,
  protocol: way.protocol,
  device: way.device.id,
  area: areas.get(way.device.id) ?? null,
  to: way.to ?? null,
  to_home: way.toHome,
  via: way.via ?? null,
  leaning: way.leaning ?? null,
  strength: way.strength,
  measured: way.measured,
  kind: way.kind,
  broke_at: way.brokeAt ?? null,
  status: way.status ?? null,
  box: way.box ?? false,
});

type AnyEnd = { kind: string; id?: string; key?: string; place?: string };

const endRow = (end: AnyEnd) => {
  if (end.kind === "node") {
    return { kind: "node", key: end.key };
  }
  if (end.kind === "away") {
    return {
      kind: "away",
      id: end.id,
      area: end.place === NO_ROOM ? null : end.place,
    };
  }
  return end;
};

const words = (connections: Connections, areas: Map<string, string>) => ({
  networks: connections.protocols.map(networkRow),
  weak: connections.weak.map((way) => weakRow(way, areas)),
  reach_only: connections.reachOnly,
  listen_only: connections.listenOnly,
  hidden: connections.hidden.map((hub) => ({
    id: hub.id,
    devices: hub.devices,
  })),
  oldest: connections.oldest ?? null,
  nothing: connections.nothing,
});

const crossingRow = (
  crossing: Crossing | undefined,
  home: Home,
  loose: boolean,
) => {
  if (crossing === undefined) {
    return null;
  }
  const byName = new Map(
    (loose ? home.loose : home.floors).map((place) => [place.name, place.id]),
  );
  return {
    places: crossing.names.map((name) => byName.get(name) ?? name),
    no_room: crossing.noRoom,
    devices: crossing.devices,
    through: crossing.through.map((entry) => ({
      id: entry.id,
      count: entry.count,
    })),
  };
};

/** The whole home, the way the backend answers it, without what it adds. */
export const homeWire = (connections: Connections, home: Home) => {
  const areas = areaIds(home);
  return {
    devices: [...connections.devices.values()].map((device) =>
      deviceRow(device, true),
    ),
    // A line of the whole home: today without its age and who leans on it.
    lines: connections.backbones.map((hop) => ({
      key: hop.key,
      protocol: hop.protocol,
      from: { kind: "device", id: hop.from },
      to:
        hop.to === undefined
          ? { kind: "node", key: hop.node }
          : { kind: "device", id: hop.to },
      strength: hop.strength,
      probably: hop.probably,
    })),
    nodes: connections.nodes.map((node) => ({
      key: node.key,
      protocol: node.protocol,
      name: node.name,
      home: node.home,
    })),
    ...words(connections, areas),
    above: null,
    below: null,
    loose: null,
  };
};

/** One floor, the way the backend answers it. */
export const floorWire = (floor: FloorConnections, home: Home) => {
  const areas = areaIds(home);
  return {
    devices: [...floor.connections.devices.values()].map((device) =>
      deviceRow(device, true),
    ),
    lines: floor.lines.map((line) => ({
      key: line.key,
      protocol: line.protocol,
      from: endRow(line.from),
      to: endRow(line.to),
      strength: line.strength,
      measured: line.measured,
      probably: line.probably,
      behind: line.behind,
    })),
    nodes: floor.nodes.map((node) => ({
      key: node.key,
      protocol: node.protocol,
      name: node.name,
      home: node.home,
    })),
    home_ends: floor.homeEnds,
    busiest: floor.busiest?.key ?? null,
    ...words(floor.connections, areas),
    above: crossingRow(floor.above, home, false),
    below: crossingRow(floor.below, home, false),
    loose: crossingRow(floor.loose, home, true),
  };
};

/** One room, the way the backend answers it. */
export const roomWire = (room: RoomConnections, home: Home) => {
  const areas = areaIds(home);
  // The far ends in the order of the home.
  const order = [
    ...home.floors.flatMap((floor) => floor.areas),
    ...home.loose,
  ].flatMap((area) => area.devices.map((device) => device.id));
  order.push(...home.noRoom.map((device) => device.id));
  const far = room.rooms
    .slice(1)
    .flatMap((card) => card.devices)
    .sort((one, other) => order.indexOf(one.id) - order.indexOf(other.id));
  return {
    devices: [
      ...[...room.connections.devices.values()].map((device) =>
        deviceRow(device, true),
      ),
      ...far.map((device) => deviceRow(device, false)),
    ],
    lines: roomLines(room),
    nodes: room.nodes.map((node) => ({
      key: node.key,
      protocol: node.protocol,
      name: node.name,
      home: node.home,
    })),
    home_ends: room.homeEnds,
    busiest: room.busiest ? roomKey(room.busiest) : null,
    ...words(room.connections, areas),
    above: null,
    below: null,
    loose: null,
  };
};

/** A line's key the backend's way: a device elsewhere by its ID too. */
const roomKey = (line: { protocol: string; from: AnyEnd; to: AnyEnd }) => {
  const endKey = (end: AnyEnd) =>
    end.kind === "device" || end.kind === "away"
      ? end.id
      : end.kind === "node"
        ? end.key
        : JSON.stringify(end);
  return JSON.stringify([line.protocol, endKey(line.from), endKey(line.to)]);
};

/** A room's lines with where their far ends are: the room's own words. */
const roomLines = (room: RoomConnections) => {
  const away = new Map(
    [...room.leaves, ...room.comesIn].flatMap((line) =>
      [line.from, line.to]
        .filter((end) => end.kind === "away")
        .map((end) => [(end as { id: string }).id, end] as const),
    ),
  );
  return room.lines.map((line) => {
    const end = (at: AnyEnd) =>
      at.kind === "device" && !room.own.has(at.id!)
        ? endRow(away.get(at.id!) ?? awayOf(room, at.id!))
        : endRow(at);
    return {
      key: roomKey(line),
      protocol: line.protocol,
      from: end(line.from),
      to: end(line.to),
      strength: line.strength,
      measured: line.measured,
      probably: line.probably,
      behind: line.behind,
    };
  });
};

/** A device elsewhere, by the card it is drawn in. */
const awayOf = (room: RoomConnections, id: string): AnyEnd => {
  const card = room.rooms.find((each) =>
    each.devices.some((device) => device.id === id),
  );
  return { kind: "away", id, place: card?.area.id ?? NO_ROOM };
};
