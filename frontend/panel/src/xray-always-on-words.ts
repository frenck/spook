/**
 * Always on in words: watts and kWh a day, and why I cannot tell yet, one
 * sentence for each reason the backend gives. Never money, never what to
 * do: what is always on, and how sure I am of it.
 */
import type { XrayAlwaysOnReason } from "@spook/shared/websocket/xray-always-on";
import type { XrayEnergySource } from "@spook/shared/websocket/xray-energy";
import type { Translate } from "./composables/strings";
import type {
  AlwaysOnDevice,
  AlwaysOnHome,
  AlwaysOnRoom,
} from "./xray-always-on";
import {
  amountOf,
  amountText,
  measuredSentence,
  type Amount,
} from "./xray-energy-words";

/** Watts the way the lens shows power: W under a kilowatt, else kW. */
export const wattsOf = (watts: number, language: string) =>
  amountOf(watts, "now", language);

/** Watts in one string, for a sentence. */
export const wattsText = (watts: number, language: string): string =>
  amountText(watts, "now", language);

/** What it comes to in a day: one decimal, and under 0.1 says so. */
export const kwhADayText = (
  kwh: number,
  language: string,
  t: Translate,
): string =>
  kwh < 0.1
    ? t("xray.energy.always_on.under_tenth")
    : t("xray.energy.always_on.kwh_a_day", {
        value: new Intl.NumberFormat(language, {
          minimumFractionDigits: 1,
          maximumFractionDigits: 1,
        }).format(kwh),
      });

/** A day of the week, like Monday 8 December, from an ISO date. */
export const dayText = (date: string, language: string): string =>
  new Intl.DateTimeFormat(language, {
    weekday: "long",
    day: "numeric",
    month: "long",
    // An ISO date is midnight in UTC: read it there, or it is a day off.
    timeZone: "UTC",
  }).format(new Date(`${date}T00:00:00Z`));

/**
 * Why I cannot tell yet, in one sentence. `from` is the day a new one can
 * tell; `parts` the names of the sources the home misses hours of.
 */
export const reasonSentence = (
  reason: XrayAlwaysOnReason,
  options: {
    from: string | null;
    parts: readonly string[];
    language: string;
    /** The lows of the week: an unsteady one says how far they move. */
    lows?: readonly (number | null)[];
  },
  t: Translate,
): string => {
  const known = (options.lows ?? []).filter((low) => low !== null);
  if (reason === "unsteady" && known.length >= 2) {
    return t("xray.energy.always_on.reason.unsteady_range", {
      low: wattsText(Math.min(...known), options.language),
      high: wattsText(Math.max(...known), options.language),
    });
  }
  if (reason === "too_new" && options.from !== null) {
    return t("xray.energy.always_on.reason.too_new", {
      date: dayText(options.from, options.language),
    });
  }
  if (reason === "too_new") {
    return t("xray.energy.always_on.reason.too_new_no_date");
  }
  if (reason === "home_parts_missing") {
    return t("xray.energy.always_on.reason.home_parts_missing", {
      parts: partsText(options.parts, options.language),
    });
  }
  return t(`xray.energy.always_on.reason.${reason}`);
};

/** Parts in one list the way the language says it: the sun and the battery. */
export const partsText = (parts: readonly string[], language: string): string =>
  new Intl.ListFormat(language, { style: "long", type: "conjunction" }).format(
    parts,
  );

/**
 * The sources the home misses hours of, the way a sentence names them:
 * "the sun", not "The sun". A source with a name of its own keeps it.
 */
export const homeParts = (
  reading: Pick<AlwaysOnHome, "homeMissing">,
  sources: readonly XrayEnergySource[],
  t: Translate,
): string[] => {
  const names = new Set<string>();
  for (const id of reading.homeMissing) {
    const source = sources.find(
      (each) =>
        each.power === id ||
        Object.values(each.power_flows).includes(id) ||
        Object.values(each.energy).includes(id),
    );
    if (source === undefined) {
      names.add(id);
    } else {
      names.add(source.name || t(`xray.energy.always_on.part.${source.type}`));
    }
  }
  return [...names];
};

/**
 * The biggest one, in one sentence or two. The biggest overall leads, even
 * when the person said it belongs on: then it says so, and names the
 * biggest one nobody said that of after it. `keys` are the home's or a
 * room's.
 */
const biggestSaid = (
  devices: readonly AlwaysOnDevice[],
  keys: { most: string; meant: string },
  language: string,
  t: Translate,
): string | undefined => {
  const measured = devices
    .filter((device) => device.reason === null && (device.watts ?? 0) > 0)
    .sort((one, other) => (other.watts ?? 0) - (one.watts ?? 0));
  const [biggest] = measured;
  if (biggest === undefined) {
    return undefined;
  }

  const said = {
    device: biggest.name,
    watts: wattsText(biggest.watts ?? 0, language),
  };
  if (!biggest.meantOn) {
    return t(keys.most, said);
  }

  const next = measured.find((device) => !device.meantOn);
  const sentences = [t(keys.meant, said)];
  if (next !== undefined) {
    sentences.push(
      t("xray.energy.always_on.say_next", {
        device: next.name,
        watts: wattsText(next.watts ?? 0, language),
      }),
    );
  }
  return sentences.join(" ");
};

/** A piece of a row: the watts in it are drawn in the colour. */
export interface RowPiece {
  text: string;
  watts?: boolean;
}

// Stands in for the watts while the sentence is translated, so the row
// can draw them in the colour wherever the language puts them.
// A private-use character: no translation holds one, and JSON leaves it be.
const WATTS_MARK = "\uE000";

const withWatts = (
  key: string,
  values: Record<string, string>,
  watts: string,
  t: Translate,
): RowPiece[] => {
  const marked = t(key, { watts: WATTS_MARK, ...values });
  if (!marked.includes(WATTS_MARK)) {
    return [{ text: t(key, { watts, ...values }) }];
  }

  const pieces: RowPiece[] = [];
  marked.split(WATTS_MARK).forEach((text, index) => {
    if (index > 0) {
      pieces.push({ text: watts, watts: true });
    }
    if (text) {
      pieces.push({ text });
    }
  });
  return pieces;
};

/** What a row of a device says under its name, in pieces. */
export const deviceRowPieces = (
  device: AlwaysOnDevice,
  language: string,
  t: Translate,
): RowPiece[] => {
  if (device.reason !== null) {
    return [
      {
        text: reasonSentence(
          device.reason,
          { from: device.from, parts: [], language, lows: device.lows },
          t,
        ),
      },
    ];
  }
  if (device.watts === null) {
    return device.meantOn
      ? [{ text: t("xray.energy.always_on.meant_row_unknown") }]
      : [];
  }

  const watts = wattsText(device.watts, language);
  const pieces = device.meantOn
    ? withWatts("xray.energy.always_on.meant_row", {}, watts, t)
    : withWatts(
        "xray.energy.always_on.device_row",
        { kwh: kwhADayText(device.kwhADay ?? 0, language, t) },
        watts,
        t,
      );
  // A number of PowerCalc's says so wherever it shows.
  return device.estimated
    ? [...pieces, { text: ` ${t("xray.energy.always_on.estimated_row")}` }]
    : pieces;
};

/** What a row of a device says under its name. */
export const deviceRow = (
  device: AlwaysOnDevice,
  language: string,
  t: Translate,
): string =>
  deviceRowPieces(device, language, t)
    .map((piece) => piece.text)
    .join("");

/** What the ghost says beside the picture, in Spook's voice. */
export const homeGhost = (
  reading: AlwaysOnHome,
  devices: readonly AlwaysOnDevice[],
  language: string,
  t: Translate,
  parts: readonly string[],
): string => {
  // The biggest one first: why the home has no number is said under it.
  const biggest = biggestSaid(
    devices,
    {
      most: "xray.energy.always_on.say_biggest",
      meant: "xray.energy.always_on.say_biggest_meant",
    },
    language,
    t,
  );
  if (biggest !== undefined) {
    return biggest;
  }

  const { home } = reading;
  if (home.reason !== null) {
    return t("xray.energy.always_on.say_unknown", {
      reason: reasonSentence(
        home.reason,
        { from: home.from, parts, language },
        t,
      ),
    });
  }
  // A meter on no device can place watts with no device to name.
  if (reading.placed !== null && reading.placed > 0) {
    return t("xray.energy.always_on.say_placed", {
      watts: wattsText(reading.placed, language),
    });
  }
  return t("xray.energy.always_on.say_none");
};

/**
 * Why a room that counts has no number, in one sentence: its own reason,
 * or how many of its meters cannot tell yet. Undefined when neither says.
 */
export const roomCannotTell = (
  room: AlwaysOnRoom,
  language: string,
  t: Translate,
): string | undefined => {
  if (room.reason !== null) {
    return reasonSentence(
      room.reason,
      { from: room.from, parts: [], language },
      t,
    );
  }
  if (room.cannotTell.size > 0) {
    return t("xray.energy.always_on.tile.cannot_tell_count", {
      count: room.cannotTell.size,
    });
  }
  return undefined;
};

/**
 * What leads a room, under its name: how many of its devices measure, and
 * apart how many PowerCalc estimates. Without an estimate it reads as it
 * always did.
 */
export const roomLead = (room: AlwaysOnRoom, t: Translate): string => {
  const estimated = room.room.estimated.size;
  const values = {
    measured: room.room.measuring.size - estimated,
    devices: room.room.devices,
  };
  return estimated > 0
    ? t("xray.energy.always_on.room.lead_estimated", { ...values, estimated })
    : t("xray.energy.always_on.room.lead", values);
};

/** What the ghost says beside one room. */
export const roomGhost = (
  room: AlwaysOnRoom,
  devices: readonly AlwaysOnDevice[],
  language: string,
  t: Translate,
): string => {
  if (!room.room.counted) {
    return t("xray.energy.always_on.room.say_nothing");
  }
  if (room.watts === null) {
    return t("xray.energy.always_on.room.say_unknown", {
      reason: roomCannotTell(room, language, t) ?? "",
    }).trim();
  }

  const biggest = biggestSaid(
    devices,
    {
      most: "xray.energy.always_on.room.say_most",
      meant: "xray.energy.always_on.room.say_most_meant",
    },
    language,
    t,
  );
  if (biggest !== undefined) {
    return biggest;
  }

  // No device to name, and still a number: a meter on no device, like an
  // energy helper, counts in the room. Nothing always on is only for 0 W.
  return room.watts === 0
    ? t("xray.energy.always_on.room.say_zero")
    : t("xray.energy.always_on.room.say_value", {
        watts: wattsText(room.watts, language),
      });
};

/** What a room says on its tile, and in its row of the list. */
export interface AlwaysOnRoomWords {
  /** Its watts, when it has a number. */
  amount: Amount | undefined;
  /** Under its bar: kWh a day, or nothing always on. */
  line: string | undefined;
  /** At its foot: how many measure, or why I cannot tell yet. */
  foot: { text: string; tone?: "warn" };
  /** All of it in one sentence, for a screen reader. */
  label: string;
}

export const roomWords = (
  room: AlwaysOnRoom,
  name: string,
  setUp: boolean,
  language: string,
  t: Translate,
): AlwaysOnRoomWords => {
  const { counted } = room.room;
  const amount =
    counted && room.watts !== null ? wattsOf(room.watts, language) : undefined;

  // Every tile that measures says something under its name: a number, 0 W
  // with nothing always on, why I cannot tell, or that the energy
  // dashboard does not count it. Never a tile left open. A number with a
  // part missing says so: no bound either way, so no "at least".
  let line: string | undefined;
  if (counted && room.watts !== null && room.partMissing) {
    line = t("xray.energy.always_on.tile.line_part_missing", {
      kwh: kwhADayText(room.kwhADay ?? 0, language, t),
    });
  } else if (counted && room.watts !== null) {
    line =
      room.watts === 0
        ? t("xray.energy.always_on.tile.nothing_on")
        : kwhADayText(room.kwhADay ?? 0, language, t);
  } else if (!counted && !room.room.nothing) {
    line = t("xray.energy.always_on.tile.not_counted");
  }

  let foot: AlwaysOnRoomWords["foot"];
  if (room.room.nothing) {
    foot = { text: t("xray.energy.tile.nothing") };
  } else if (counted && room.watts === null) {
    // No number: say why. The backend answers every room it counts, so
    // without a reason it is its meters that cannot tell yet.
    const why = roomCannotTell(room, language, t);
    foot = {
      text:
        why === undefined
          ? t("xray.energy.always_on.room.tile_cannot_tell")
          : t("xray.energy.always_on.tile.cannot_tell", { reason: why }),
      tone: "warn",
    };
  } else if (!counted && (!setUp || room.room.notCounted > 0)) {
    foot = { text: t("xray.energy.tile.not_added_up") };
  } else {
    foot = { text: measuredSentence(room.room, t) };
  }

  const said = [name];
  if (amount && room.watts !== null) {
    said.push(
      t("xray.energy.always_on.tile.label_value", {
        value: wattsText(room.watts, language),
      }),
    );
  }
  if (line) {
    said.push(line);
  }
  said.push(foot.text);

  return { amount, line, foot, label: said.join(". ") };
};

/** What a device says on its tile inside a room, under its name. */
export interface AlwaysOnTileWords {
  value: string | undefined;
  sub: string | undefined;
  /** It is always on, and nobody said it is meant to be: drawn in the colour. */
  always: boolean;
  /** I cannot tell yet: drawn orange, with words. */
  unsure: boolean;
  label: string;
}

/**
 * A device in a room through Always on. `role` is how the energy settings
 * count it; `device` what is always on of it, when they count it.
 */
export const roomDeviceWords = (
  name: string,
  role: "counted" | "source" | "not_counted" | "nothing",
  device: AlwaysOnDevice | undefined,
  language: string,
  t: Translate,
): AlwaysOnTileWords => {
  let value: string | undefined;
  let sub: string | undefined;
  let detail: string | undefined;
  let always = false;
  let unsure = false;

  if (role === "counted" && device?.reason) {
    sub = t("xray.energy.always_on.room.tile_cannot_tell");
    detail = reasonSentence(
      device.reason,
      { from: device.from, parts: [], language, lows: device.lows },
      t,
    );
    unsure = true;
  } else if (role === "counted" && (device?.watts ?? null) === null) {
    // No answer for it yet, like new energy settings before the week that
    // has them: not a confirmed 0 W.
    sub = t("xray.energy.always_on.room.tile_cannot_tell");
  } else if (role === "counted" && device?.watts) {
    value = t("xray.energy.always_on.room.tile_value", {
      watts: wattsText(device.watts, language),
    });
    sub = device.meantOn
      ? t("xray.energy.always_on.room.tile_meant")
      : kwhADayText(device.kwhADay ?? 0, language, t);
    always = !device.meantOn;
  } else if (role === "counted") {
    sub = t("xray.energy.always_on.room.tile_off");
  } else if (role === "source") {
    sub = t("xray.energy.room.tile.source");
  } else if (role === "not_counted") {
    sub = t("xray.energy.room.tile.not_counted");
  } else {
    sub = t("xray.energy.room.tile.nothing");
  }

  // Its number is PowerCalc's: the label says so, the tile has no room.
  const estimate =
    value !== undefined && device?.estimated
      ? t("xray.energy.always_on.estimated_row")
      : undefined;
  return {
    value,
    sub,
    always,
    unsure,
    label: [name, value, sub, detail, estimate].filter(Boolean).join(". "),
  };
};
