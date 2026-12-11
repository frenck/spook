/**
 * The Problems lens, in words: what wants a look in each room, the way a
 * tile and the side say it. Read from the answer of `spook/xray/problems`,
 * nothing guessed: a moment that is not known is not said, a repair's
 * title is the one Home Assistant's repairs page shows.
 *
 * X-ray only shows. Nothing here offers to fix or remove a thing: a repair
 * leads to the repairs page, where the fix lives.
 */
import type { HomeAssistant } from "@spook/shared/hass";
import { issueTitle } from "@spook/shared/repairs";
import type { XrayOverview } from "@spook/shared/websocket/xray-overview";
import type {
  XrayProblemDevice,
  XrayProblemRepair,
  XrayProblems,
} from "@spook/shared/websocket/xray-problems";
import type { Translate } from "./composables/strings";
import { GHOST_ICON, type Icon } from "./spook-icons";
import {
  columnsIn,
  COLUMN_WIDTH,
  CORNER_INSET,
  PITCH,
  type DrawnArea,
} from "./xray";
import { textLines } from "./text-lines";
import { sinceLine } from "./xray-focus-words";

/** What a line in the lens is about. */
export type LookKind = "unreachable" | "low" | "repair";

/** One thing that wants a look, the way a tile says it. */
export interface LookItem {
  /** The device ID, or the repair's key. */
  key: string;
  kind: LookKind;
  name: string;
  /** Why, in a few words. */
  reason: string;
  /** One of Spook's own repairs. */
  spook: boolean;
}

/** One room, or no room yet, through the lens. */
export interface LookRoom {
  items: LookItem[];
  /** The devices here that want a look. */
  devices: number;
  repairs: number;
  fine: number;
  total: number;
  /** What wants a look here, left out by the filter. */
  hidden: number;
}

/** What the lens shows: everything, or one kind. */
export type LookFilter = "all" | "unreachable" | "low" | "repairs";

/** Every filter, in the order of its chips. */
export const LOOK_FILTERS: readonly LookFilter[] = [
  "all",
  "unreachable",
  "low",
  "repairs",
];

/** How many things a filter shows, by the counts of the answer. */
export const filterCount = (
  counts: XrayProblems["counts"],
  filter: LookFilter,
): number => {
  if (filter === "unreachable") {
    return counts.unreachable;
  }
  if (filter === "low") {
    return counts.low;
  }
  if (filter === "repairs") {
    return counts.repairs;
  }
  return counts.devices + counts.repairs;
};

/** Whether a line shows under this filter. */
export const shownBy = (filter: LookFilter, kind: LookKind): boolean =>
  filter === "all" ||
  (filter === "repairs" ? kind === "repair" : kind === filter);

/**
 * The rooms with only what the filter shows. A room keeps how much it left
 * out: it is not "all fine" when it only has something else.
 */
export const filterLook = (
  rooms: Map<string | null, LookRoom>,
  filter: LookFilter,
): Map<string | null, LookRoom> =>
  filter === "all"
    ? rooms
    : new Map(
        [...rooms].map(([area, room]) => {
          const items = room.items.filter((item) => shownBy(filter, item.kind));
          return [
            area,
            { ...room, items, hidden: room.items.length - items.length },
          ];
        }),
      );

/**
 * Whether the filter left out all that wants a look here: the room is
 * faded, and says it has other problems, never that it is all fine.
 */
export const onlyOtherProblems = (
  room: LookRoom | undefined,
): room is LookRoom =>
  room !== undefined && room.items.length === 0 && room.hidden > 0;

/** The devices among the lines the filter shows. */
export const shownDevices = (room: LookRoom | undefined): number =>
  room?.items.filter((item) => item.kind !== "repair").length ?? 0;

/**
 * The repair a page was opened from first in each room it sits in, so it
 * is never the one under "More". The rest keep their order.
 */
export const cameFromFirst = (
  rooms: Map<string | null, LookRoom>,
  key: string | null,
): Map<string | null, LookRoom> =>
  key === null
    ? rooms
    : new Map(
        [...rooms].map(([area, room]) => [
          area,
          {
            ...room,
            items: [
              ...room.items.filter((item) => item.key === key),
              ...room.items.filter((item) => item.key !== key),
            ],
          },
        ]),
      );

/**
 * The icon of a line, by what it is about. A repair of Spook's own carries
 * Spook's ghost, one of Home Assistant's the tools of its repairs page.
 */
export const lookIcon = (item: Pick<LookItem, "kind" | "spook">): Icon => {
  if (item.kind === "unreachable") {
    return "i-mdi-lan-disconnect";
  }
  if (item.kind === "low") {
    return "i-mdi-battery-alert-variant-outline";
  }
  return item.spook ? GHOST_ICON : "i-mdi-tools";
};

/** The title of a repair, the way Home Assistant's repairs page says it. */
export const repairTitle = (
  hass: HomeAssistant,
  repair: XrayProblemRepair,
): string =>
  issueTitle(hass, {
    domain: repair.domain,
    issue_id: repair.issue_id,
    translation_key: repair.translation_key,
    translation_placeholders: repair.placeholders,
  });

/** Who raised a repair: Spook, or the integration by its name. */
export const repairBy = (
  hass: HomeAssistant,
  repair: XrayProblemRepair,
  t: Translate,
): string =>
  repair.spook
    ? t("xray.look.spook_repair")
    : hass.localize(`component.${repair.domain}.title`) || repair.domain;

/** The short reason of a device, the line under its name on a tile. */
export const deviceReason = (
  device: XrayProblemDevice,
  when: (at: string) => string,
  t: Translate,
): string => {
  if (device.mark === "unreachable") {
    return sinceLine(device.unreachable, when, t);
  }
  return device.low?.level == null
    ? t("xray.room.tile.low_no_level")
    : t("xray.room.tile.low", { level: device.low.level });
};

/**
 * Every reason of a device, in sentences, for the side: since when it is
 * not reachable (the device is the subject, the way the tile says it),
 * which battery says it is low and how, and that a device on a battery
 * may only be asleep.
 */
export const deviceSentences = (
  device: XrayProblemDevice,
  when: (at: string) => string,
  entityName: (entityId: string) => string,
  t: Translate,
): string[] => {
  const said: string[] = [];
  if (device.mark === "unreachable") {
    const since = device.unreachable;
    said.push(
      since?.at
        ? t(
            since.exact ? "xray.look.since.exact" : "xray.look.since.at_least",
            {
              when: when(since.at),
            },
          )
        : t("xray.look.since.unknown"),
    );
    if (device.on_battery) {
      said.push(t("xray.look.asleep"));
    }
  }
  if (device.low) {
    const entity = entityName(device.low.entity_id);
    said.push(
      device.low.level === null
        ? t("xray.look.low_sensor", { entity })
        : t("xray.look.low_level", { entity, level: device.low.level }),
    );
  }
  return said;
};

/** Not reachable first, then the emptiest battery, then by name. */
const deviceOrder = (one: XrayProblemDevice, other: XrayProblemDevice) =>
  Number(one.mark !== "unreachable") - Number(other.mark !== "unreachable") ||
  (one.low?.level ?? 0) - (other.low?.level ?? 0) ||
  one.name.localeCompare(other.name);

/** Devices that want a look in this order, with their IDs. */
export const sortedDevices = (
  problems: XrayProblems,
  ids: string[],
): [string, XrayProblemDevice][] =>
  ids
    .map((id) => [id, problems.devices[id]!] as [string, XrayProblemDevice])
    .filter(([, device]) => device !== undefined)
    .sort(([, one], [, other]) => deviceOrder(one, other));

/** Every room of the answer, by area ID, null for no room yet. */
export const readLook = (
  problems: XrayProblems,
  hass: HomeAssistant,
  when: (at: string) => string,
  t: Translate,
): Map<string | null, LookRoom> =>
  new Map(
    problems.places.map((place) => {
      const items: LookItem[] = [
        ...sortedDevices(problems, place.devices).map(([id, device]) => ({
          key: id,
          kind: device.mark,
          name: device.name,
          reason: deviceReason(device, when, t),
          spook: false,
        })),
        ...place.repairs
          .map((key) => [key, problems.repairs[key]] as const)
          .filter(([, repair]) => repair !== undefined)
          .map(([key, repair]) => ({
            key,
            kind: "repair" as const,
            name: repairTitle(hass, repair!),
            reason: repairBy(hass, repair!, t),
            spook: repair!.spook,
          })),
      ];
      return [
        place.area,
        {
          items,
          devices: place.devices.length,
          repairs: place.repairs.length,
          fine: place.fine,
          total: place.total,
          hidden: 0,
        },
      ];
    }),
  );

/**
 * Whether a repair counted on this floor counts on another floor too: by a
 * floor it names, or by the floor of one of its rooms. Then the floors do
 * not add up to the home, and only then is that worth saying here.
 */
export const sharesAFloor = (
  problems: XrayProblems,
  overview: XrayOverview,
  floorId: string,
): boolean => {
  const floorOfRoom = new Map(
    overview.areas.map((area) => [area.id, area.floor]),
  );
  return Object.values(problems.repairs).some((repair) => {
    const floors = new Set(repair.floors);
    for (const area of repair.areas) {
      const floor = area === null ? null : floorOfRoom.get(area);
      if (floor) {
        floors.add(floor);
      }
    }
    return floors.has(floorId) && floors.size > 1;
  });
};

/** The repairs that sit on a floor, in none of its rooms, by floor ID. */
export const floorRepairs = (problems: XrayProblems): Map<string, string[]> => {
  const floors = new Map<string, string[]>();
  for (const [key, repair] of Object.entries(problems.repairs)) {
    for (const floor of repair.floors) {
      floors.set(floor, [...(floors.get(floor) ?? []), key]);
    }
  }
  return floors;
};

/**
 * How much No room yet grows for its foot: what wants a look there, or its
 * other problems under a filter. Its column is narrow, so a long
 * translation wraps over more lines. Nothing to say, nothing to grow.
 */
export const lookCornerFoot = (
  room: LookRoom | undefined,
  t: Translate,
): number => {
  let words: string;
  if (room && room.items.length > 0) {
    words = t("xray.look.corner", { count: room.items.length });
  } else if (onlyOtherProblems(room)) {
    words = t("xray.look.tile.other", { count: room.hidden });
  } else {
    return 0;
  }
  return 20 + (textLines(words, 12, COLUMN_WIDTH - CORNER_INSET) - 1) * 15;
};

// ---------------------------------------------------------------------------
// How tall a tile is, so nothing on it gets cut.
// ---------------------------------------------------------------------------

/** At most this many lines on a tile; the rest is "More". */
export const TILE_ITEMS = 3;

// The padding of a tile on both sides, and its border.
const INSET = 12 + 12 + 2;
// Inside a line: its padding, border, the icon and the gap after it.
const ITEM_INSET = 2 * 8 + 2 + 22 + 8;

/** The height of one line on a tile: its name, and its reason under it. */
const itemHeight = (item: LookItem, width: number): number => {
  const inner = width - INSET - ITEM_INSET;
  return (
    2 * 6 +
    2 +
    textLines(item.name, 13, inner) * 16 +
    textLines(item.reason, 12, inner) * 15
  );
};

/**
 * How tall the tile of an area is through the lens: its name, the lines
 * that want a look, "More" when there are more, and its foot. A name or a
 * reason that does not fit wraps, the tile grows along: a guess on the
 * wide side, never an ellipsis.
 */
export const lookTileHeight = (
  area: DrawnArea,
  width: number,
  room: LookRoom | undefined,
  t: Translate,
): number => {
  const nameLines = textLines(area.name, 13.5, width - INSET - 22 - 60);
  let height = 11 + nameLines * 20 + 10 + 2;

  const items = room?.items ?? [];
  for (const item of items.slice(0, TILE_ITEMS)) {
    height += 6 + itemHeight(item, width);
  }
  if (items.length > TILE_ITEMS) {
    height += 6 + 15;
  }

  // The foot: the squares of what is fine, and the words beside them.
  const fine = room?.fine ?? area.devices.length;
  if (items.length > 0 && fine > 0) {
    height += 10 + Math.ceil(fine / columnsIn(width - 70)) * PITCH;
  } else if (onlyOtherProblems(room)) {
    // Its other problems, in words that may wrap in a narrow room.
    const words = t("xray.look.tile.other", { count: room.hidden });
    height += 10 + textLines(words, 12, width - INSET) * 15;
  } else {
    height += 10 + 15;
  }
  return height;
};
