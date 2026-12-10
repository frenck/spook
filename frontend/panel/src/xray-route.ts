/**
 * The way home, as measured: the route a device's network says it takes,
 * read from the answer of `spook/xray/focus`. Next to the walk, which is
 * how Home Assistant's registry hangs it together. Both are true.
 *
 * The route goes hop by hop from the device toward Home Assistant. Each hop
 * says how strong it is in words, how the network knows it, and how old
 * that is. What nobody measured is never drawn as fine, and a route worked
 * out from who hears whom is never drawn as one the device's own table
 * names.
 *
 * Plain functions of what they get, like the rest of X-ray.
 */
import type {
  XrayFocus,
  XrayLinkSource,
  XrayLinkStrength,
  XrayMeasured,
  XrayRealLink,
} from "@spook/shared/websocket/xray-focus";
import type {
  XraySignal,
  XraySignalStatus,
} from "@spook/shared/websocket/xray-links";
import { stopOf, type FocusStop } from "./xray-focus";

/** A node on the route: a device, or only an address in its network. */
export interface RouteNode {
  /** The address in its own network: unique only there. */
  address: string;
  /** The device, as a stop, or undefined for a node without one. */
  stop: FocusStop | undefined;
  /** Its name: the device's, the network's own, or the address. */
  name: string;
}

/** One hop: `from` hands it on to `to`, the end nearer Home Assistant. */
export interface RouteHop {
  from: RouteNode;
  to: RouteNode;
  /** The network of the hop, like `wired` for a cable. */
  protocol: string;
  /** The integration that told it, like `unifi`. */
  source: string;
  strength: XrayLinkStrength;
  /** Worked out from who hears whom: the likely way, not a sure one. */
  probably: boolean;
  /** Tried, and the message did not arrive by it: never the way in use. */
  tried: boolean;
  /** `to` is Home Assistant's own radio. */
  toHome: boolean;
  measured: XrayMeasured;
}

/**
 * What the page can say of the route.
 *
 * - `not_read`: X-ray reads no network of this device. Nothing to say.
 * - `unknown`: a network was read, and it says nothing of the way.
 * - `short`: a way, but it stops before Home Assistant.
 * - `home`: the way, all the way to Home Assistant.
 * - `tried`: no way that works. The way the last message was tried, and
 *   it did not get there.
 * - `reach`: no route, but a bridge says whether it reaches it.
 * - `between`: no route: its box says how the signal between them is,
 *   and nothing of the way.
 * - `listen_only`: it only listens, like an RTS blind. Nothing to hear.
 */
export type RouteState =
  | "not_read"
  | "unknown"
  | "short"
  | "home"
  | "tried"
  /** No route, but a bridge says whether it reaches it, like Hue's. */
  | "reach"
  | "between"
  | "listen_only";

export interface RouteRead {
  state: RouteState;
  /** From the device toward Home Assistant. */
  hops: RouteHop[];
  /** The networks that could not be read, with why. */
  problems: XrayLinkSource[];
  /** How old the route is: as old as its oldest hop. */
  measured: XrayMeasured;
  /** The integration that knows the route, the way people know it. */
  integration: string | undefined;
  /** How many hops are weak, and how many did not get there. */
  weak: number;
  none: number;
  /** For `reach`: the bridge's word, and the bridge. */
  /**
   * What a bridge says of it, and whether that is only the last it said:
   * nobody knows when, like while a Hue Bridge's event stream is down.
   */
  reach?: { status: XraySignalStatus; by: string; last: boolean };
  /** For `between`: how strong the signal is, and the box. */
  between?: { strength: XrayLinkStrength; by: string };
}

/**
 * Integrations whose box says how well each of its devices comes across,
 * like an Overkiz box. The box measures: Home Assistant hears none of it.
 * Who hears whom it does not say, so the signal is between the two.
 */
const BOX_SOURCES = new Set(["overkiz"]);

/** Whether an integration is such a box. */
export const isBox = (source: string): boolean => BOX_SOURCES.has(source);

/** Whether a signal is a box's word on the signal between it and a device. */
export const isBoxSignal = (signal: XraySignal): boolean =>
  signal.status == null && isBox(signal.source);

/** Measured, but nobody knows when. */
export const UNKNOWN_WHEN: XrayMeasured = { at: null, exact: false };

/**
 * The older of two: what rests on both is as old as that one. One nobody
 * knows the age of makes the answer unknown too. Exact only when both are:
 * one measured at some moment or before may be older than it says. The
 * same rule as `older` in `xray_links/link.py`: the page and the tools
 * give one route one age.
 */
export const older = (
  first: XrayMeasured,
  second: XrayMeasured,
): XrayMeasured => {
  if (first.at === null || second.at === null) {
    return UNKNOWN_WHEN;
  }
  const firstAt = Date.parse(first.at);
  const secondAt = Date.parse(second.at);
  if (Number.isNaN(firstAt) || Number.isNaN(secondAt)) {
    return UNKNOWN_WHEN;
  }
  return {
    at: firstAt <= secondAt ? first.at : second.at,
    exact: first.exact && second.exact,
  };
};

/**
 * A node by its device, or its address. The picked device is the stop the
 * walk already drew; any other device that the answer names gets its own.
 */
const nodeOf = (
  focus: XrayFocus,
  picked: FocusStop | undefined,
  device: string | null,
  address: string,
  name: string | null | undefined,
): RouteNode => {
  if (device !== null && picked && device === picked.id) {
    return { address, stop: picked, name: picked.name };
  }
  const row = device === null ? undefined : focus.others[device];
  if (row) {
    return { address, stop: stopOf(row, []), name: row.name };
  }
  return { address, stop: undefined, name: name || address };
};

/**
 * The integration that knows the route, by the name Home Assistant gives
 * it: of a device on the route that came from it, else the title of its
 * network's entry. Of a broker, the network's own name: its devices are of
 * MQTT, while the route is what Zigbee2MQTT knows.
 */
const integrationOf = (
  focus: XrayFocus,
  link: XrayRealLink,
): string | undefined => {
  const network = focus.route_sources.find(
    (source) => source.entry_id === link.entry_id,
  );
  if (link.source === "mqtt" && network) {
    return network.title;
  }

  const rows = [focus.device, ...Object.values(focus.others)];
  const row = rows.find((each) => each?.integration === link.source);
  if (row?.integration_name) {
    return row.integration_name;
  }
  return network?.title ?? row?.integration ?? link.source;
};

/** What the page shows of the route of a focus. */
export const readRoute = (
  focus: XrayFocus,
  picked: FocusStop | undefined,
): RouteRead => {
  // A way that arrived is the newer word: the way tried only without one.
  const tried = focus.route.length === 0 && focus.route_tried.length > 0;
  const route = tried ? focus.route_tried : focus.route;
  const sources = focus.route_sources;
  const problems = sources.filter((source) => source.problem !== null);

  const hops = route.map((link): RouteHop => ({
    from: nodeOf(focus, picked, link.from, link.from_node, link.from_name),
    to: nodeOf(focus, picked, link.to, link.to_node, link.to_name),
    protocol: link.protocol,
    source: link.source,
    strength: link.strength,
    probably: link.known_from === "hearing",
    tried,
    toHome: link.to_home,
    measured: link.measured,
  }));

  // A bridge that says a word, not a way: what it says, and its name.
  const said = (focus.signals ?? []).find((signal) => signal.status != null);
  // A box that says how the signal between it and the device is.
  const box = (focus.signals ?? []).find(isBoxSignal);
  const titleOf = (entry: string, fallback: string) =>
    sources.find((source) => source.entry_id === entry)?.title ?? fallback;
  let state: RouteState;
  if (tried) {
    state = "tried";
  } else if (hops.length > 0) {
    state = focus.route_known ? "home" : "short";
  } else if (said?.status) {
    state = "reach";
  } else if (box) {
    state = "between";
  } else if (focus.listen_only) {
    state = "listen_only";
  } else {
    state = sources.length > 0 ? "unknown" : "not_read";
  }

  const first = route[0];
  return {
    state,
    hops,
    problems,
    measured:
      hops.length === 0
        ? UNKNOWN_WHEN
        : hops
            .map((hop) => hop.measured)
            .reduce((oldest, each) => older(oldest, each)),
    integration: first ? integrationOf(focus, first) : undefined,
    weak: hops.filter((hop) => hop.strength === "weak").length,
    none: hops.filter((hop) => hop.strength === "none").length,
    ...(state === "reach" &&
      said?.status && {
        reach: {
          status: said.status,
          by: titleOf(said.entry_id, said.source),
          // A box never says when, so that says nothing of hearing it now.
          last: said.measured.at === null && !isBox(said.source),
        },
      }),
    ...(state === "between" &&
      box && {
        between: {
          strength: box.strength,
          by: titleOf(box.entry_id, box.source),
        },
      }),
  };
};

/**
 * How far off a clock may be before a moment in the future is no longer
 * "now". A coordinator a minute ahead is normal; an hour ahead is a wrong
 * clock.
 */
const CLOCK_SKEW = 5 * 60 * 1000;

/**
 * Before this, a moment is a clock that was never set: the Unix epoch, or
 * the Zigbee one of 2000. No network X-ray reads is that old.
 */
const NEVER_SET = Date.UTC(2010, 0, 1);

/**
 * When it was measured, or null when that cannot be believed: in the
 * future beyond a clock's skew, or from a clock that was never set. Then
 * nobody knows when, and the page says so.
 */
export const believableAt = (
  measured: XrayMeasured,
  now: Date,
): string | null => {
  if (measured.at === null) {
    return null;
  }
  const at = Date.parse(measured.at);
  if (Number.isNaN(at) || at < NEVER_SET || at > now.getTime() + CLOCK_SKEW) {
    return null;
  }
  return measured.at;
};

/** What a device is on a router's way, by the hops on either side of it. */
export type RouteRole = "access_point" | "switch";

/**
 * What the node at `index` of a way is, from the device (0) toward Home
 * Assistant: the end of a Wi-Fi hop is an access point, a node between two
 * cable hops a switch. By the way it is on, never by its name or its
 * entities. Undefined for the device itself, for a mesh of radios, for the
 * end of a Mikrotik Wi-Fi hop (the router, or an access point it manages
 * with CAPsMAN: the link ends at the router either way), and for
 * the last end of a cable: a router's reader ends a way there at the
 * gateway, but also at a switch that tells no uplink.
 */
export const routeRole = (
  hops: readonly { protocol: string; source?: string }[],
  index: number,
): RouteRole | undefined => {
  const into = hops[index - 1];
  if (index === 0 || into === undefined) {
    return undefined;
  }

  if (into.protocol === "wifi") {
    return into.source === "mikrotik" ? undefined : "access_point";
  }
  if (into.protocol !== "wired") {
    return undefined;
  }

  return hops[index]?.protocol === "wired" ? "switch" : undefined;
};

/**
 * Whether a measured way has something between the device and Home
 * Assistant: two hops or more, or one that ends short of it, like a laptop
 * on a FRITZ! nobody knows the way on from. Never a way only tried: that
 * is no way in use.
 */
export const somethingBetween = (route: RouteRead | undefined): boolean =>
  route !== undefined &&
  route.state !== "tried" &&
  (route.hops.length > 1 ||
    (route.hops.length === 1 && route.state !== "home"));
