/**
 * The Connections lens on the whole home: how each device reaches Home
 * Assistant, as the panel draws it. Worked out by the backend,
 * `spook/xray/connections`, and read into these types by
 * `xray-connections-answer.ts`.
 *
 * Per device: the network it talks over, whether it passes others on, how
 * strong its own way in is, and whether it sleeps. Per network: how many
 * devices, how many weak, and how old the oldest reading is. And every
 * line: each device's own hop in, or the line to its hub.
 *
 * Only what the networks say. A device nothing is known of is not drawn
 * as fine, and a way worked out from who hears whom is never drawn as one
 * a routing table names.
 */
import type {
  XrayLinkSource,
  XrayLinkStrength,
  XrayMeasured,
} from "@spook/shared/websocket/xray-focus";
import type { XraySignalStatus } from "@spook/shared/websocket/xray-links";
import type { XrayDevice } from "@spook/shared/websocket/xray-overview";

/** The networks, the way X-ray names them, in the order it shows them. */
export const PROTOCOLS = [
  "zigbee",
  "zwave",
  "thread",
  "bluetooth",
  "io_homecontrol",
  "wifi",
  "wired",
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
  /** The icon somebody gave it in Home Assistant: for its icon. */
  icon: string | null;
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
  /**
   * For an access point, switch or router: how many clients on it Home
   * Assistant has no device for. Only a count, never who.
   */
  others?: number;
  /** It passes others on over Wi-Fi or a cable: see `passesOnRouter`. */
  routerRelay?: boolean;
  /** How its integration works: over the cloud, or locally. */
  reachedOver?: "cloud" | "local";
  /** Something says it has an address on your network. */
  onNetwork?: boolean;
}

/**
 * A line of the whole home: a hop a device takes on its way in, or the line
 * to the hub Home Assistant registers it behind, when no network names a
 * hop of it.
 */
export interface HomeLine {
  key: string;
  /** Its network: `hub` for a hub whose own network nobody reads. */
  protocol: Protocol | "hub";
  /** A drawn device. */
  from: string;
  /**
   * The drawn device nearer Home Assistant. Undefined when that is a node
   * without a device, like a Thread border router: then `node` is its key.
   */
  to: string | undefined;
  node?: string;
  /**
   * How strong. Unknown on a line to a hub, unless something says so of
   * all of the way: its box, or a weak reading on the device.
   */
  strength: XrayLinkStrength;
  /** Its strength is a bridge's word on the device, not a reading. */
  strengthByWord: boolean;
  /** Worked out from who hears whom: the likely way, not a sure one. */
  probably: boolean;
  /** To its hub: the hops in between are not known. */
  throughHub: boolean;
  /**
   * On a line to a hub, the network's own word on whether it reaches the
   * device: a bridge's, or `unreachable` for a message that was tried and
   * did not arrive. Undefined when nobody says.
   */
  status: XraySignalStatus | undefined;
  /** Who says a line to a hub does not reach its device: see `unreachableBy`. */
  unreachableBy: UnreachableBy;
  /**
   * Its status is the bridge's last word, from before Home Assistant lost
   * it: like a Hue Bridge whose stream dropped. Since when, nobody knows.
   */
  statusLast: boolean;
  /** A hop of the backbone: the device it starts at passes others on. */
  backbone: boolean;
}

/**
 * Who says a line to a hub does not reach its device: its bridge, or a
 * message that was tried and did not arrive, as the backend says it.
 * Undefined when the line is not unreachable, or folded devices say it
 * in different ways.
 */
export type UnreachableBy = "bridge" | "tried" | undefined;

/**
 * A node a network knows that Home Assistant has no device for, like a
 * Thread border router: the end of a line, with no room.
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
  /** On the whole home, every line. A floor or room has its own. */
  lines: HomeLine[];
  /** The nodes without a device a line ends at. */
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

/** Whether a word means messages may not get through. */
export const isWeak = (strength: XrayLinkStrength | undefined): boolean =>
  strength === "weak" || strength === "none";

/**
 * Whether a node belongs with one network: its own, or one of a line that
 * ends at it. A FRITZ! with a repeater on its Wi-Fi and an access point on
 * its cable goes under Wi-Fi, and is still where the cable line ends.
 */
export const nodeOn = (
  node: ConnectionNode,
  lines: readonly HomeLine[],
  protocol: Protocol,
): boolean =>
  node.protocol === protocol ||
  lines.some((line) => line.node === node.key && line.protocol === protocol);
