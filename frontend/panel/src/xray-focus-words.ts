/**
 * What X-ray says about one thing, in whole sentences: the walk home as a
 * screen reader hears it, what I tell beside it, and since when a device
 * is not reachable, in the time of the person looking.
 */
import type { HomeAssistant } from "@spook/shared/hass";
import { timeOptionsOf } from "@spook/shared/time";
import type { XrayUnavailableSince } from "@spook/shared/websocket/xray-focus";
import type { XrayOverview } from "@spook/shared/websocket/xray-overview";
import type { Translate } from "./composables/strings";
import type { FocusRead, FocusStop } from "./xray-focus";

export interface FocusNames {
  /** An area, or No room yet for null. */
  area: (id: string | null) => string;
  /** The floor of an area, if it is on one. */
  floorOf: (id: string | null) => string | undefined;
  /** The icon of an area, if it has one. */
  iconOf: (id: string | null) => string | null;
}

export const focusNames = (
  overview: XrayOverview,
  t: Translate,
): FocusNames => {
  const areas = new Map(overview.areas.map((area) => [area.id, area]));
  const floors = new Map(overview.floors.map((floor) => [floor.id, floor]));
  return {
    area: (id) =>
      id === null ? t("xray.room.door.no_room") : (areas.get(id)?.name ?? id),
    floorOf: (id) => {
      const floor = id === null ? null : areas.get(id)?.floor;
      return floor ? floors.get(floor)?.name : undefined;
    },
    iconOf: (id) => (id === null ? null : (areas.get(id)?.icon ?? null)),
  };
};

// ---------------------------------------------------------------------------
// Since when.
// ---------------------------------------------------------------------------

const DAY = 24 * 60 * 60 * 1000;

/** The calendar day of a moment in a time zone, as a count of days. */
const dayNumber = (moment: Date, timeZone: string): number => {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "numeric",
    day: "numeric",
  }).formatToParts(moment);
  const part = (type: string) =>
    Number(parts.find((each) => each.type === type)?.value);
  return Date.UTC(part("year"), part("month") - 1, part("day")) / DAY;
};

/**
 * A moment the way the rest of the panel would say it to this person:
 * the time alone today, "yesterday" and the time, the weekday within a
 * week, and the date further back. Their language, time zone and clock.
 */
export const momentWords = (
  at: string,
  hass: Pick<HomeAssistant, "locale" | "config" | "language">,
  now: Date = new Date(),
): string => {
  const moment = new Date(at);
  const language = hass.locale.language || hass.language || "en";
  const options = timeOptionsOf(hass as HomeAssistant);
  const timeZone = options.timeZone ?? "UTC";
  const time = new Intl.DateTimeFormat(language, {
    ...options,
    hour: "numeric",
    minute: "2-digit",
  }).format(moment);

  const daysAgo = dayNumber(now, timeZone) - dayNumber(moment, timeZone);
  if (daysAgo <= 0) {
    return time;
  }
  if (daysAgo === 1) {
    const yesterday = new Intl.RelativeTimeFormat(language, {
      numeric: "auto",
    }).format(-1, "day");
    return `${yesterday}, ${time}`;
  }
  if (daysAgo < 7) {
    return new Intl.DateTimeFormat(language, {
      ...options,
      weekday: "long",
      hour: "numeric",
      minute: "2-digit",
    }).format(moment);
  }
  const sameYear =
    new Intl.DateTimeFormat("en-US", { timeZone, year: "numeric" }).format(
      moment,
    ) ===
    new Intl.DateTimeFormat("en-US", { timeZone, year: "numeric" }).format(now);
  return new Intl.DateTimeFormat(language, {
    ...options,
    day: "numeric",
    month: "short",
    year: sameYear ? undefined : "numeric",
    hour: "numeric",
    minute: "2-digit",
  }).format(moment);
};

/**
 * Since when a device is not reachable, in one sentence: since the moment
 * when it is known exactly, at least since it when it is not, and without
 * one when nobody knows yet.
 */
export const sinceWords = (
  since: XrayUnavailableSince | null,
  when: (at: string) => string,
  t: Translate,
): string => {
  if (since?.at) {
    return since.exact
      ? t("xray.focus.since.exact", { when: when(since.at) })
      : t("xray.focus.since.at_least", { when: when(since.at) });
  }
  return t("xray.focus.since.unknown");
};

/** The short line under a tile that is not reachable. */
export const sinceLine = (
  since: XrayUnavailableSince | null,
  when: (at: string) => string,
  t: Translate,
): string => {
  if (since?.at) {
    return since.exact
      ? t("xray.focus.tile.since", { when: when(since.at) })
      : t("xray.focus.tile.at_least", { when: when(since.at) });
  }
  return t("xray.room.tile.unreachable");
};

// ---------------------------------------------------------------------------
// The walk, in words.
// ---------------------------------------------------------------------------

/** A stop of the walk, as one sentence of the ordered list. */
export const stopSentence = (
  stops: readonly FocusStop[],
  index: number,
  names: FocusNames,
  t: Translate,
): string => {
  const stop = stops[index]!;
  const where = stop.area === null ? "_no_room" : "";
  const values = { device: stop.name, area: names.area(stop.area) };
  if (index === 0 || stop.via === undefined) {
    return t(`xray.focus.walk.picked${where}`, values);
  }
  const from = stops[index - 1]!.name;
  return t(`xray.focus.walk.${stop.via}${where}`, { ...values, from });
};

/**
 * What I tell about the way home, beside the picture: one sentence a step,
 * how many steps it is, and where it goes on over another network.
 *
 * `measuredBetween` says its network measured something in between. A
 * device Home Assistant talks to itself can still go over an access point
 * on its Wi-Fi: then something is in between, only no hub of Home
 * Assistant.
 */
export const walkSummary = (
  read: FocusRead,
  names: FocusNames,
  t: Translate,
  list: (items: string[]) => string,
  measuredBetween = false,
): string[] => {
  const stops = read.stops;
  const [picked] = stops;
  if (!picked) {
    return [];
  }

  const said: string[] = [];
  if (stops.length === 1 && !read.beyond) {
    said.push(
      t(
        measuredBetween
          ? "xray.focus.say.itself_measured"
          : "xray.focus.say.itself",
        { device: picked.name },
      ),
    );
  }
  stops.slice(1).forEach((stop, index) => {
    const from = stops[index]!;
    const where = stop.area === null ? "_no_room" : "";
    const values = {
      device: from.name,
      hub: stop.name,
      area: names.area(stop.area),
    };
    if (stop.via === "part_of") {
      said.push(t(`xray.focus.say.part_of${where}`, values));
    } else if (index === 0) {
      said.push(t(`xray.focus.say.first${where}`, values));
    } else {
      said.push(t(`xray.focus.say.next${where}`, values));
    }
  });
  // One step says itself.
  if (stops.length > 2) {
    said.push(t("xray.focus.say.steps", { count: stops.length - 1 }));
  }

  if (read.beyond) {
    const last = stops[stops.length - 1]!;
    const integration =
      read.beyond.twin.integration_name ?? read.beyond.twin.integration;
    const further = read.beyond.stops.map((stop) => stop.name);
    if (further.length > 0) {
      said.push(
        t("xray.focus.say.goes_on", {
          device: last.name,
          integration: integration ?? "",
          list: list(further),
        }),
      );
    }
  }
  return said;
};

/**
 * What a tile says: the line under its name, and what a screen reader
 * hears, every mark it has in words.
 */
export const stopWords = (
  stop: FocusStop,
  when: (at: string) => string,
  t: Translate,
): { sub: string | undefined; label: string } => {
  const { mark, device } = stop;
  const label = [t("xray.room.device.label", { device: stop.name })];
  let sub: string | undefined;

  if (mark === "unreachable") {
    sub = sinceLine(stop.unavailableSince, when, t);
    label.push(sinceWords(stop.unavailableSince, when, t));
  } else if (mark === "off") {
    sub = t("xray.room.tile.off");
    label.push(t("xray.room.device.off"));
  } else if (mark === "low") {
    sub =
      device.battery === null
        ? t("xray.room.tile.low_no_level")
        : t("xray.room.tile.low", { level: device.battery });
    label.push(
      device.battery === null
        ? t("xray.room.device.low_no_level")
        : t("xray.room.device.low", { level: device.battery }),
    );
  } else if (stop.behind > 0) {
    sub =
      stop.behind === 1
        ? t("xray.room.tile.hub_one")
        : t("xray.room.tile.hub_many", { count: stop.behind });
  } else if (device.kind === "hub") {
    sub = t("xray.focus.tile.hub");
  }

  if (stop.behind > 0) {
    label.push(
      stop.behind === 1
        ? t("xray.room.device.hub_one")
        : t("xray.room.device.hub_many", { count: stop.behind }),
    );
  } else if (device.kind === "hub") {
    label.push(t("xray.focus.device.hub"));
  }

  if (device.same_as.length > 0) {
    label.push(
      t("xray.room.device.twin", { count: device.same_as.length + 1 }),
    );
  }
  return { sub, label: label.join(" ") };
};

/**
 * The note at the end of a device's side when nothing in Home Assistant
 * connects through it: nothing has it as its hub. Its network can still
 * pass others on over it, like an access point: then the sentence says
 * whose sense it is, and what the network says, in the same breath.
 */
export const aloneSentence = (
  network: { passes_on: boolean; clients_without_device: number } | undefined,
  /** Undefined when its network cannot say how many: see `onOrBehind`. */
  onOrBehind: number | undefined,
  t: Translate,
): string => {
  // Clients with no device are only counted, so no line of theirs makes
  // their access point pass on: the count says it does.
  if (!network?.passes_on && !network?.clients_without_device) {
    return t("xray.focus.side.alone");
  }
  return onOrBehind
    ? t("xray.focus.side.alone_network", { count: onOrBehind })
    : t("xray.focus.side.alone_passes_on");
};
