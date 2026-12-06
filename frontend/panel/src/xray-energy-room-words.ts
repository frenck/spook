/**
 * One room through the Energy lens, in words: the names of its groups,
 * what a device says under its name, what the ghost says, and what is
 * counted once, where, and what is not known.
 */
import type { Translate } from "./composables/strings";
import type { EnergyWhen } from "./xray-energy-home";
import type {
  EnergyDevice,
  EnergyGroup,
  EnergyOfDevice,
  EnergyRoomReading,
  NamedMeter,
} from "./xray-energy-room";
import { amountText } from "./xray-energy-words";

/** The name of an area by its ID, "no room yet" for none. */
export type AreaName = (area: string | null) => string;

/** Names in one list, the way the language says it: a, b and c. */
export const listOf = (names: readonly string[], language: string): string =>
  new Intl.ListFormat(language, { type: "conjunction" }).format(names);

/** The name of a group, on its border. */
export const groupName = (
  group: EnergyGroup,
  areaName: AreaName,
  t: Translate,
): string =>
  group.partOf === null
    ? t(`xray.energy.room.groups.${group.key}`)
    : t("xray.energy.room.groups.part_of", {
        meter: group.partOf.name,
        area: areaName(group.partOf.area),
      });

/**
 * A source that gives or takes: supply, said without a sign. A home meter
 * among the sources measures use, and reads like any other device.
 */
export const supplies = (device: EnergyOfDevice) =>
  device.role === "source" && device.source?.type !== "home";

/** What a device reads, without a sign only for supply. */
const readingOf = (
  device: EnergyOfDevice,
  when: EnergyWhen,
  language: string,
) =>
  device.value === null
    ? undefined
    : amountText(
        supplies(device) ? Math.abs(device.value) : device.value,
        when,
        language,
      );

/** What a device says under its name: its number, or what it is. */
export const tileWords = (
  device: EnergyOfDevice,
  when: EnergyWhen,
  language: string,
  t: Translate,
): { value?: string; sub?: string } => {
  const amount = readingOf(device, when, language);
  // A lower bound says so wherever it shows, not only to a screen reader.
  const value =
    amount !== undefined && device.atLeast
      ? t("xray.energy.room.tile.at_least", { value: amount })
      : amount;

  switch (device.role) {
    case "nothing":
      return { sub: t("xray.energy.room.tile.nothing") };
    case "source":
      return {
        value,
        sub: !supplies(device)
          ? t("xray.energy.room.tile.source_home")
          : device.value !== null && device.value < 0
            ? t("xray.energy.room.tile.source_taking")
            : t("xray.energy.room.tile.source"),
      };
    case "not_counted":
      return {
        value,
        sub: device.estimated
          ? t("xray.energy.room.tile.estimated_not_counted")
          : t("xray.energy.room.tile.not_counted"),
      };
    default:
      break;
  }

  if (device.energyOnly) {
    return { sub: t("xray.energy.room.tile.energy_only") };
  }
  if (device.reads) {
    return { value, sub: t("xray.energy.room.tile.power_not_counted") };
  }
  if (value === undefined) {
    return { sub: t(`xray.energy.room.tile.unknown_${when}`) };
  }
  let sub: string | undefined;
  if (device.missing) {
    sub = t(`xray.energy.room.tile.unknown_${when}`);
  } else if (device.estimated) {
    sub = t("xray.energy.room.tile.estimated");
  }
  return { value, sub };
};

/** What a screen reader hears of a device: all of it, in sentences. */
export const deviceLabel = (
  device: EnergyDevice,
  when: EnergyWhen,
  language: string,
  areaName: AreaName,
  t: Translate,
): string => {
  const said = [
    t("xray.energy.room.device.label", { device: device.tile.name }),
  ];
  const value = readingOf(device, when, language);

  if (device.role === "nothing") {
    said.push(t("xray.energy.room.device.nothing"));
    return said.join(" ");
  }
  if (value !== undefined && supplies(device)) {
    // Supply, not use: what it gives the home, or takes, like a battery
    // that charges. Only what gives can be a lower bound.
    let key = "xray.energy.room.device.source_gives";
    if (device.value! < 0) {
      key = "xray.energy.room.device.source_takes";
    } else if (device.atLeast) {
      key = "xray.energy.room.device.source_gives_at_least";
    }
    said.push(t(key, { value }));
  } else if (
    value !== undefined &&
    (device.role === "not_counted" || device.reads)
  ) {
    // A sensor the energy settings do not count reads, it never uses: it
    // can be a stove's heat or a phase of the grid meter.
    said.push(
      device.atLeast
        ? t("xray.energy.room.device.reads_at_least", { value })
        : t("xray.energy.room.device.reads", { value }),
    );
  } else if (value !== undefined) {
    said.push(
      device.atLeast
        ? t("xray.energy.room.device.at_least", { value })
        : t("xray.energy.room.device.value", { value }),
    );
  }
  if (device.estimated) {
    said.push(t("xray.energy.room.device.estimated"));
  }
  if (device.role === "source") {
    said.push(
      t(
        supplies(device)
          ? "xray.energy.room.device.source"
          : "xray.energy.room.device.source_home",
      ),
    );
  } else if (device.role === "not_counted") {
    said.push(t("xray.energy.room.device.not_counted"));
  } else if (device.energyOnly) {
    said.push(t("xray.energy.room.device.energy_only"));
  } else if (device.reads) {
    said.push(t("xray.energy.room.device.power_not_counted"));
  } else if (device.missing) {
    said.push(t(`xray.energy.room.device.unknown_${when}`));
  }
  if (device.partOf !== null) {
    said.push(
      t("xray.energy.room.device.part_of", {
        meter: device.partOf.name,
        area: areaName(device.partOf.area),
      }),
    );
  }
  return said.join(" ");
};

/** Why the room's number is a lower bound, by name. */
const atLeastSentences = (
  reading: EnergyRoomReading,
  language: string,
  t: Translate,
): string[] => {
  const { when } = reading;
  const said: string[] = [];
  const devices = reading.devices
    .filter((device) => device.role === "counted" && device.missing)
    .map((device) => device.tile.name);
  if (devices.length > 0) {
    said.push(
      t(
        `xray.energy.room.side.say_unknown_${when}_${devices.length === 1 ? "one" : "many"}`,
        { devices: listOf(devices, language) },
      ),
    );
  }
  if (reading.restUnknown.length > 0) {
    said.push(
      t(`xray.energy.room.side.say_part_unknown_${when}`, {
        meters: listOf(
          reading.restUnknown.map(({ meter }) => meter.name),
          language,
        ),
      }),
    );
  }
  return said.length > 0
    ? said
    : [t(`xray.energy.room.side.say_at_least_${when}`)];
};

/**
 * What the ghost says beside the room: what stands out, by facts only. When
 * the room's number is a lower bound, it names what has no number: a
 * device here, or a part of a meter here.
 */
export const roomGhost = (
  reading: EnergyRoomReading,
  language: string,
  t: Translate,
): string => {
  const { when, room } = reading;
  if (!reading.setUp) {
    return t("xray.energy.room.side.say_not_set_up");
  }
  if (!room.counted) {
    return room.notCounted > 0
      ? t("xray.energy.room.side.say_not_counted")
      : t(`xray.energy.room.side.say_nothing_${when}`);
  }

  const said: string[] = [];
  if (reading.most) {
    said.push(
      t(`xray.energy.room.side.say_most_${when}`, {
        // What uses it, by the name the energy settings give it.
        device: reading.most.usedAs ?? reading.most.tile.name,
      }),
    );
  } else if (room.value === 0) {
    said.push(t(`xray.energy.room.side.say_off_${when}`));
  }
  if (room.atLeast) {
    said.push(...atLeastSentences(reading, language, t));
  }
  return said.join(" ");
};

const namesOf = (meters: readonly NamedMeter[], language: string) =>
  listOf(
    meters.map((meter) => meter.name),
    language,
  );

const areasOf = (
  meters: readonly NamedMeter[],
  areaName: AreaName,
  language: string,
) =>
  listOf([...new Set(meters.map((meter) => areaName(meter.area)))], language);

/**
 * What is counted once, and where, both ways; and the rest of a meter here
 * that is not known, because a part of it has no number.
 */
export const onceSentences = (
  reading: EnergyRoomReading,
  areaName: AreaName,
  language: string,
  t: Translate,
): string[] => {
  const said: string[] = [];
  for (const { parent, parts } of reading.inside) {
    said.push(
      t(
        `xray.energy.room.side.once_inside_${parts.length === 1 ? "one" : "many"}`,
        {
          parts: namesOf(parts, language),
          parent: parent.name,
          area: areaName(parent.area),
        },
      ),
    );
  }
  for (const { meter, parts } of reading.holds) {
    said.push(
      t(
        `xray.energy.room.side.once_holds_${parts.length === 1 ? "one" : "many"}`,
        {
          meter: meter.name,
          parts: namesOf(parts, language),
          areas: areasOf(parts, areaName, language),
        },
      ),
    );
  }
  for (const { meter, parts } of reading.restUnknown) {
    said.push(
      t(
        `xray.energy.room.side.rest_unknown_${reading.when}_${parts.length === 1 ? "one" : "many"}`,
        {
          meter: meter.name,
          parts: namesOf(parts, language),
          areas: areasOf(parts, areaName, language),
        },
      ),
    );
  }
  return said;
};
