/**
 * If a hub went away: what leans on it today, by what Spook can read. Not a
 * forecast, and nothing to act on: the page only shows.
 *
 * Three kinds of what goes with it, kept apart:
 *
 * - Sure: the devices behind it in its own network, and the places that
 *   name one of them. Only these are in the headline numbers.
 * - May find another way: devices only past a twin in another network,
 *   and places that touch only those. They are said, never counted as
 *   going quiet.
 * - Reached through a room: places that only reach something behind it
 *   through an area, floor or label, with how much of what they reach
 *   there is behind it. Not sure either, and never counted.
 *
 * A place shows once. One that names the hub itself and something behind
 * it is a row behind it, and says it names the hub too. A place that
 * names only the hub itself is in its own card. Naming is by the device
 * or one of its entities: a place that reaches the hub only through an
 * area, floor or label is with what is reached through a room.
 *
 * A plain function of the answer and the overview, like `readImpact`.
 */
import type {
  XrayBehindPlace,
  XrayBehindUses,
  XrayImpact,
} from "@spook/shared/websocket/xray-impact";
import type {
  XrayDevice,
  XrayOverview,
} from "@spook/shared/websocket/xray-overview";
import {
  XRAY_PLACE_KINDS,
  type XrayPlaceKind,
} from "@spook/shared/websocket/xray-usage-counts";
import {
  revealSpot,
  type Size,
  type Spot,
  type View,
} from "./composables/pan-zoom";
import { drawnAs, readThings } from "./xray";
import { groupOf, IMPACT_GROUPS, type ImpactGroupKey } from "./xray-impact";
import { readNotRead, type NotReadHome } from "./xray-uses";

/** One place that leans on what is behind the hub. */
export interface HubRow {
  kind: XrayPlaceKind;
  place: XrayBehindPlace;
  /** Its other roles, after the one it is grouped by. */
  also: XrayBehindPlace["roles"];
  /** Whether it names the hub itself as well. */
  namesHub: boolean;
  /** The group it is said under, for a row said on its own. */
  group?: ImpactGroupKey;
}

/** A place that names the hub itself, said the way the device page says it. */
export interface HubOnlyRow {
  kind: XrayPlaceKind;
  place: XrayBehindPlace;
  group: ImpactGroupKey;
  also: XrayBehindPlace["roles"];
}

export interface HubGroup {
  key: ImpactGroupKey;
  rows: HubRow[];
}

/** The devices behind the hub in one room. */
export interface HubRoom {
  /** Null for the devices in no room yet. */
  id: string | null;
  name: string | null;
  devices: XrayDevice[];
}

/** The devices behind the hub on one floor, by room. */
export interface HubFloor {
  /** Null for the rooms on no floor, and for no room yet. */
  id: string | null;
  name: string | null;
  rooms: HubRoom[];
  devices: number;
  /** Its place in a list, see `inListOrder`. No floor goes after every floor. */
  position: number;
}

/** Devices not behind it, by the hub they connect through or their network. */
export interface HubElsewhere {
  /** The hub they connect through, when they do. */
  hub: XrayDevice | null;
  /** The network, by its integration, for the rest. */
  network: string | null;
  devices: number;
}

export interface HubReading extends NotReadHome {
  /** The devices behind it, sure to go, by floor, top down. */
  floors: HubFloor[];
  /** How many devices are behind it, sure to go. */
  behind: number;
  /** How many rooms those are in. */
  rooms: number;
  /** Devices only past a twin in another network: they may find another way. */
  mayFindWay: XrayDevice[];
  /** The places that name something behind it, sure, in the order of the groups. */
  groups: HubGroup[];
  /** The places that touch only what may find another way. */
  mayFindWayPlaces: HubRow[];
  /** The places that only reach something behind it through a room. */
  reached: HubRow[];
  /** The places that name the hub itself and nothing behind it. */
  hubOnly: HubOnlyRow[];
  /** Every sure place that leans on it, once: behind it and the hub itself. */
  places: number;
  /** Physical devices in the home, the hub's own family left out. */
  home: number;
  /** Devices not behind it, largest first. */
  elsewhere: HubElsewhere[];
}

/** Whether a device has anything behind it: then it gets this page. */
export const hasBehind = (impact: XrayImpact): boolean =>
  impact.behind.devices.length > 0 || impact.behind.another_network.length > 0;

const keyOf = (kind: XrayPlaceKind, id: string) => `${kind}:${id}`;

const rowsOf = (
  uses: XrayBehindUses,
): { kind: XrayPlaceKind; place: XrayBehindPlace }[] =>
  XRAY_PLACE_KINDS.flatMap((kind) =>
    (uses[kind] ?? []).map((place) => ({ kind, place })),
  );

/** The devices behind the hub, by floor top down, then by room. */
const byFloor = (
  ids: readonly string[],
  overview: XrayOverview,
  devices: ReadonlyMap<string, XrayDevice>,
) => {
  const areaOf = new Map<string, string>();
  for (const area of overview.areas) {
    for (const device of area.devices) {
      areaOf.set(device, area.id);
    }
  }

  const rooms = new Map<string | null, XrayDevice[]>();
  for (const id of ids) {
    const device = devices.get(id);
    if (!device) {
      continue;
    }
    const area = areaOf.get(id) ?? null;
    rooms.set(area, [...(rooms.get(area) ?? []), device]);
  }

  const room = (id: string | null): HubRoom => ({
    id,
    name: overview.areas.find((area) => area.id === id)?.name ?? null,
    devices: rooms.get(id) ?? [],
  });
  const floor = (
    id: string | null,
    name: string | null,
    areas: readonly string[],
    position: number,
  ): HubFloor => {
    const shown = areas.filter((area) => rooms.has(area)).map(room);
    return {
      id,
      name,
      rooms: shown,
      devices: shown.reduce((sum, each) => sum + each.devices.length, 0),
      position,
    };
  };

  const onFloors = overview.floors.map((each) =>
    floor(each.id, each.name, each.areas, each.position),
  );
  const onNoFloor = floor(
    null,
    null,
    overview.areas.filter((area) => area.floor === null).map((area) => area.id),
    overview.floors.length,
  );
  const noRoom: HubFloor[] = rooms.has(null)
    ? [
        {
          id: null,
          name: null,
          rooms: [room(null)],
          devices: rooms.get(null)!.length,
          position: overview.floors.length + 1,
        },
      ]
    : [];

  return {
    floors: [...onFloors, onNoFloor, ...noRoom].filter(
      (each) => each.devices > 0,
    ),
    // No room yet is not a room.
    rooms: [...rooms.keys()].filter((id) => id !== null).length,
  };
};

/** The physical devices not behind it, by the hub they hang on, or their network. */
const elsewhereOf = (
  overview: XrayOverview,
  left: ReadonlySet<string>,
  devices: ReadonlyMap<string, XrayDevice>,
): HubElsewhere[] => {
  const byHub = new Map<string, number>();
  const byNetwork = new Map<string | null, number>();
  for (const device of overview.devices) {
    if (
      left.has(device.id) ||
      device.twin_of !== null ||
      device.kind === "service"
    ) {
      continue;
    }
    if (device.hub !== null && devices.has(device.hub)) {
      byHub.set(device.hub, (byHub.get(device.hub) ?? 0) + 1);
    } else {
      const network = device.integration_name ?? device.integration;
      byNetwork.set(network, (byNetwork.get(network) ?? 0) + 1);
    }
  }

  return [
    ...[...byHub].map(([hub, count]) => ({
      hub: devices.get(hub)!,
      network: null,
      devices: count,
    })),
    ...[...byNetwork].map(([network, count]) => ({
      hub: null,
      network,
      devices: count,
    })),
  ].sort((one, other) => other.devices - one.devices);
};

export const readHub = (
  impact: XrayImpact,
  overview: XrayOverview,
): HubReading => {
  // Naming the hub is naming the device or one of its entities. Reaching
  // it through an area, floor or label is not: that is not sure.
  const names = (place: XrayBehindPlace) =>
    place.device || place.entities.length > 0;
  const hubUses = rowsOf(impact.uses);
  const hubItself = new Set(
    hubUses
      .filter(({ place }) => names(place))
      .map(({ kind, place }) => keyOf(kind, place.id)),
  );

  const grouped = new Map<ImpactGroupKey, HubRow[]>();
  const mayFindWayPlaces: HubRow[] = [];
  const behindKeys = new Set<string>();
  for (const { kind, place } of rowsOf(impact.behind.uses)) {
    const key = keyOf(kind, place.id);
    const { group, also } = groupOf(kind, place.roles);
    const row = { kind, place, also, namesHub: hubItself.has(key) };
    behindKeys.add(key);

    // Only past a twin in another network: it may find another way, so
    // never among what goes for certain.
    if (place.another_network) {
      mayFindWayPlaces.push(row);
      continue;
    }
    const rows = grouped.get(group) ?? [];
    rows.push(row);
    grouped.set(group, rows);
  }

  const reached = rowsOf(impact.behind.reached).map(({ kind, place }) => {
    behindKeys.add(keyOf(kind, place.id));
    return {
      kind,
      place,
      ...groupOf(kind, place.roles),
      namesHub: hubItself.has(keyOf(kind, place.id)),
    };
  });

  const notBehind = hubUses.filter(
    ({ kind, place }) => !behindKeys.has(keyOf(kind, place.id)),
  );
  const hubOnly = notBehind
    .filter(({ place }) => names(place))
    .map(({ kind, place }) => ({
      kind,
      place,
      ...groupOf(kind, place.roles),
    }));
  // Reaching the hub itself only through a room: with what is reached
  // through a room, never among what is sure.
  for (const { kind, place } of notBehind.filter(
    ({ place }) => !names(place),
  )) {
    reached.push({
      kind,
      place,
      ...groupOf(kind, place.roles),
      namesHub: false,
    });
  }

  // Every place that names the hub leans on it for sure, wherever it is
  // shown: behind it, past a twin or through a room.
  const sure = new Set([
    ...[...grouped.values()].flatMap((rows) =>
      rows.map((row) => keyOf(row.kind, row.place.id)),
    ),
    ...hubItself,
  ]);

  // What I could not read asks of each place whether it leans on it. For a
  // place that is a row here, that is answered.
  const shown = new Set([
    ...sure,
    ...behindKeys,
    ...reached.map(({ kind, place }) => keyOf(kind, place.id)),
  ]);
  const notRead = {
    ...impact.not_read,
    unsure: impact.not_read.unsure.filter(
      (place) => !shown.has(keyOf(place.kind, place.id)),
    ),
  };

  const things = readThings(overview);
  const devices = new Map(
    overview.devices.map((device) => [device.id, drawnAs(device, things)]),
  );
  const family = new Set(impact.devices);
  const { floors, rooms } = byFloor(impact.behind.devices, overview, devices);
  const left = new Set([
    ...family,
    ...impact.behind.devices,
    ...impact.behind.another_network,
  ]);

  return {
    floors,
    behind: impact.behind.devices.length,
    rooms,
    mayFindWay: impact.behind.another_network
      .map((id) => devices.get(id))
      .filter((device): device is XrayDevice => device !== undefined),
    groups: IMPACT_GROUPS.filter((key) => grouped.has(key)).map((key) => ({
      key,
      rows: grouped.get(key)!,
    })),
    mayFindWayPlaces,
    reached,
    hubOnly,
    places: sure.size,
    home: overview.devices.filter(
      (device) =>
        device.twin_of === null &&
        device.kind !== "service" &&
        !family.has(device.id),
    ).length,
    elsewhere: elsewhereOf(overview, left, devices),
    ...readNotRead(notRead),
  };
};

/**
 * How much of the home is behind it, in words. The edges are here and
 * nowhere else: `share` below the first edge is a few, and so on.
 */
export const SHARE_BANDS = [
  { below: 0.1, band: "few" },
  { below: 0.2, band: "part" },
  { below: 0.3, band: "quarter" },
  { below: 0.45, band: "third" },
  { below: 0.55, band: "half" },
  { below: Infinity, band: "most" },
] as const;

export type ShareBand = (typeof SHARE_BANDS)[number]["band"];

export const shareBand = (behind: number, home: number): ShareBand => {
  const share = home > 0 ? behind / home : 0;
  return SHARE_BANDS.find((each) => share < each.below)!.band;
};

/** Where a block is in the picture, top to bottom. */
export interface Span {
  top: number;
  height: number;
}

/**
 * The height of the hub's own line: level from the middle of its icon to
 * the Behind card, so it never runs through the hub's name under the icon.
 * Kept `edge` inside the card when the icon is level with neither.
 */
export const hubLineY = (hub: Span, behind: Span, edge: number): number =>
  Math.min(
    Math.max(hub.top + hub.height / 2, behind.top + edge),
    behind.top + behind.height - edge,
  );

/** Where the picture is at the moment, as pan and zoom hands it back. */
interface Placed {
  scale: number;
  y: number;
}

/**
 * The blocks not whole in view, below the box: by where each ends in the
 * picture, where the picture is now, and how high the box is.
 */
export const blocksBelow = (
  blocks: readonly Block[],
  view: Placed,
  boxHeight: number,
): number[] =>
  blocks.flatMap(({ bottom }, index) =>
    view.y + bottom * view.scale > boxHeight + 0.5 ? [index] : [],
  );

/**
 * How far to move the picture up for the next block below: far enough to
 * show it whole, with `room` under it, but never past its top, with
 * `above` over it. A block taller than the box shows its top first, its
 * end on the next press.
 */
export const panToNext = (
  block: Block,
  view: Placed,
  boxHeight: number,
  room: number,
  above = room,
): number => {
  const top = view.y + block.top * view.scale;
  const bottom = view.y + block.bottom * view.scale;
  const toItsEnd = boxHeight - room - bottom;
  const toItsTop = above - top;
  // Half a pixel of slack: at a zoom like 12/13, a top already there can
  // land a hair under it, and the press would move nothing.
  return top > above + 0.5 ? Math.max(toItsEnd, toItsTop) : toItsEnd;
};

/**
 * A block with what shares its row: what starts where it starts, like No
 * room yet beside a taller room, is shown together, never cut through.
 * Only while the row fits in `tallest`: a column that runs past several
 * storeys, like No room yet beside a house, is no row, and each room
 * still gets its own turn.
 */
export const rowOf = (
  block: Block,
  blocks: readonly Block[],
  tallest: number,
): Block => {
  const row = blocks.filter((other) => Math.abs(other.top - block.top) < 1);
  const highest = Math.min(
    ...[block, ...row].map((other) => other.top - (other.rise ?? 0)),
  );
  const shared = {
    top: block.top,
    bottom: Math.max(block.bottom, ...row.map((other) => other.bottom)),
    rise: block.top - highest > 0 ? block.top - highest : undefined,
  };

  return shared.bottom - highest <= tallest ? shared : block;
};

/**
 * How far to pan to something the keyboard went to in a room, `spot`,
 * with what shares the room's row, its flags in view: like More below.
 * A room larger than the box cannot show whole, so only `spot` comes in,
 * just far enough: lining up the room would push it out of view. Never
 * under what floats over the top, `top` pixels down the box.
 */
export const revealCard = (
  spot: Spot,
  card: Block & { x: number; width: number },
  blocks: readonly Block[],
  at: View,
  box: Size,
  room: number,
  top = 0,
): { dx: number; dy: number } => {
  const { scale } = at;
  const tall = (card.bottom - card.top + (card.rise ?? 0)) * scale;
  const wide = card.width * scale;
  if (tall > box.height - top - 2 * room || wide > box.width + 0.5) {
    return revealSpot(spot, at, box, top);
  }

  const { dx } = revealSpot(
    { x: card.x, y: card.top, width: card.width, height: 0 },
    at,
    box,
  );
  const cardTop = at.y + (card.top - (card.rise ?? 0)) * scale;
  const bottom = at.y + card.bottom * scale;
  if (cardTop >= top && bottom <= box.height + 0.5) {
    return { dx, dy: 0 };
  }
  // Above the view: its flags come in under what floats over the top, or
  // with the room kept at a cut when nothing does.
  const lead = top > 0 ? top : room;
  if (cardTop < top) {
    return { dx, dy: lead - cardTop };
  }

  // What shares its row comes along while it all fits under what floats
  // over the top: a taller room beside it would push this one under that.
  const row = rowOf(card, blocks, (box.height - lead - room) / scale);
  const dy = panToNext(
    row,
    at,
    box.height,
    roomUnder(row, blocks, at, room),
    lead + (row.rise ?? 0) * scale,
  );
  return { dx, dy };
};

/** A block in the picture, top to bottom. */
export interface Block {
  top: number;
  bottom: number;
  /** How far something of it reaches over its top, like the flags of a room. */
  rise?: number;
}

/**
 * The room to keep under a block at a cut: `room`, unless what rises over
 * a block below it would show in that. Then up to one pixel above it.
 */
export const roomUnder = (
  block: Block,
  blocks: readonly Block[],
  view: Placed,
  room: number,
): number => {
  const reaches = blocks
    .filter((other) => other.rise && other.top >= block.bottom)
    .map((other) => (other.top - other.rise! - block.bottom) * view.scale - 1);
  return Math.max(0, Math.min(room, ...reaches));
};

/**
 * The most room a clean edge may leave empty under it, in pixels: about one
 * row of rooms, with the gap under it. Where the rooms line up, the row that
 * does not fit is all a cut hides. More than that, and something beside the
 * rooms is in the way, like what is outside: then the edge goes through a
 * room, rather than leave half the box empty.
 */
const MOST_LEFT_EMPTY = 160;

/**
 * Where the box ends at rest: under a block, with `room` under it, where
 * no block is cut in two. The cards come first: when only cutting the
 * Behind card keeps every card whole, it is cut. Undefined when nothing
 * gives a clean cut, or only one that leaves more than `MOST_LEFT_EMPTY`
 * under it: then the box keeps its room, and More below leads on.
 */
export const wholeCut = (
  behind: Block | undefined,
  cards: readonly Block[],
  view: Placed,
  limit: number,
  room: number,
): number | undefined => {
  const onScreen = ({ top, bottom, rise }: Block) => ({
    top: view.y + top * view.scale,
    bottom: view.y + bottom * view.scale,
    rise: rise === undefined ? undefined : rise * view.scale,
  });
  const cutAt = (blocks: Block[]) => {
    const fits = (cut: number) =>
      blocks.every((block) => block.bottom <= cut || block.top >= cut);
    // The blocks are on the screen already.
    const asShown = { y: 0, scale: 1 };
    const cuts = blocks
      .filter((block) => block.bottom <= limit)
      // A block that ends right at the limit shows whole too, with less
      // room under it.
      .map((block) =>
        Math.min(limit, block.bottom + roomUnder(block, blocks, asShown, room)),
      )
      .filter((cut) => cut >= limit - MOST_LEFT_EMPTY && fits(cut));
    return cuts.length > 0 ? Math.max(...cuts) : undefined;
  };

  const shownCards = cards.map(onScreen);
  return (
    (behind && cutAt([onScreen(behind), ...shownCards])) ?? cutAt(shownCards)
  );
};

/**
 * How far to pan for something under the cut. The picture has all its
 * `room` once it moves, so `pan` aims for that. What that room shows
 * already is only hidden by the cut: then it aims for the cut, so it never
 * moves by nothing.
 */
export const panPastCut = (
  pan: (height: number) => number,
  room: number,
  cut: number,
): number => {
  const dy = pan(room);
  return dy < -0.5 ? dy : pan(cut);
};

/**
 * Whether the edge of the box goes through a block, at this view: a hard
 * line there looks like the end of the picture, so it fades out instead.
 */
export const cutsThrough = (
  blocks: readonly Block[],
  view: Placed,
  edge: number,
): boolean =>
  blocks.some(
    ({ top, bottom, rise = 0 }) =>
      view.y + (top - rise) * view.scale < edge - 0.5 &&
      view.y + bottom * view.scale > edge + 0.5,
  );

/**
 * How tall a readable picture's box is at rest: all the room there is when
 * the whole picture fits, nothing cut. Only when it does not, under the last
 * block that shows whole, see `wholeCut`. An empty floor is a block too: it
 * is never cut in two, and More below counts it.
 */
export const restingHeight = (
  pictureHeight: number,
  blocks: readonly Block[],
  view: Placed,
  room: number,
  cutRoom: number,
): number => {
  if (view.y + pictureHeight * view.scale <= room + 0.5) {
    return room;
  }

  // No Behind card here: a cut is under a block that shows whole, or none.
  return wholeCut(undefined, blocks, view, room, cutRoom) ?? room;
};

/** Where an element is in the picture, measured. */
export interface Box {
  left: number;
  right: number;
  top: number;
  height: number;
}

/**
 * The line from the hub itself to the card of what names it: up from the
 * icon, over the Behind card, into the card. Never out of the Behind card:
 * those places do not lean on what is behind it.
 */
export const hubOnlyLine = (
  hub: Box,
  behind: Box,
  card: Box,
  above: number,
): { path: string; overY: number } => {
  const x = (hub.left + hub.right) / 2;
  const overY = Math.min(hub.top, behind.top) - above;
  const turn = card.left - 32;
  const middle = card.top + card.height / 2;
  return {
    overY,
    path:
      `M ${x} ${hub.top} V ${overY} H ${turn} ` +
      `C ${turn + 24} ${overY}, ${card.left - 24} ${middle}, ${card.left} ${middle}`,
  };
};
