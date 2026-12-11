/**
 * What `spook/xray/connections` answers, in the shapes the Connections lens
 * draws from: the whole home, one floor, one room.
 *
 * Nothing is worked out here that the backend works out: which way a device
 * takes, how strong, how old, who leans on what. Only what the picture
 * needs on top, from the home it already has: names, the rooms' cards and
 * their order, which line leaves a room and which comes in.
 */
import type {
  XrayConnections,
  XrayConnectionsEnd,
  XrayConnectionsLine,
} from "@spook/shared/websocket/xray-connections";
import type { XrayLinkSource } from "@spook/shared/websocket/xray-focus";
import type { XrayOverview } from "@spook/shared/websocket/xray-overview";
import type { DrawnArea, DrawnFloor, Home } from "./xray";
import type {
  ConnectedDevice,
  Connections,
  Protocol,
  UnreachableBy,
  Way,
} from "./xray-connections";
import type {
  Crossing,
  Elsewhere,
  FloorConnections,
  FloorLine,
} from "./xray-connections-floor";
import type { LineNode } from "./xray-connections-lines";
import {
  NO_ROOM,
  type RoomAway,
  type RoomConnections,
  type RoomLine,
} from "./xray-connections-room";

/** What every scope reads the same way. */
interface Reader {
  answer: XrayConnections;
  nameOf: (id: string) => string;
  areaName: (id: string | null) => string | undefined;
  nodes: LineNode[];
  /** Every device the answer names, here or at a line's far end. */
  devices: Map<string, ConnectedDevice>;
}

const ROUTER_WAYS: ReadonlySet<string> = new Set(["wifi", "wired"]);

/**
 * Whether a device passes others on over Wi-Fi or a cable: an access point,
 * a switch, a router. Not a Bluetooth proxy that only hangs on the Wi-Fi
 * itself: its network says it passes on Bluetooth.
 */
export const passesOnRouter = (device: {
  passes_on_over: readonly string[];
}): boolean => device.passes_on_over.some((each) => ROUTER_WAYS.has(each));

const reader = (
  answer: XrayConnections,
  home: Home,
  overview: XrayOverview,
): Reader => {
  const rows = new Map(overview.devices.map((device) => [device.id, device]));
  const areas = new Map(
    [...home.floors.flatMap((floor) => floor.areas), ...home.loose].map(
      (area) => [area.id, area.name],
    ),
  );
  const devices = new Map<string, ConnectedDevice>();
  for (const device of answer.devices) {
    const row = rows.get(device.id);
    devices.set(device.id, {
      id: device.id,
      name: row?.name ?? device.id,
      kind: row?.kind ?? "device",
      domain: row?.domain ?? null,
      device_class: row?.device_class ?? null,
      way: device.way as Way,
      radio: device.radio ?? undefined,
      hub: device.hub ?? undefined,
      passesOn: device.passes_on,
      strength: device.strength ?? undefined,
      measured: device.measured ?? undefined,
      sleeps: device.sleeps,
      says: device.says ?? undefined,
      others: device.clients_without_device || undefined,
      routerRelay: passesOnRouter(device) || undefined,
      reachedOver: device.reached_over ?? undefined,
      onNetwork: device.on_network ?? undefined,
    });
  }
  return {
    answer,
    nameOf: (id) => rows.get(id)?.name ?? id,
    areaName: (id) => (id === null ? undefined : areas.get(id)),
    nodes: answer.nodes.map((node) => ({
      key: node.key,
      name: node.name,
      protocol: node.protocol as Protocol,
      home: node.home,
    })),
    devices,
  };
};

/** The words of a scope, for the devices here. */
const connectionsOf = (read: Reader, here: Set<string>): Connections => {
  const { answer } = read;
  return {
    devices: new Map([...read.devices].filter(([id]) => here.has(id))),
    // Only the whole home's lines: a floor or room has lines of its own.
    lines: [],
    nodes: [],
    protocols: answer.networks.map((network) => ({
      protocol: network.protocol as Protocol,
      devices: network.devices,
      weak: network.weak,
      rated: network.rated,
      measured: network.measured ?? undefined,
      // Only what the lens says of a network that could not be read.
      problems: network.problems as XrayLinkSource[],
      routes: network.routes,
      heard: network.heard,
    })),
    hidden: answer.hidden.map((hub) => ({
      id: hub.id,
      name: read.nameOf(hub.id),
      devices: hub.devices,
    })),
    reachOnly: answer.reach_only,
    listenOnly: answer.listen_only,
    weak: answer.weak.map((way) => ({
      key: way.key,
      protocol: way.protocol as Protocol,
      device: { id: way.device, name: read.nameOf(way.device) },
      area: read.areaName(way.area),
      to: way.to ?? undefined,
      toHome: way.to_home,
      ...(way.via !== null && { via: way.via }),
      ...(way.leaning !== null && { leaning: way.leaning }),
      strength: way.strength,
      measured: way.measured,
      kind: way.kind,
      brokeAt: way.broke_at ?? undefined,
      ...(way.status !== null && { status: way.status }),
      ...(way.box && { box: true }),
    })),
    oldest: answer.oldest
      ? {
          protocol: answer.oldest.protocol as Protocol,
          measured: answer.oldest.measured,
        }
      : undefined,
    nothing: answer.nothing,
  };
};

/**
 * Who says a line to a hub does not reach its device: the device's own
 * record says whether its bridge did. A device not known here, like one
 * folded into a floor elsewhere, cannot say: undefined.
 */
const unreachableBy = (
  read: Reader,
  line: XrayConnectionsLine,
): UnreachableBy => {
  if (line.status !== "unreachable") {
    return undefined;
  }
  const id = (line.from as { id?: string }).id;
  const device = id === undefined ? undefined : read.devices.get(id);
  if (device === undefined) {
    return undefined;
  }
  return device.says?.status === "unreachable" ? "bridge" : "tried";
};

/**
 * Whether the status of a line is a bridge's last word, from before Home
 * Assistant lost it. Only when the line says what the bridge said: a
 * message that failed on the device's own radio is no word of the bridge.
 */
const statusLast = (read: Reader, line: XrayConnectionsLine): boolean => {
  const id = (line.from as { id?: string }).id;
  const says = id === undefined ? undefined : read.devices.get(id)?.says;
  return (
    line.status !== null && says?.last === true && says.status === line.status
  );
};

/** The whole home through the Connections lens. */
export const connectionsFromAnswer = (
  answer: XrayConnections,
  home: Home,
  overview: XrayOverview,
): Connections => {
  const read = reader(answer, home, overview);
  const ends = new Set(
    answer.lines.flatMap((line) =>
      line.to.kind === "node" ? [line.to.key] : [],
    ),
  );
  return {
    ...connectionsOf(read, new Set(read.devices.keys())),
    nodes: read.nodes.filter((node) => ends.has(node.key)),
    // Every line of the whole home starts at a device.
    lines: answer.lines.map((line) => ({
      key: line.key,
      protocol: line.protocol as Protocol | "hub",
      from: (line.from as { id: string }).id,
      to: line.to.kind === "device" ? line.to.id : undefined,
      ...(line.to.kind === "node" && { node: line.to.key }),
      strength: line.strength,
      strengthByWord: line.strength_by_word,
      probably: line.probably,
      throughHub: line.known_from === "through_hub",
      status: line.status ?? undefined,
      unreachableBy: unreachableBy(read, line),
      statusLast: statusLast(read, line),
      backbone: line.backbone,
    })),
  };
};

/**
 * Whether a network here tells which way its messages go. A line to a hub
 * does not: Home Assistant only registers the hub, the hops are unknown.
 */
const trunks = (lines: XrayConnectionsLine[]): boolean =>
  lines.some(
    (line) =>
      line.protocol !== "bluetooth" &&
      line.known_from !== "through_hub" &&
      line.behind.length > 0,
  );

const lineOf = <Away>(
  read: Reader,
  line: XrayConnectionsLine,
  away: (end: XrayConnectionsEnd) => Away,
) => {
  const end = (at: XrayConnectionsEnd) => {
    if (at.kind === "device") {
      return { kind: "device" as const, id: at.id };
    }
    if (at.kind === "node") {
      const node = read.nodes.find((each) => each.key === at.key);
      return { kind: "node" as const, key: at.key, name: node?.name ?? at.key };
    }
    return away(at);
  };
  return {
    key: line.key,
    protocol: line.protocol as Protocol | "hub",
    from: end(line.from),
    to: end(line.to),
    strength: line.strength,
    strengthByWord: line.strength_by_word,
    measured: line.measured,
    probably: line.probably,
    behind: line.behind,
    throughHub: line.known_from === "through_hub",
    status: line.status ?? undefined,
    unreachableBy: unreachableBy(read, line),
    statusLast: statusLast(read, line),
  };
};

/** One floor through the Connections lens; undefined for one not drawn. */
export const floorFromAnswer = (
  answer: XrayConnections,
  home: Home,
  overview: XrayOverview,
  floorId: string,
): FloorConnections | undefined => {
  const floor = home.floors.find((each) => each.id === floorId);
  if (floor === undefined) {
    return undefined;
  }

  const read = reader(answer, home, overview);
  const here = new Set(
    answer.devices.filter((device) => device.here).map((device) => device.id),
  );
  const lines: FloorLine[] = answer.lines.map((line) =>
    lineOf(read, line, (end) => ({ kind: end.kind as Elsewhere })),
  );
  // Above and below are floors, loose are areas: two registries, whose
  // IDs can be the same.
  const floorName = new Map(home.floors.map((each) => [each.id, each.name]));
  const looseName = new Map(home.loose.map((area) => [area.id, area.name]));
  const crossing = (
    found: XrayConnections["above"],
    names: Map<string, string>,
  ): Crossing | undefined =>
    found
      ? {
          names: found.places.map((id) => names.get(id) ?? id),
          noRoom: found.no_room,
          devices: found.devices,
          through: found.through.map((entry) => ({
            id: entry.id,
            name: read.nameOf(entry.id),
            count: entry.count,
          })),
        }
      : undefined;

  return {
    floor,
    rooms: floor.areas.map((area) => ({
      area,
      devices: area.devices
        .map((device) => read.devices.get(device.id))
        .filter((device) => device !== undefined),
    })),
    lines,
    nodes: read.nodes,
    homeEnds: answer.home_ends,
    above: crossing(answer.above, floorName),
    below: crossing(answer.below, floorName),
    loose: crossing(answer.loose, looseName),
    noTrunks: floor.devices > 0 && !trunks(answer.lines),
    busiest: lines.find((line) => line.key === answer.busiest),
    connections: connectionsOf(read, here),
  };
};

/** One room through the Connections lens; undefined for one not drawn. */
export const roomFromAnswer = (
  answer: XrayConnections,
  home: Home,
  overview: XrayOverview,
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
  const read = reader(answer, home, overview);
  const own = new Set(area.devices.map((device) => device.id));
  const awayOf = (end: XrayConnectionsEnd): RoomAway => {
    const { id, area: place } = end as { id: string; area: string | null };
    return { kind: "away", id, place: place ?? NO_ROOM };
  };
  const roomLines: RoomLine[] = answer.lines.map((line) =>
    lineOf(read, line, awayOf),
  );
  const isAway = (end: RoomLine["from"]): end is RoomAway =>
    end.kind === "away";

  // On the picture, a device elsewhere is drawn in its own room's card.
  const drawnEnd = (end: RoomLine["from"]): FloorLine["from"] =>
    isAway(end) ? { kind: "device", id: end.id } : end;
  const lines: FloorLine[] = roomLines.map((line) => ({
    ...line,
    from: drawnEnd(line.from),
    to: drawnEnd(line.to),
  }));

  // Who is drawn where, elsewhere: only the devices at a line's far end.
  const farOf = new Map<string, Set<string>>();
  for (const line of roomLines) {
    for (const end of [line.from, line.to]) {
      if (isAway(end)) {
        farOf.set(end.place, (farOf.get(end.place) ?? new Set()).add(end.id));
      }
    }
  }

  // The way home first: the rooms a line out of this one goes to, the one
  // most lean on first, the home's order between as many. Then the rest in
  // the order of the home. A device behind two lines counts once.
  const wayHome = new Map<string, Set<string>>();
  for (const line of roomLines) {
    if (
      line.protocol !== "bluetooth" &&
      line.from.kind === "device" &&
      isAway(line.to)
    ) {
      const leaning = wayHome.get(line.to.place) ?? new Set<string>();
      line.behind.forEach((id) => leaning.add(id));
      wayHome.set(line.to.place, leaning);
    }
  }
  const noRoom = {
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

  const deviceOf = (id: string) => read.devices.get(id);
  const others = new Map<string, { floor: DrawnFloor | undefined }>();
  const rooms: FloorConnections["rooms"] = [
    {
      area,
      devices: area.devices
        .map((device) => deviceOf(device.id))
        .filter((device) => device !== undefined),
    },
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

  // A way in or out, in words: only a network that tells routes. A line to
  // a hub is no route: the hops in between are not known, and its card
  // says so.
  const routed = roomLines.filter(
    (line) => line.protocol !== "bluetooth" && !line.throughHub,
  );
  const outside = (end: RoomLine["from"]) => isAway(end) || end.kind === "node";
  const byCount = (one: RoomLine, other: RoomLine) =>
    other.behind.length - one.behind.length;
  const leaves = routed
    .filter((line) => line.from.kind === "device" && outside(line.to))
    .sort(byCount);
  const comesIn = routed
    .filter((line) => outside(line.from) && line.to.kind === "device")
    .sort(byCount);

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
    homeEnds: answer.home_ends,
    above: undefined,
    below: undefined,
    loose: undefined,
    noTrunks: own.size > 0 && !trunks(answer.lines),
    busiest: lines.find((line) => line.key === answer.busiest),
    connections: connectionsOf(read, own),
    area,
    roomFloor: mine.floor,
    own,
    others,
    leaves,
    comesIn,
  };
};

/**
 * How many are on a device or behind it, as its network says: the drawn
 * devices whose way goes over the line it starts, and the clients with no
 * device on it or on any of those. Its twins are it. Never itself.
 *
 * Undefined for a device no line starts at, like a gateway at the end of
 * the cable: a line that ends at it carries only who passes others on, not
 * a tablet on its Wi-Fi, so a count from those would be too low.
 */
export const onOrBehind = (
  answer: XrayConnections,
  ids: ReadonlySet<string>,
): number | undefined => {
  const behind = new Set<string>();
  let starts = false;
  // Only the backbone: a device's own hop, or one to its hub, carries
  // only itself and the devices that hang on it, never what a router does.
  for (const line of answer.lines) {
    if (
      !line.backbone ||
      line.from.kind !== "device" ||
      !ids.has(line.from.id)
    ) {
      continue;
    }
    starts = true;
    for (const device of line.behind) {
      if (!ids.has(device)) {
        behind.add(device);
      }
    }
  }
  if (!starts) {
    return undefined;
  }

  // Clients with no device are only counted, on the device they are on.
  const unnamed = answer.devices
    .filter((device) => ids.has(device.id) || behind.has(device.id))
    .reduce((sum, device) => sum + device.clients_without_device, 0);
  return behind.size + unnamed;
};
