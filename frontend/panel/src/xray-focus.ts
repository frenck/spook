/**
 * X-ray's focus on one thing: what its page draws, read from the answer of
 * `spook/xray/focus`.
 *
 * The walk is the way home up to the hub the device talks to: the picked
 * thing first, the hub last, one card per room on the way. A `same_thing`
 * step is where the chain changes network, like a Hue Bridge that the
 * router sees too. What comes after it is not part of the walk: it is how
 * the hub itself reaches the network, and it goes in one card of its own,
 * so a walk never grows five cards long. Twins are drawn once: the twin a
 * `same_thing` step lands on is the hub again, seen by another integration.
 *
 * Plain functions of what they get, like the rest of X-ray.
 */
import type { XrayLinkKind } from "@spook/shared/websocket/xray-area";
import type {
  XrayFocus,
  XrayFocusArea,
  XrayFocusDevice,
  XrayFocusFloor,
  XrayFocusOther,
  XrayUnavailableSince,
} from "@spook/shared/websocket/xray-focus";
import type {
  XrayDevice,
  XrayOverview,
} from "@spook/shared/websocket/xray-overview";
import { markOf, withTwins, type Mark } from "./xray";

/** A device on the page: on the walk, behind it, or a part of it. */
export interface FocusStop {
  id: string;
  name: string;
  /** The row, with its twins in it for the picked device. */
  device: XrayDevice;
  mark: Mark;
  /** Its area, null for no room. */
  area: string | null;
  /** In the room of its twin, without one of its own. */
  inherited: boolean;
  /** In the room of the device it is a part of, without one of its own. */
  fromWhole: boolean;
  unavailableSince: XrayUnavailableSince | null;
  /**
   * How the stop before it hangs on this one: connects through it, or is
   * part of it. Undefined for the first stop.
   */
  via: Exclude<XrayLinkKind, "same_thing"> | undefined;
  /** The integration the stop before reaches this one over, if it says. */
  over: string | null;
  /** How many things connect through it, twins once, by the overview. */
  behind: number;
}

/** A room on the walk, and the stops in it. Consecutive stops share one. */
export interface FocusCard {
  area: string | null;
  stops: FocusStop[];
}

/** Where the way goes on after the hub, over another network. */
export interface FocusBeyond {
  /** The hub as the other integration sees it. */
  twin: XrayFocusOther;
  /** The stops after it, toward home. */
  stops: FocusStop[];
}

/** The devices that connect through it, in one room. */
export interface FocusBehind {
  area: XrayFocusArea | null;
  floor: XrayFocusFloor | null;
  devices: FocusStop[];
}

export interface FocusRead {
  /** The device, null for an entity without one. */
  picked: FocusStop | undefined;
  /** The other devices that are the same thing as the picked one. */
  twins: XrayFocusOther[];
  /** The picked card first, the hub's card last. */
  walk: FocusCard[];
  /** The stops of the walk in order, the picked one first. */
  stops: FocusStop[];
  /** The hub the device talks to: the last stop, when there is a way. */
  hub: FocusStop | undefined;
  beyond: FocusBeyond | undefined;
  behind: FocusBehind[];
  /** How many things connect through it, twins once. */
  behindCount: number;
  /**
   * The hub on the way that is probably why the picked device is not
   * reachable: not reachable itself, and nothing behind it is either.
   */
  cause: FocusStop | undefined;
  /** What connects through it and is not reachable either. */
  cutOff: FocusStop[];
  parts: FocusStop[];
}

/**
 * What connects through each hub, by the overview. Every row, twins too: a
 * twin that still reports says the hub works. Counted per physical thing,
 * so twins count once, the way the whole home counts them.
 */
const behindByHub = (overview: XrayOverview | undefined) => {
  const behind = new Map<string, XrayDevice[]>();
  for (const device of overview?.devices ?? []) {
    if (device.hub === null) {
      continue;
    }
    const rows = behind.get(device.hub) ?? [];
    rows.push(device);
    behind.set(device.hub, rows);
  }
  return behind;
};

/**
 * Everything behind the given devices, all the way down: what connects
 * through them, what connects through that, and so on. Each device once,
 * also when the registry has a loop.
 */
export const devicesBehind = (
  overview: XrayOverview,
  ids: Iterable<string>,
): XrayDevice[] => {
  const hubs = behindByHub(overview);
  const seen = new Set(ids);
  const waiting = [...seen];
  const found: XrayDevice[] = [];
  for (let hub = waiting.pop(); hub !== undefined; hub = waiting.pop()) {
    for (const row of hubs.get(hub) ?? []) {
      if (seen.has(row.id)) {
        continue;
      }
      seen.add(row.id);
      found.push(row);
      waiting.push(row.id);
    }
  }
  return found;
};

/** How many physical things the rows are: twins once. */
const thingsIn = (rows: readonly XrayDevice[]): number =>
  new Set(rows.map((row) => row.twin_of ?? row.id)).size;

/** When the last of the twins that are not reachable went, if known. */
const lastGone = (
  twins: readonly XrayFocusOther[],
): XrayUnavailableSince | null => {
  let last: XrayUnavailableSince | null = null;
  for (const twin of twins) {
    if (twin.state !== "unavailable") {
      continue;
    }
    const since = twin.unavailable_since;
    if (since?.at == null) {
      return null;
    }
    if (last === null || Date.parse(since.at) > Date.parse(last.at!)) {
      last = since;
    }
  }
  return last;
};

export const stopOf = (
  row: XrayFocusOther | XrayFocusDevice,
  twins: readonly XrayFocusOther[],
  link?: { via: FocusStop["via"]; over: string | null },
  behind = 0,
): FocusStop => {
  const device = withTwins(row, twins);
  // A switched off device that is not reachable through its twins: it went
  // when the last of them went. A twin nobody knows the moment of could be
  // that one, so then nobody knows.
  const unavailableSince =
    row.state === "unavailable" ? row.unavailable_since : lastGone(twins);
  return {
    id: row.id,
    name: row.name,
    device,
    mark: markOf(device),
    area: row.area,
    inherited: row.area_inherited,
    fromWhole: row.area_from_whole,
    unavailableSince,
    via: link?.via,
    over: link?.over ?? null,
    behind,
  };
};

/** Consecutive stops in the same room go on one card. */
const cardsOf = (stops: readonly FocusStop[]): FocusCard[] => {
  const cards: FocusCard[] = [];
  for (const stop of stops) {
    const last = cards[cards.length - 1];
    if (last && last.area === stop.area) {
      last.stops.push(stop);
    } else {
      cards.push({ area: stop.area, stops: [stop] });
    }
  }
  return cards;
};

/** The others by ID, skipping one the answer does not name. */
const othersOf = (focus: XrayFocus, ids: readonly string[]) =>
  ids.flatMap((id) => {
    const other = focus.others[id];
    return other ? [other] : [];
  });

/**
 * What the page shows of a focus. The overview, when there is one, counts
 * what connects through each hub on the way: the focus names those only
 * for the picked device.
 */
export const readFocus = (
  focus: XrayFocus,
  overview?: XrayOverview,
): FocusRead => {
  const device = focus.device;
  if (!device) {
    return {
      picked: undefined,
      twins: [],
      walk: [],
      stops: [],
      hub: undefined,
      beyond: undefined,
      behind: [],
      behindCount: 0,
      cause: undefined,
      cutOff: [],
      parts: [],
    };
  }

  const hubs = behindByHub(overview);
  const countBehind = (id: string) => thingsIn(hubs.get(id) ?? []);
  const twins = othersOf(focus, device.same_as);
  const picked = stopOf(device, twins, undefined, countBehind(device.id));

  // Up to the first change of network: that is the walk.
  const stops = [picked];
  let index = 0;
  for (; index < focus.way_home.length; index++) {
    const step = focus.way_home[index]!;
    const other = focus.others[step.to];
    if (step.kind === "same_thing" || !other) {
      break;
    }
    const from = stops[stops.length - 1]!;
    stops.push(
      stopOf(
        other,
        [],
        {
          via: step.kind,
          over: from.device.integration_name ?? from.device.integration,
        },
        countBehind(other.id),
      ),
    );
  }

  // The rest goes on over another network. A twin there is drawn once: as
  // the twin the way changes network at, or skipped further on.
  let beyond: FocusBeyond | undefined;
  const change = focus.way_home[index];
  const twin = change ? focus.others[change.to] : undefined;
  if (change && twin) {
    const further: FocusStop[] = [];
    let from: XrayDevice = twin;
    for (const step of focus.way_home.slice(index + 1)) {
      const other = focus.others[step.to];
      if (!other) {
        break;
      }
      if (step.kind !== "same_thing") {
        further.push(
          stopOf(
            other,
            [],
            { via: step.kind, over: from.integration_name ?? from.integration },
            countBehind(other.id),
          ),
        );
      }
      from = other;
    }
    beyond = { twin, stops: further };
  }

  // A physical thing is drawn once, in the first room it is listed in: the
  // leader when it is listed, or else its first twin. A room left empty
  // goes.
  const listed = new Set(focus.behind.flatMap((group) => group.devices));
  const rowsOfThing = new Map<string, XrayFocusOther[]>();
  for (const row of othersOf(focus, [...listed])) {
    const thing = row.twin_of ?? row.id;
    rowsOfThing.set(thing, [...(rowsOfThing.get(thing) ?? []), row]);
  }
  // The one drawn says how the thing is: working when a twin works, low
  // when a twin's battery is.
  const drawnFor = (row: XrayFocusOther) =>
    stopOf(
      row,
      (rowsOfThing.get(row.twin_of ?? row.id) ?? []).filter(
        (other) => other.id !== row.id,
      ),
    );
  const seen = new Set<string>();
  const behind = focus.behind
    .map((group) => {
      const rows = othersOf(focus, group.devices).filter((row) => {
        const thing = row.twin_of ?? row.id;
        if (row.twin_of !== null && listed.has(row.twin_of)) {
          return false;
        }
        if (seen.has(thing)) {
          return false;
        }
        seen.add(thing);
        return true;
      });
      return {
        area: group.area,
        floor: group.floor,
        devices: rows.map(drawnFor),
      };
    })
    .filter((group) => group.devices.length > 0);
  const behindStops = behind.flatMap((group) => group.devices);

  // A hub on the way that is gone, with everything behind it, is the likely
  // reason. One with something behind it still reachable, however far down,
  // says nothing, and a switched off device says nothing either way. A
  // device the one before is part of takes its parts with it. Without the
  // overview, nothing to weigh: no cause.
  const goneWithAllBehind = (stop: FocusStop) => {
    const rows = devicesBehind(overview!, [stop.id]).filter(
      (row) => row.state !== "disabled",
    );
    return rows.length > 0 && rows.every((row) => row.state === "unavailable");
  };
  const cause =
    picked.mark === "unreachable" && overview
      ? stops
          .slice(1)
          .find(
            (stop) =>
              stop.mark === "unreachable" &&
              (stop.via === "part_of" || goneWithAllBehind(stop)),
          )
      : undefined;

  return {
    picked,
    twins,
    walk: cardsOf(stops),
    stops,
    hub: stops.length > 1 ? stops[stops.length - 1] : undefined,
    beyond,
    behind,
    behindCount: behindStops.length,
    cause,
    cutOff:
      picked.mark === "unreachable"
        ? behindStops.filter((stop) => stop.mark === "unreachable")
        : [],
    parts: othersOf(focus, focus.parts).map((row) => stopOf(row, [])),
  };
};

/**
 * A device and its twins: the one physical thing, like `one_thing` of the
 * backend, which reads the way home of all of them. A part, like one socket
 * of a power strip, shares the radio of the device it is part of: that
 * device and its twins count too.
 */
export const oneThing = (
  deviceId: string,
  devices: readonly XrayDevice[],
): string[] => {
  const byId = new Map(devices.map((device) => [device.id, device]));
  const thing: string[] = [];
  let device = byId.get(deviceId);
  if (!device) {
    return [deviceId];
  }

  while (device && !thing.includes(device.id)) {
    thing.push(device.id);
    thing.push(...device.same_as.filter((twin) => !thing.includes(twin)));
    device = device.part_of ? byId.get(device.part_of) : undefined;
  }
  return thing;
};

/** The page of a device in X-ray. */
export const focusPath = (deviceId: string): string =>
  `/xray/device/${encodeURIComponent(deviceId)}`;

/** The page of an entity in X-ray. */
export const entityFocusPath = (entityId: string): string =>
  `/xray/entity/${encodeURIComponent(entityId)}`;
