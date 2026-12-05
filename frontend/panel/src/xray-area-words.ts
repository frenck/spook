/**
 * What X-ray says inside a room, in whole sentences: the names of what the
 * answer has by ID only, and what a door says.
 */
import type { XrayArea } from "@spook/shared/websocket/xray-area";
import type { XrayOverview } from "@spook/shared/websocket/xray-overview";
import type { Translate } from "./composables/strings";
import type { Door, DoorLine } from "./xray-area";

export interface RoomNames {
  /** A device, here or at the other end of a link. */
  device: (id: string) => string;
  /** An area, or No room yet for null. */
  area: (id: string | null) => string;
  /** The floor of an area, if it is on one. */
  floorOf: (id: string | null) => string | undefined;
  /** The area of a device at the other end of a link, null for none. */
  areaOf: (id: string) => string | null;
}

export const roomNames = (
  answer: XrayArea,
  overview: XrayOverview,
  t: Translate,
): RoomNames => {
  const here = new Map(
    answer.devices.map((device) => [device.id, device.name]),
  );
  const areas = new Map(overview.areas.map((area) => [area.id, area]));
  const floors = new Map(overview.floors.map((floor) => [floor.id, floor]));
  return {
    device: (id) => here.get(id) ?? answer.others[id]?.name ?? id,
    area: (id) =>
      id === null ? t("xray.room.door.no_room") : (areas.get(id)?.name ?? id),
    floorOf: (id) => {
      const floor = id === null ? null : areas.get(id)?.floor;
      return floor ? floors.get(floor)?.name : undefined;
    },
    areaOf: (id) => answer.others[id]?.area ?? null,
  };
};

/** One line of a door: one device by name, or how many. */
export const doorLine = (
  line: DoorLine,
  names: RoomNames,
  t: Translate,
): string => {
  const one = line.devices.length === 1;
  const values = {
    device: names.device(line.devices[0] ?? ""),
    count: line.devices.length,
  };
  const to = names.device(line.to);
  switch (line.kind) {
    case "there_through":
    case "here_through":
      return t(`xray.room.door.${line.kind}_${one ? "one" : "many"}`, {
        ...values,
        hub: to,
      });
    case "part_of":
      return t(`xray.room.door.part_of_${one ? "one" : "many"}`, {
        ...values,
        parent: to,
      });
    case "same_thing":
      return t(`xray.room.door.same_thing_${one ? "one" : "many"}`, {
        ...values,
        other: to,
      });
  }
};

/** Everything a door says, one sentence after the other. */
export const doorWords = (door: Door, names: RoomNames, t: Translate): string =>
  door.lines.map((line) => doorLine(line, names, t)).join(" ");

/**
 * What I know of a battery: its level, or that it is low, and why I call it
 * low or not. Undefined for a device without a battery.
 */
export const batteryWords = (
  battery: number | null,
  low: boolean,
  lowAt: number | undefined,
  t: Translate,
): { title: string; text: string | undefined } | undefined => {
  if (battery === null && !low) {
    return undefined;
  }

  // Whether the level alone makes it low. The level does not decide for a
  // device with a low sensor of its own, even one that cannot say right
  // now, or one that charges itself, like a phone.
  const underLevel =
    battery !== null && lowAt !== undefined && battery <= lowAt;
  let text: string | undefined;
  if (low) {
    text = underLevel
      ? t("xray.room.side.battery_low", { low: lowAt })
      : t("xray.room.side.battery_low_itself");
  } else if (underLevel) {
    text = t("xray.room.side.battery_not_low");
  } else if (lowAt !== undefined) {
    text = t("xray.room.side.battery_fine", { low: lowAt });
  }
  return {
    title:
      battery === null
        ? t("xray.room.side.battery_low_title")
        : t("xray.room.side.battery", { level: battery }),
    text,
  };
};
