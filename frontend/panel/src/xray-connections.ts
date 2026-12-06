/**
 * The Connections lens on the whole home: how each device reaches Home
 * Assistant, read from `spook/xray/links` next to the overview.
 *
 * Per device: the network it talks over, whether it passes others on, how
 * strong its own way in is, and whether it sleeps. Per network: how many
 * devices, how many weak, and how old the oldest reading is. And the hops
 * of the backbone: the ways home of the devices that pass others on.
 *
 * Only what the networks say. A device nothing is known of is not drawn
 * as fine, and a way worked out from who hears whom is never drawn as one
 * a routing table names.
 *
 * Plain functions of what they get, like the rest of X-ray.
 */
import type {
  XrayLinkSource,
  XrayLinkStrength,
  XrayMeasured,
  XrayRealLink,
} from "@spook/shared/websocket/xray-focus";
import type {
  XrayLinks,
  XraySignal,
  XraySignalStatus,
} from "@spook/shared/websocket/xray-links";
import type {
  XrayDevice,
  XrayOverview,
} from "@spook/shared/websocket/xray-overview";
import type { DrawnArea, DrawnDevice, Home } from "./xray";
import { isBox, isBoxSignal, older, UNKNOWN_WHEN } from "./xray-route";

/** The networks, the way X-ray names them, in the order it shows them. */
export const PROTOCOLS = [
  "zigbee",
  "zwave",
  "thread",
  "bluetooth",
  "io_homecontrol",
  "wifi",
] as const;

export type Protocol = (typeof PROTOCOLS)[number];

export const isProtocol = (value: string): value is Protocol =>
  (PROTOCOLS as readonly string[]).includes(value);

/**
 * How a device reaches Home Assistant, as far as I can tell:
 *
 * - a network: its links, its signal, or the integration of a network I
 *   read, say so.
 * - `hub`: through a hub whose own network I cannot read, like a bridge.
 * - `unread`: nothing I read says.
 */
export type Way = Protocol | "hub" | "unread";

/** The order runs of icons go in a tile: the networks, then the rest. */
export const WAYS: readonly Way[] = [...PROTOCOLS, "hub", "unread"];

export interface ConnectedDevice {
  id: string;
  name: string;
  /** For its icon. */
  kind: XrayDevice["kind"];
  domain: string | null;
  /** For a sensor, what it senses: for its icon. */
  device_class: string | null;
  way: Way;
  /**
   * For a part, like one socket of a power strip: the device whose radio
   * it talks over. Undefined when that is itself.
   */
  radio?: string;
  /** For `hub`: the hub it connects through. */
  hub: string | undefined;
  /** Others reach Home Assistant through it: a router, a proxy, a stick. */
  passesOn: boolean;
  /**
   * How strong its own way in is: its first hop, or how well its last
   * message arrived. Undefined when nothing says.
   */
  strength: XrayLinkStrength | undefined;
  measured: XrayMeasured | undefined;
  /**
   * Its last message was tried, and did not get there. Only the panel's own
   * reader says it, for the cuts the backend makes now.
   */
  tried?: boolean;
  /** It sleeps: what is known of it is as old as its last word. */
  sleeps: boolean;
  /**
   * What its network says of it in a word instead of a number, and who
   * says it: like a Hue Bridge that reaches it, or does not.
   */
  says?: {
    status: XraySignalStatus;
    by: string;
    /** Not of now: the last word heard, and since when nobody knows. */
    last: boolean;
  };
  /**
   * Whether a reading of it says how well it is heard: a link, or a signal
   * that is no bridge's word. Never for a device nothing was read of. Only
   * the panel's own reader says it, for the cuts the backend makes now.
   */
  heard?: boolean;
}

/** One hop of the backbone: a device that passes others on, on its way in. */
export interface Backbone {
  key: string;
  protocol: Protocol;
  /** A drawn device. */
  from: string;
  /**
   * The drawn device nearer Home Assistant. Undefined when that is a node
   * without a device, like a Thread border router: then `node` is its key.
   */
  to: string | undefined;
  node?: string;
  strength: XrayLinkStrength;
  /** Worked out from who hears whom: the likely way, not a sure one. */
  probably: boolean;
}

/**
 * A node a network knows that Home Assistant has no device for, like a
 * Thread border router: the end of a hop of the backbone, with no room.
 */
export interface ConnectionNode {
  /** Its network's entry and its node, as `nodeKey` keys it. */
  key: string;
  protocol: Protocol;
  /** The name it goes by on its network, or its address. */
  name: string;
  /** Where its network reaches Home Assistant. */
  home: boolean;
}

export interface ProtocolSummary {
  protocol: Protocol;
  /** The devices that talk over it. */
  devices: number;
  /** Of those, how many have a weak way in, or one that did not get there. */
  weak: number;
  /** Of those, how many have a way in I know the strength of. */
  rated: number;
  /** As old as the oldest reading. Undefined without any. */
  measured: XrayMeasured | undefined;
  /**
   * Per source of it, like one Zigbee network and one Hue Bridge: how old
   * its oldest reading is, and the drawn devices it reads. Part of the
   * home takes the age of only the sources with a device there.
   */
  ages?: { measured: XrayMeasured; devices: string[] }[];
  /** The networks of it that could not be read, with why. */
  problems: XrayLinkSource[];
  /** Whether it says which way its devices take, or only how well they are heard. */
  routes: boolean;
  /**
   * Whether a device of it was heard with a number. A bridge that only
   * says whether it reaches a device gives a word, not how well.
   */
  heard: boolean;
}

/** A hub whose own network I cannot read, and how many devices are behind it. */
export interface HiddenHub {
  id: string;
  name: string;
  devices: number;
}

/** A weak way in, for the list: weakest first. */
export interface WeakWay {
  key: string;
  protocol: Protocol;
  /** The drawn device whose way it is. */
  device: { id: string; name: string };
  area: string | undefined;
  /** Who it reaches: a device, or a network's name. */
  to: string | undefined;
  /** Whether it reaches Home Assistant itself. */
  toHome: boolean;
  /** For a hop of a node without a device on its way: that node's name. */
  via?: string;
  /**
   * The drawn devices whose way goes over it. Part of the home, like a
   * floor, without the device whose hop it is gives it to one of its own.
   */
  leaning?: string[];
  strength: XrayLinkStrength;
  measured: XrayMeasured;
  /**
   * `link`: a hop it takes. `signal`: how well its last message arrived.
   * `tried`: its last message did not get there.
   */
  kind: "link" | "signal" | "tried";
  /** For `tried`: whether the network says where it broke. */
  brokeAt: string | undefined;
  /** For a `signal` in a word, like Hue's: the word, and `to` says who. */
  status?: XraySignalStatus;
  /**
   * For a `signal` a box says, like an Overkiz box: `to` is the box. It
   * says how the signal between the two is, not who hears whom.
   */
  box?: boolean;
}

export interface Connections {
  /** Every drawn device, by ID. */
  devices: Map<string, ConnectedDevice>;
  backbones: Backbone[];
  /** The nodes without a device a hop of the backbone ends at. */
  nodes: ConnectionNode[];
  /** The networks with a device or a source, in the order of `PROTOCOLS`. */
  protocols: ProtocolSummary[];
  hidden: HiddenHub[];
  /**
   * The networks that say per device whether they reach it, and not which
   * way: like a Hue Bridge. With how many drawn devices they say it of.
   */
  reachOnly: { entry_id: string; title: string; devices: string[] }[];
  /**
   * The drawn devices that only listen, like an RTS blind: their box sends
   * to them and hears nothing back. No signal is how they work.
   */
  listenOnly: string[];
  /** Weakest first. */
  weak: WeakWay[];
  /** The oldest reading of the whole home, and its network. */
  oldest: { protocol: Protocol; measured: XrayMeasured } | undefined;
  /** No network I read has anything to say. */
  nothing: boolean;
}

// ---------------------------------------------------------------------------
// The rules the tools of AI agents use too. Ported from Python: a change on
// one side goes to the other, with the cases of its tests.
// ---------------------------------------------------------------------------

/**
 * Whether a link carries messages: a route, or one a message was tried
 * over. `_carries` in `ectoplasms/homeassistant/tools/xray_weak_links.py`.
 */
export const carries = (link: XrayRealLink): boolean =>
  link.uses || link.known_from === "tried";

/**
 * A hop by its network and its two nodes, whosever route it is on: a route
 * apart from what was only tried over the same two nodes. `_pair` in
 * `xray_weak_links.py`.
 */
export const pairOf = (link: XrayRealLink): string =>
  JSON.stringify([link.entry_id, link.from_node, link.to_node, link.uses]);

/** Weakest first. `_RANK` in `xray_weak_links.py`. */
const RANK: Partial<Record<string, number>> = { none: 0, weak: 1 };

const weakRank = (link: XrayRealLink): [number, number, number, string] => [
  RANK[link.strength ?? "weak"] ?? 1,
  // Of the same word, where a try broke first: no number to compare.
  link.known_from === "tried" ? 0 : 1,
  link.value ?? 0,
  link.from_node,
];

const compareRanks = (
  first: readonly (number | string)[],
  second: readonly (number | string)[],
): number => {
  for (let index = 0; index < first.length; index++) {
    const [one, other] = [first[index]!, second[index]!];
    if (one < other) {
      return -1;
    }
    if (one > other) {
      return 1;
    }
  }
  return 0;
};

/**
 * The weak hops, weakest first: a hop on many routes once, with the weakest
 * reading of it. `_weakest` in `xray_weak_links.py`.
 */
export const weakest = (links: Iterable<XrayRealLink>): XrayRealLink[] => {
  const found = new Map<unknown, XrayRealLink>();
  for (const link of links) {
    if (!carries(link) || RANK[link.strength ?? ""] === undefined) {
      continue;
    }
    // In a network that routes by source, one hop is on the routes of
    // several nodes. Elsewhere every link is its own.
    const key = link.route_for == null ? link : pairOf(link);
    const known = found.get(key);
    if (
      known === undefined ||
      compareRanks(weakRank(link), weakRank(known)) < 0
    ) {
      found.set(key, link);
    }
  }
  return [...found.values()].sort((one, other) =>
    compareRanks(weakRank(one), weakRank(other)),
  );
};

// ---------------------------------------------------------------------------
// Reading the home.
// ---------------------------------------------------------------------------

/** Weakest first, for one strength of a hop many routes cross. */
const STRENGTH_ORDER: Record<string, number> = {
  none: 0,
  weak: 1,
  medium: 2,
  strong: 3,
};

/**
 * The weaker of two words, for one hop several routes cross. A reading
 * beats no reading there: it is the same hop, and one of them measured it.
 */
export const weaker = (
  one: XrayLinkStrength,
  other: XrayLinkStrength,
): XrayLinkStrength => {
  if (one === null || other === null) {
    return one ?? other;
  }
  return (STRENGTH_ORDER[one] ?? 0) <= (STRENGTH_ORDER[other] ?? 0)
    ? one
    : other;
};

/**
 * How a device reaches Home Assistant, of all its ways in: the weakest. A
 * way without a reading sits under okay: no reading is never fine, and a
 * weak one still says more than none at all. One way per node from every
 * reader; two only meet on twins drawn once.
 */
const WAY_IN_ORDER: Record<string, number> = {
  none: 0,
  weak: 1,
  unknown: 1.5,
  medium: 2,
  strong: 3,
};
const wayInStrength = (readings: XrayLinkStrength[]): XrayLinkStrength =>
  readings.reduce((one, other) =>
    (WAY_IN_ORDER[one ?? "unknown"] ?? 0) <=
    (WAY_IN_ORDER[other ?? "unknown"] ?? 0)
      ? one
      : other,
  );

/** Integrations that are a network themselves: all their devices talk over it. */
const ONE_NETWORK_INTEGRATIONS = new Set(["zha", "zwave_js"]);

/** Whether a word means messages may not get through. */
export const isWeak = (strength: XrayLinkStrength | undefined): boolean =>
  strength === "weak" || strength === "none";

/**
 * Of every reading, the oldest. Undefined without any. The same `older` as
 * a route on the focus page.
 */
export const oldestOf = (
  readings: Iterable<{ measured: XrayMeasured }>,
): XrayMeasured | undefined => {
  let oldest: XrayMeasured | undefined;
  for (const reading of readings) {
    oldest =
      oldest === undefined ? reading.measured : older(oldest, reading.measured);
  }
  return oldest;
};

/** Compares two ages: older first, one nobody knows the age of before all. */
const olderFirst = (one: XrayMeasured, other: XrayMeasured): number => {
  if (one.at === null || other.at === null) {
    return Number(other.at === null) - Number(one.at === null);
  }
  return Date.parse(one.at) - Date.parse(other.at);
};

/** Where a device is: the area each drawn device is in. */
const areasOf = (home: Home): Map<string, DrawnArea> => {
  const areas = new Map<string, DrawnArea>();
  const all = [...home.floors.flatMap((floor) => floor.areas), ...home.loose];
  for (const area of all) {
    for (const device of area.devices) {
      areas.set(device.id, area);
    }
  }
  return areas;
};

/** Every device the picture draws: in an area, or in no room yet. */
const drawnDevices = (home: Home): DrawnDevice[] => [
  ...home.floors.flatMap((floor) =>
    floor.areas.flatMap((area) => area.devices),
  ),
  ...home.loose.flatMap((area) => area.devices),
  ...home.noRoom,
];

/** Reads what the Connections lens shows of the whole home. */
export const readConnections = (
  home: Home,
  overview: XrayOverview,
  answer: XrayLinks,
): Connections => {
  const rows = new Map(overview.devices.map((device) => [device.id, device]));
  // The hub a thing hangs on: its own, or one of its twins'. A Matter bulb
  // that is a Hue bulb too hangs on the Hue bridge.
  const hubOf = new Map<string, string>();
  for (const device of overview.devices) {
    const thing = device.twin_of ?? device.id;
    if (device.hub && (!hubOf.has(thing) || device.twin_of === null)) {
      hubOf.set(thing, device.hub);
    }
  }
  const drawn = drawnDevices(home);
  const drawnIds = new Set(drawn.map((device) => device.id));
  const areas = areasOf(home);

  /** The drawn device a device of an answer is: itself, or its twin. */
  const drawnOf = (id: string | null): string | undefined => {
    if (id === null) {
      return undefined;
    }
    const row = rows.get(id);
    const drawnId = row?.twin_of ?? id;
    return drawnIds.has(drawnId) ? drawnId : undefined;
  };

  const nameOf = (id: string): string => rows.get(id)?.name ?? id;

  const links = answer.links.filter((link) => isProtocol(link.protocol));
  const signals = answer.signals.filter((signal) =>
    isProtocol(signal.protocol),
  );

  // Who passes others on: the nearer end of a route another node takes.
  // Per network too: a Bluetooth proxy that is a Zigbee leaf carries no
  // Zigbee backbone.
  const passesOn = new Set<string>();
  const passesOnIn = new Set<string>();
  for (const link of links) {
    const to = drawnOf(link.to);
    if (link.uses && to !== undefined && to !== drawnOf(link.from)) {
      passesOn.add(to);
      passesOnIn.add(JSON.stringify([link.protocol, to]));
    }
  }

  // Per device, everything that says how it reaches Home Assistant.
  const ownWays = new Map<string, XrayRealLink[]>();
  const tries = new Map<string, XrayRealLink[]>();
  const mentioned = new Map<string, Set<Protocol>>();
  // Who sleeps, whatever the link says it with: a Thread child whose
  // parent has no device only has a link that hears it.
  const sleepers = new Set<string>();
  const mention = (id: string | undefined, protocol: string) => {
    if (id === undefined || !isProtocol(protocol)) {
      return;
    }
    const protocols = mentioned.get(id) ?? new Set();
    protocols.add(protocol);
    mentioned.set(id, protocols);
  };
  const add = (
    map: Map<string, XrayRealLink[]>,
    id: string,
    link: XrayRealLink,
  ) => map.set(id, [...(map.get(id) ?? []), link]);

  for (const link of links) {
    const from = drawnOf(link.from);
    mention(from, link.protocol);
    mention(drawnOf(link.to), link.protocol);
    if (from === undefined) {
      continue;
    }
    // A hop of another node's own route says nothing of this one's way in.
    const own = link.route_for == null || link.route_for === link.from_node;
    if (link.sleeps && own) {
      sleepers.add(from);
    }
    if (link.uses && own) {
      add(ownWays, from, link);
    } else if (link.known_from === "tried" && own) {
      add(tries, from, link);
    }
  }
  const signalsOf = new Map<string, XraySignal[]>();
  for (const signal of signals) {
    const device = drawnOf(signal.device);
    mention(device, signal.protocol);
    if (device !== undefined) {
      signalsOf.set(device, [...(signalsOf.get(device) ?? []), signal]);
    }
  }

  // The network of each integration I read, for a device nothing else
  // names: a network that could not be read, or a device it says nothing
  // of. Only an integration that is the network itself: MQTT carries much
  // more than Zigbee2MQTT, and Matter talks Thread and Wi-Fi.
  const protocolOfIntegration = new Map<string, Protocol>();
  for (const source of answer.sources) {
    if (
      isProtocol(source.protocol) &&
      ONE_NETWORK_INTEGRATIONS.has(source.integration)
    ) {
      protocolOfIntegration.set(source.integration, source.protocol);
    }
  }

  const protocolOf = (id: string): Protocol | undefined => {
    const ways = ownWays.get(id) ?? [];
    const said = [
      ...ways.map((link) => link.protocol),
      ...(tries.get(id) ?? []).map((link) => link.protocol),
      ...[...(mentioned.get(id) ?? [])],
    ].filter(isProtocol);
    if (said.length > 0) {
      // The network of its own way in first, in the order of the networks.
      const first = said[0]!;
      return ways.length > 0
        ? first
        : PROTOCOLS.find((protocol) => said.includes(protocol));
    }
    const integration = rows.get(id)?.integration;
    return integration ? protocolOfIntegration.get(integration) : undefined;
  };

  // Who says a word instead of a number: the entry's title, like the
  // bridge's name.
  const titleOf = (entry: string): string =>
    answer.sources.find((source) => source.entry_id === entry)?.title ?? "";
  const saysOf = (readings: XraySignal[]): ConnectedDevice["says"] => {
    const said = readings.find((signal) => signal.status != null);
    return said?.status
      ? {
          status: said.status,
          by: titleOf(said.entry_id),
          // A box never says when, so that says nothing of hearing it now.
          last: said.measured.at === null && !isBox(said.source),
        }
      : undefined;
  };

  const saysSomething = (id: string) =>
    ownWays.has(id) || tries.has(id) || signalsOf.has(id) || mentioned.has(id);

  /**
   * The device whose radio a device talks over: itself, or for a part,
   * like one socket of a power strip, the device it is part of.
   */
  const radioOf = (id: string): string => {
    const seen = new Set<string>();
    let current = id;
    while (!saysSomething(current) && !seen.has(current)) {
      seen.add(current);
      const partOf = rows.get(current)?.part_of;
      if (!partOf) {
        return id;
      }
      current = drawnOf(partOf) ?? partOf;
    }
    return saysSomething(current) ? current : id;
  };

  // Where a network ends at Home Assistant: a coordinator, a controller.
  // Only there does a device behind it talk over the same network: a
  // bridge with a Wi-Fi uplink keeps its own network behind it.
  const homeEnds = new Set(
    links
      .filter((link) => link.to_home)
      .map((link) => drawnOf(link.to))
      .filter((id) => id !== undefined),
  );

  const devices = new Map<string, ConnectedDevice>();
  for (const device of drawn) {
    const row = rows.get(device.id);
    const radio = radioOf(device.id);
    const protocol = protocolOf(radio);
    const ways = ownWays.get(radio) ?? [];
    // A try that did not get there counts, unless the same node of the
    // same network got there after all. Of a twin's other half, it is a
    // way in of its own.
    const arrived = new Set(
      ways.map((link) => nodeKey(link.entry_id, link.from_node)),
    );
    const tried = (tries.get(radio) ?? []).filter(
      (link) => !arrived.has(nodeKey(link.entry_id, link.from_node)),
    );
    // A signal of a node with a route says no more than the route. Of a
    // twin's other half, it is a way in of its own.
    const alone = (signalsOf.get(radio) ?? []).filter(
      (signal) => !arrived.has(nodeKey(signal.entry_id, signal.node)),
    );
    const readings = [...ways, ...tried, ...alone];

    let strength: XrayLinkStrength | undefined;
    let measured: XrayMeasured | undefined;
    // A try that did not get there is none, whatever its hops say: most
    // of them do not say where it broke.
    if (tried.length > 0) {
      strength = "none";
      measured = oldestOf(ways.length === 0 ? tried : readings);
    } else if (readings.length > 0) {
      strength = wayInStrength(readings.map((reading) => reading.strength));
      measured = oldestOf(readings);
    }

    let way: Way = protocol ?? "unread";
    let hub: string | undefined;
    const hubRow = hubOf.get(device.id);
    if (protocol === undefined && hubRow) {
      const hubId = drawnOf(hubRow) ?? hubRow;
      const hubProtocol = homeEnds.has(hubId) ? protocolOf(hubId) : undefined;
      if (hubProtocol) {
        // Its hub is where a network I read ends, which says nothing of it.
        way = hubProtocol;
      } else if (hubId !== device.id) {
        way = "hub";
        hub = hubId;
      }
    }

    devices.set(device.id, {
      id: device.id,
      name: device.name,
      kind: row?.kind ?? "device",
      domain: row?.domain ?? null,
      device_class: row?.device_class ?? null,
      way,
      radio: radio === device.id ? undefined : radio,
      hub,
      passesOn: passesOn.has(device.id),
      strength,
      measured,
      tried: tried.length > 0,
      sleeps: sleepers.has(radio),
      says: saysOf(alone),
      // Only by the network it is drawn on, as the whole home counts it: a
      // Bluetooth number says nothing of how well Zigbee hears it.
      heard: readings.some(
        (reading) =>
          reading.protocol === way &&
          (!("status" in reading) || reading.status == null),
      ),
    });
  }

  // The backbone: the way in of every device that passes others on, as one
  // line per hop. A hop many routes cross gets the weakest reading of it.
  // Bluetooth has no backbone: a proxy hears, it passes nothing on to
  // another proxy.
  //
  // A hop may end at a node Home Assistant has no device for, like a Thread
  // border router: that node gets a place of its own, so the line has an
  // end. A hop between two such nodes stays out: the whole home draws the
  // ways in of what it draws.
  const hops = new Map<string, Backbone>();
  const nodes = new Map<string, ConnectionNode>();
  for (const link of links) {
    const from = drawnOf(link.from);
    const to = drawnOf(link.to);
    if (
      !link.uses ||
      link.protocol === "bluetooth" ||
      from === undefined ||
      from === to ||
      !passesOnIn.has(JSON.stringify([link.protocol, from])) ||
      // A device Home Assistant has, but the picture does not draw, like a
      // service: not a node without a device, and no end here.
      (to === undefined && link.to !== null)
    ) {
      continue;
    }

    let node: string | undefined;
    if (to === undefined) {
      node = nodeKey(link.entry_id, link.to_node);
      nodes.set(node, {
        key: node,
        protocol: link.protocol as Protocol,
        name: link.to_name ?? link.to_node,
        home: (nodes.get(node)?.home ?? false) || link.to_home,
      });
    }

    const key = JSON.stringify([link.protocol, from, to ?? node]);
    const known = hops.get(key);
    hops.set(key, {
      key,
      protocol: link.protocol as Protocol,
      from,
      to,
      ...(node === undefined ? {} : { node }),
      strength: known ? weaker(known.strength, link.strength) : link.strength,
      probably: (known?.probably ?? true) && link.known_from === "hearing",
    });
  }

  const protocols: ProtocolSummary[] = [];
  // The oldest reading of each network that says when. A reading that never
  // does, like a box's own word, has no age to give: it is left out, not
  // counted as the oldest, and does not hide the dated ones beside it.
  const datedOldest = new Map<Protocol, XrayMeasured>();
  for (const protocol of PROTOCOLS) {
    const talking = [...devices.values()].filter(
      (device) => device.way === protocol,
    );
    const sources = answer.sources.filter(
      (source) => source.protocol === protocol,
    );
    if (talking.length === 0 && sources.length === 0) {
      continue;
    }
    const readings = [
      ...links.filter((link) => link.protocol === protocol && carries(link)),
      ...signals.filter((signal) => signal.protocol === protocol),
    ];
    const dated = oldestOf(
      readings.filter((reading) => reading.measured.at !== null),
    );
    if (dated !== undefined) {
      datedOldest.set(protocol, dated);
    }
    const bySource = new Map<string, (typeof readings)[number][]>();
    for (const reading of readings) {
      const own = bySource.get(reading.entry_id);
      if (own === undefined) {
        bySource.set(reading.entry_id, [reading]);
      } else {
        own.push(reading);
      }
    }
    const ages = [...bySource.values()].map((own) => ({
      measured: oldestOf(own)!,
      devices: [
        ...new Set(
          own
            .flatMap((reading) =>
              "device" in reading
                ? [reading.device]
                : [reading.from, reading.to],
            )
            .map((id) => drawnOf(id))
            .filter((id) => id !== undefined),
        ),
      ],
    }));
    protocols.push({
      protocol,
      devices: talking.length,
      weak: talking.filter((device) => isWeak(device.strength)).length,
      rated: talking.filter((device) => device.strength != null).length,
      measured: oldestOf(readings),
      ages,
      problems: sources.filter((source) => source.problem !== null),
      // Bluetooth only says which scanner hears a device: no way to draw.
      routes:
        protocol !== "bluetooth" &&
        links.some((link) => link.protocol === protocol && carries(link)),
      // A link carries how well too: Bluetooth's are how a scanner hears a
      // device. Only a bridge's word on a signal says nothing of how well.
      heard: readings.some(
        (reading) => !("status" in reading) || reading.status === null,
      ),
    });
  }

  const listenOnly = [
    ...new Set(
      answer.sources
        .flatMap((source) => source.listen_only)
        .map((id) => drawnOf(id))
        .filter((id) => id !== undefined),
    ),
  ];

  // An RTS blind hangs on its box too, but nothing about it is hidden:
  // it only listens. Its own card says so, so it is not counted twice.
  const listening = new Set(listenOnly);
  const behind = new Map<string, number>();
  for (const device of devices.values()) {
    if (device.way === "hub" && device.hub && !listening.has(device.id)) {
      behind.set(device.hub, (behind.get(device.hub) ?? 0) + 1);
    }
  }
  const hidden = [...behind]
    .map(([id, count]) => ({ id, name: nameOf(id), devices: count }))
    .sort((one, other) => one.name.localeCompare(other.name));

  const nothing = links.length === 0 && signals.length === 0;

  // A box that cannot reach one device still says how well for the others:
  // it is no bridge that only says whether.
  const reachedBy = new Map<string, Set<string>>();
  for (const signal of signals) {
    const device = drawnOf(signal.device);
    if (
      signal.status != null &&
      !isBox(signal.source) &&
      device !== undefined
    ) {
      reachedBy.set(
        signal.entry_id,
        (reachedBy.get(signal.entry_id) ?? new Set()).add(device),
      );
    }
  }
  const reachOnly = [...reachedBy]
    .map(([entry, drawnDevices]) => ({
      entry_id: entry,
      title: titleOf(entry),
      devices: [...drawnDevices],
    }))
    .sort((one, other) => one.title.localeCompare(other.title));

  let oldest: Connections["oldest"];
  for (const [protocol, measured] of datedOldest) {
    if (oldest === undefined || olderFirst(measured, oldest.measured) < 0) {
      oldest = { protocol, measured };
    }
  }
  // At least, when any network only says at least: that one may be older.
  if (
    oldest !== undefined &&
    [...datedOldest.values()].some((measured) => measured.exact === false)
  ) {
    oldest = { ...oldest, measured: { ...oldest.measured, exact: false } };
  }

  return {
    devices,
    backbones: [...hops.values()],
    nodes: [...nodes.values()],
    protocols,
    hidden,
    reachOnly,
    listenOnly,
    weak: weakWays(links, signals, drawnOf, nameOf, areas, titleOf),
    oldest,
    nothing,
  };
};

/** The name of the nearer end of a hop: its device, the network's own, or its address. */
const toName = (
  link: XrayRealLink,
  drawnOf: (id: string | null) => string | undefined,
  nameOf: (id: string) => string,
): string | undefined => {
  const to = drawnOf(link.to);
  if (to !== undefined) {
    return nameOf(to);
  }
  return link.to_name ?? undefined;
};

/**
 * The weak ways in, weakest first. A weak hop once, for the device whose
 * hop it is; a try that did not get there for the device it was for; and
 * a signal that arrived weak, for a network that says no more.
 */
const weakWays = (
  links: XrayRealLink[],
  signals: XraySignal[],
  drawnOf: (id: string | null) => string | undefined,
  nameOf: (id: string) => string,
  areas: Map<string, DrawnArea>,
  titleOf: (entry: string) => string,
): WeakWay[] => {
  const ways: WeakWay[] = [];
  // Weakest first: a try that did not get there, then none, then weak.
  const rankOf = new Map<WeakWay, number>();
  const push = (way: WeakWay, rank: number) => {
    ways.push(way);
    rankOf.set(way, rank);
  };

  // The devices whose last message did not get there, and where it broke
  // when a hop says so.
  // Not of a device whose message got through on a later try: Z-Wave
  // keeps the try that broke next to the route that arrived.
  const deviceOfNode = deviceOfNodes(links);
  const ownerOf = (link: XrayRealLink) =>
    drawnOf(
      link.route_for == null
        ? link.from
        : (deviceOfNode.get(nodeKey(link.entry_id, link.route_for)) ?? null),
    );
  // By network and node, not by device: a twin's other half that got
  // there says nothing of this one.
  const ownerNodeOf = (link: XrayRealLink) =>
    nodeKey(link.entry_id, link.route_for ?? link.from_node);
  const arrived = new Set(
    links.filter((link) => link.uses).map((link) => ownerNodeOf(link)),
  );
  const triedOf = new Map<string, XrayRealLink[]>();
  const brokeAt = new Map<string, string | undefined>();
  for (const link of links) {
    if (link.known_from !== "tried") {
      continue;
    }
    const owner = ownerOf(link);
    if (owner === undefined || arrived.has(ownerNodeOf(link))) {
      continue;
    }
    triedOf.set(owner, [...(triedOf.get(owner) ?? []), link]);
    const at =
      link.strength === "none"
        ? (toName(link, drawnOf, nameOf) ?? link.to_node)
        : undefined;
    brokeAt.set(owner, brokeAt.get(owner) ?? at);
  }

  for (const link of weakest(links)) {
    if (link.known_from === "tried") {
      continue;
    }
    let from = drawnOf(link.from);
    let via: string | undefined;
    const leaning = [
      ...new Set(
        (link.behind ?? [])
          .map((id) => drawnOf(id))
          .filter((id) => id !== undefined),
      ),
    ];
    if (from === undefined) {
      // A node without a device, like a repeater Home Assistant does not
      // know: the row goes to the first device whose way goes over it.
      from = leaning[0];
      if (from === undefined) {
        continue;
      }
      via = link.from_name ?? link.from_node;
    }
    const key = pairOf(link);
    push(
      {
        key,
        protocol: link.protocol as Protocol,
        device: { id: from, name: nameOf(from) },
        area: areas.get(from)?.name,
        to: toName(link, drawnOf, nameOf),
        toHome: link.to_home,
        via,
        leaning,
        strength: link.strength,
        measured: link.measured,
        kind: "link",
        brokeAt: undefined,
      },
      RANK[link.strength ?? "weak"] ?? 1,
    );
  }

  for (const [device, at] of brokeAt) {
    const tried = triedOf.get(device)!;
    const measured = oldestOf(tried) ?? UNKNOWN_WHEN;
    push(
      {
        key: `tried:${device}`,
        protocol: tried[0]!.protocol as Protocol,
        device: { id: device, name: nameOf(device) },
        area: areas.get(device)?.name,
        to: undefined,
        toHome: false,
        strength: "none",
        measured,
        kind: "tried",
        brokeAt: at,
      },
      -1,
    );
  }

  // Weakest first, by the number too, as the tool for AI agents does.
  const weakSignals = signals
    .filter((signal) => isWeak(signal.strength))
    .sort(
      (one, other) =>
        (RANK[one.strength ?? "weak"] ?? 1) -
          (RANK[other.strength ?? "weak"] ?? 1) ||
        (one.value ?? 0) - (other.value ?? 0) ||
        one.node.localeCompare(other.node),
    );
  // A signal of a node with its own route says no more than the route:
  // the same rule as the strength of a device. A hop of another node's
  // route is not its own, and a node is only the same in the same network.
  // A twin's other half is a way in of its own, also when the device
  // already has a row.
  const routed = new Set(
    links
      .filter(
        (link) =>
          link.uses &&
          (link.route_for == null || link.route_for === link.from_node),
      )
      .map((link) => nodeKey(link.entry_id, link.from_node)),
  );
  for (const signal of weakSignals) {
    const device = drawnOf(signal.device);
    if (
      device === undefined ||
      routed.has(nodeKey(signal.entry_id, signal.node))
    ) {
      continue;
    }
    push(
      {
        key: `signal:${signal.entry_id}:${signal.node}`,
        protocol: signal.protocol as Protocol,
        device: { id: device, name: nameOf(device) },
        area: areas.get(device)?.name,
        // A network that says a word says who reaches it: the bridge. A box
        // says how the signal between it and the device is: the box.
        to:
          signal.status != null || isBoxSignal(signal)
            ? titleOf(signal.entry_id)
            : undefined,
        toHome: false,
        strength: signal.strength,
        measured: signal.measured,
        kind: "signal",
        brokeAt: undefined,
        ...(signal.status != null && { status: signal.status }),
        ...(isBoxSignal(signal) && { box: true }),
      },
      RANK[signal.strength ?? "weak"] ?? 1,
    );
  }

  // In each rank, the order they came in: a stable sort keeps it.
  return ways.sort((one, other) => rankOf.get(one)! - rankOf.get(other)!);
};

const nodeKey = (entry: string, node: string) => JSON.stringify([entry, node]);

/**
 * The device each node starts its hops at, per network: the device a hop
 * of a route by source belongs to. Once, not per hop: a big Z-Wave network
 * with many tries would ask it for every one of them.
 */
const deviceOfNodes = (links: XrayRealLink[]): Map<string, string | null> => {
  const devices = new Map<string, string | null>();
  for (const link of links) {
    const key = nodeKey(link.entry_id, link.from_node);
    if (!devices.has(key)) {
      devices.set(key, link.from);
    }
  }
  return devices;
};
