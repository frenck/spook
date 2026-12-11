/**
 * X-ray's "No room yet": the devices that are not drawn in the house, as a
 * list to give each one a room from, and the nudge on the whole home when
 * most of it has none.
 *
 * Plain functions of what the backend answers, so the list reads the same
 * for the same home. What a row says comes from `spook/xray/area` with no
 * area: the device, and the devices it hangs on, with where those are.
 */
import type {
  XrayArea,
  XrayAreaDevice,
} from "@spook/shared/websocket/xray-area";
import type { XrayKind } from "@spook/shared/websocket/xray-overview";
import type { XrayTick } from "@spook/shared/websocket/xray-subscribe";
import type { Translate } from "./composables/strings";
import { markOf, withTwins, type Home, type Mark } from "./xray";

/** Where a device opens in Home Assistant: the page its area is set on. */
export const devicePath = (deviceId: string): string =>
  `/config/devices/device/${deviceId}`;

/** Where areas are made, in Home Assistant. */
export const AREAS_PATH = "/config/areas/dashboard";

/** A device another one hangs on, and where that one is. */
export interface Neighbour {
  name: string;
  /** Its area, null when it has no room either. */
  area: string | null;
}

/** A row of the list: one physical thing without a room. */
export interface NoRoomRow {
  id: string;
  name: string;
  /** What it is, by its main entities, like `light`. */
  domain: string | null;
  /** For a sensor, what it senses, like motion. */
  device_class: string | null;
  /** The icon somebody gave it in Home Assistant, null for none. */
  icon: string | null;
  /** A hub has devices that connect through it. */
  kind: XrayKind;
  /** The name of its integration, the way Home Assistant shows it. */
  integration: string | null;
  manufacturer: string | null;
  model: string | null;
  off: boolean;
  /** What needs a look, the way the picture marks it. */
  mark: Mark;
  /** How full its emptiest battery is, of every half, when it says. */
  battery: number | null;
  /** The device it connects through, like a Zigbee coordinator. */
  through: Neighbour | null;
  /** The device it is a part of, for a child device. */
  partOf: Neighbour | null;
}

/**
 * The rows of the list, one per physical thing.
 *
 * The other half of a twin is left out: its leader is the same thing, and
 * has the row. Give the leader a room and the twin goes along, the way the
 * backend reads it. The picture counts them the same way in its corner.
 */
export const rowsOf = (answer: XrayArea): NoRoomRow[] => {
  const listed = new Map(answer.devices.map((device) => [device.id, device]));

  // The halves left out, by the leader that has the row.
  const twinsOf = new Map<string, XrayAreaDevice[]>();
  for (const device of answer.devices) {
    if (device.twin_of !== null) {
      const twins = twinsOf.get(device.twin_of) ?? [];
      twins.push(device);
      twinsOf.set(device.twin_of, twins);
    }
  }

  // The thing is what its halves are together, the way the picture reads
  // it: a hub when any half is one, off only when every half is, and the
  // emptiest battery of them. A disabled leader whose twin still works is a
  // thing that works.
  const thingOf = (device: XrayAreaDevice) =>
    withTwins(device, twinsOf.get(device.id) ?? []);

  const neighbour = (id: string | null): Neighbour | null => {
    if (id === null) {
      return null;
    }
    // Not in a link that leaves: it has no room either, and is on the list.
    const elsewhere = answer.others[id];
    if (elsewhere) {
      return { name: elsewhere.name, area: elsewhere.area };
    }
    const here = listed.get(id);
    return here ? { name: here.name, area: null } : null;
  };

  return answer.devices
    .filter((device) => device.twin_of === null && device.kind !== "service")
    .map((device: XrayAreaDevice): NoRoomRow => {
      const thing = thingOf(device);
      const mark = markOf(thing);
      return {
        id: device.id,
        name: device.name,
        domain: thing.domain,
        device_class: thing.device_class ?? null,
        icon: thing.icon,
        kind: thing.kind,
        integration: device.integration_name,
        manufacturer: device.manufacturer,
        model: device.model,
        off: mark === "off",
        mark,
        battery: thing.battery,
        through: neighbour(device.hub),
        partOf: neighbour(device.part_of),
      };
    });
};

/**
 * Without the period it may end in, like "Nabu Casa Inc.": the sentence
 * that ends with it brings its own.
 */
const withoutStop = (text: string): string => text.replace(/\.+$/, "");

/**
 * What a row says under the name: what needs a look, in the words of the
 * list, then who made it, and what it hangs on, with where that is. Whole
 * sentences, one after the other. Switched off says it on its badge alone.
 */
export const sentenceOf = (
  row: NoRoomRow,
  t: Translate,
  areaName: (areaId: string) => string,
): string => {
  const sentences: string[] = [];

  if (row.mark === "unreachable") {
    sentences.push(t("xray.list.device.unreachable"));
  } else if (row.mark === "low") {
    sentences.push(
      row.battery === null
        ? t("xray.list.device.low_no_level")
        : t("xray.list.device.low", { level: row.battery }),
    );
  }

  if (row.manufacturer && row.model) {
    sentences.push(
      t("xray.no_room.made", {
        manufacturer: row.manufacturer,
        model: withoutStop(row.model),
      }),
    );
  } else if (row.manufacturer || row.model) {
    sentences.push(
      t("xray.no_room.made_one", {
        made: withoutStop((row.manufacturer || row.model)!),
      }),
    );
  }

  if (row.partOf) {
    sentences.push(
      row.partOf.area === null
        ? t("xray.no_room.part_of_no_room", { device: row.partOf.name })
        : t("xray.no_room.part_of", {
            device: row.partOf.name,
            area: areaName(row.partOf.area),
          }),
    );
  }

  if (row.through) {
    sentences.push(
      row.through.area === null
        ? t("xray.no_room.through_no_room", { hub: row.through.name })
        : t("xray.no_room.through", {
            hub: row.through.name,
            area: areaName(row.through.area),
          }),
    );
  }

  return sentences.join(" ");
};

/** Devices by the integration that brought them in. */
export interface IntegrationGroup<Item> {
  /** The integration's name, null for everything else together. */
  name: string | null;
  items: Item[];
}

/**
 * Devices grouped by integration: what came in together often lives
 * together. The biggest group first. Only the `named` biggest groups keep
 * their name, and never a group of one: the rest goes into "Everything
 * else", last. Unless that would be one group alone, which then keeps its
 * name: a group of one hides nothing.
 */
export const groupByIntegration = <
  Item extends { name: string; integration: string | null },
>(
  items: readonly Item[],
  named: number,
  language: string,
): IntegrationGroup<Item>[] => {
  const collator = new Intl.Collator(language || "en");
  const byName = (first: Item, second: Item) =>
    collator.compare(first.name, second.name);

  const byIntegration = new Map<string | null, Item[]>();
  for (const item of items) {
    const grouped = byIntegration.get(item.integration) ?? [];
    grouped.push(item);
    byIntegration.set(item.integration, grouped);
  }

  const groups = [...byIntegration]
    .map(([name, grouped]) => ({ name, items: grouped.sort(byName) }))
    .sort(
      (first, second) =>
        second.items.length - first.items.length ||
        collator.compare(first.name ?? "", second.name ?? ""),
    );

  const kept: IntegrationGroup<Item>[] = [];
  const rest: IntegrationGroup<Item>[] = [];
  for (const group of groups) {
    const keeps =
      group.name !== null && group.items.length > 1 && kept.length < named;
    (keeps ? kept : rest).push(group);
  }

  const [alone] = rest;
  if (rest.length === 1 && alone!.name !== null) {
    return [...kept, alone!];
  }
  if (rest.length === 0) {
    return kept;
  }
  return [
    ...kept,
    { name: null, items: rest.flatMap((group) => group.items).sort(byName) },
  ];
};

/**
 * The areas the rows name, by the devices they hang on. A tick about one
 * of those can change what a row says, like a hub that moved.
 */
export const areasNamed = (answer: XrayArea): Set<string> =>
  new Set(
    Object.values(answer.others).flatMap((other) =>
      other.area === null ? [] : [other.area],
    ),
  );

/**
 * Whether a tick changes the list: it names no room, where devices came or
 * went, or an area the rows name. Or a device changed anywhere: one in the
 * kitchen that starts to connect through a bridge in no room makes that
 * bridge a hub, and the tick names only the kitchen. Those are rare. A
 * state elsewhere in the home changes all the time, and is not asked for.
 */
export const changesNoRoom = (
  tick: XrayTick,
  answer: XrayArea | undefined,
): boolean => {
  if (tick.areas.includes(null) || tick.changed.includes("devices")) {
    return true;
  }
  if (!answer) {
    return false;
  }
  const named = areasNamed(answer);
  return tick.areas.some((area) => area !== null && named.has(area));
};

/**
 * Whether most of the home has no room yet: more things without one than
 * with one. Then the nudge carries the whole-home page. Counted the way
 * the picture counts: a twin once, a service not at all.
 */
export const mostHaveNoRoom = (home: Home): boolean =>
  home.noRoom.length > home.counts.devices - home.noRoom.length;

/**
 * The row to stand on, now that the list changed: the same one while it is
 * there, else the first after it that is still there, else the first before
 * it. With none of those left, the first row there is now. Undefined only
 * for an empty list.
 */
export const standIn = (
  before: readonly string[],
  now: readonly string[],
  id: string,
): string | undefined => {
  const present = new Set(now);
  if (present.has(id)) {
    return id;
  }

  const index = before.indexOf(id);
  const neighbour =
    index === -1
      ? undefined
      : (before.slice(index + 1).find((other) => present.has(other)) ??
        before
          .slice(0, index)
          .reverse()
          .find((other) => present.has(other)));
  return neighbour ?? now[0];
};
