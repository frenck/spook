/**
 * The Energy lens in words: numbers with their unit, what a room says
 * under its number, and the names of the sources. Calm: W under a
 * kilowatt, kW with two decimals, kWh with one.
 */
import type { XrayEnergySource } from "@spook/shared/websocket/xray-energy";
import type { Translate } from "./composables/strings";
import type { EnergyHome, EnergyRoom, EnergyWhen } from "./xray-energy-home";

/** A number and its unit, apart, so the unit can be drawn smaller. */
export interface Amount {
  number: string;
  unit: string;
}

/** A power or an energy, the way the lens shows it. */
export const amountOf = (
  value: number,
  when: EnergyWhen,
  language: string,
): Amount => {
  if (when === "today") {
    return {
      number: new Intl.NumberFormat(language, {
        minimumFractionDigits: 1,
        maximumFractionDigits: 1,
      }).format(value),
      unit: "kWh",
    };
  }

  if (Math.abs(value) < 999.5) {
    return {
      number: new Intl.NumberFormat(language, {
        maximumFractionDigits: 0,
      }).format(value),
      unit: "W",
    };
  }
  return {
    number: new Intl.NumberFormat(language, {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    }).format(value / 1000),
    unit: "kW",
  };
};

/** An amount in one string, for a sentence. */
export const amountText = (
  value: number,
  when: EnergyWhen,
  language: string,
): string => {
  const { number, unit } = amountOf(value, when, language);
  return `${number} ${unit}`;
};

/**
 * What a room says under its number: its share of the home, off, or that
 * nothing is known. Undefined for a room the energy settings do not count.
 */
export const shareSentence = (
  room: EnergyRoom,
  when: EnergyWhen,
  t: Translate,
): string | undefined => {
  if (!room.counted) {
    return undefined;
  }
  if (room.value === null) {
    return t(`xray.energy.tile.unknown_${when}`);
  }
  if (room.value === 0 && !room.atLeast) {
    return t(`xray.energy.tile.zero_${when}`);
  }
  if (room.share === null) {
    return undefined;
  }

  const percent = Math.round(room.share * 100);
  return percent < 1
    ? t(`xray.energy.tile.under_one_${when}`)
    : t(`xray.energy.tile.share_${when}`, { share: percent });
};

/**
 * How many sensors a room has that nothing adds up, under its name. Only
 * for a room the energy settings do not count.
 */
export const sensorsSentence = (
  room: EnergyRoom,
  when: EnergyWhen,
  t: Translate,
): string | undefined =>
  !room.counted && room.notCounted > 0
    ? t(`xray.energy.tile.sensors_${when}`, { count: room.notCounted })
    : undefined;

/**
 * How many of a room's devices are measured, and how many PowerCalc
 * estimates, apart: an estimate is never counted as measured. Without an
 * estimate it reads as it always did. `missing` adds how many of its
 * meters have no number.
 */
export const measuredSentence = (
  room: Pick<EnergyRoom, "measuring" | "estimated" | "devices">,
  t: Translate,
  missing?: { when: EnergyWhen; count: number },
): string => {
  const estimated = room.estimated.size;
  const values = {
    measured: room.measuring.size - estimated,
    devices: room.devices,
    ...(estimated > 0 ? { estimated } : {}),
    ...(missing === undefined ? {} : { count: missing.count }),
  };
  const key = estimated > 0 ? "measured_estimated" : "measured";
  return t(
    missing === undefined
      ? `xray.energy.tile.${key}`
      : `xray.energy.tile.${key}_missing_${missing.when}`,
    values,
  );
};

/**
 * What a row of the list says under its name: how many measure, and how
 * many of its meters have no number.
 */
export const rowSentence = (
  room: EnergyRoom,
  when: EnergyWhen,
  setUp: boolean,
  t: Translate,
): { text: string; tone?: "warn" } => {
  if (room.missing === 0) {
    return footSentence(room, when, setUp, t);
  }
  return {
    text: measuredSentence(room, t, { when, count: room.missing }),
  };
};

/** What a room says at its foot: what is missing, or how many measure. */
export const footSentence = (
  room: EnergyRoom,
  when: EnergyWhen,
  setUp: boolean,
  t: Translate,
): { text: string; tone?: "warn" } => {
  if (room.nothing) {
    return { text: t("xray.energy.tile.nothing") };
  }
  if (room.missing > 0) {
    return {
      text:
        room.missing === 1
          ? t(`xray.energy.tile.missing_${when}_one`)
          : t(`xray.energy.tile.missing_${when}_many`, {
              count: room.missing,
            }),
      tone: "warn",
    };
  }
  // Of either kind: Today a room with only a power sensor says it too.
  if (room.notOnDashboard) {
    return { text: t("xray.energy.tile.not_counted") };
  }
  if (!room.counted && (!setUp || room.notCounted > 0)) {
    return { text: t("xray.energy.tile.not_added_up") };
  }
  return { text: measuredSentence(room, t) };
};

/** The name of a source: its own, or what it is. */
export const sourceName = (
  source: Pick<XrayEnergySource, "type" | "name">,
  t: Translate,
): string => source.name || t(`xray.energy.source.${source.type}`);

/** The names of the sources a list of sensors or statistics belongs to. */
export const missingNames = (
  missing: readonly string[],
  sources: readonly XrayEnergySource[],
  t: Translate,
): string[] => {
  const names = new Set<string>();
  for (const id of missing) {
    const source = sources.find(
      (each) =>
        each.power === id ||
        Object.values(each.power_flows).includes(id) ||
        Object.values(each.energy).includes(id),
    );
    names.add(source ? sourceName(source, t) : id);
  }
  return [...names];
};

/** What the ghost says beside the picture, in Spook's voice. */
export const ghostSentence = (reading: EnergyHome, t: Translate): string => {
  const when = reading.when;
  if (reading.home === null) {
    return t(`xray.energy.side.say_unknown_${when}`);
  }

  const said: string[] = [];
  const [most] = reading.most;
  if (most) {
    said.push(t(`xray.energy.side.say_most_${when}`, { device: most.name }));
  }
  if (reading.nothing.length === 1) {
    said.push(t("xray.energy.side.say_nothing_one"));
  } else if (reading.nothing.length > 1) {
    said.push(
      t("xray.energy.side.say_nothing_many", {
        count: reading.nothing.length,
      }),
    );
  } else {
    said.push(t("xray.energy.side.say_every_room"));
  }
  return said.join(" ");
};
