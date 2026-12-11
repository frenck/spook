/**
 * What the What uses it lens says, in words. Found nowhere is said plainly:
 * a fact of what Spook can read, never a warning, and never a reason to
 * remove anything.
 */
import {
  XRAY_PLACE_KINDS,
  type XrayPlaceKind,
  type XrayPlaceKinds,
} from "@spook/shared/websocket/xray-usage-counts";
import type { Translate } from "./composables/strings";
import type { UsedThing, UsesHome, UsesRoom } from "./xray-uses";

/*
 * Every count is a label and its number, like "automations: 7", never a
 * plural made in code: a language with three or four plural forms, or a
 * case after "by", reads it right as it is.
 */

/** Like "automations: 7". */
export const kindCount = (
  kind: XrayPlaceKind,
  count: number,
  t: Translate,
): string => t(`xray.uses.kinds.${kind}`, { count });

/** The label of a kind, like "Automations" under its number. */
export const kindName = (kind: XrayPlaceKind, t: Translate): string =>
  t(`xray.uses.kind_names.${kind}`);

/** A place by its name, with its kind: "Map (dashboard)". */
export const placeName = (
  place: { kind: XrayPlaceKind; name: string },
  t: Translate,
): string => t(`xray.uses.named.${place.kind}`, { name: place.name });

/** The kinds that occur, in the order Spook says them, with their count. */
export const kindsIn = (
  kinds: XrayPlaceKinds,
): { kind: XrayPlaceKind; count: number }[] =>
  XRAY_PLACE_KINDS.flatMap((kind) => {
    const count = kinds[kind] ?? 0;
    return count > 0 ? [{ kind, count }] : [];
  });

/**
 * Like "automations: 7, scripts: 2, scenes: 1", in the language of the
 * user. Undefined when nothing uses it.
 */
export const kindsSentence = (
  kinds: XrayPlaceKinds,
  language: string,
  t: Translate,
): string | undefined => {
  const parts = kindsIn(kinds).map(({ kind, count }) =>
    kindCount(kind, count, t),
  );
  if (parts.length === 0) {
    return undefined;
  }

  return new Intl.ListFormat(language, { type: "unit" }).format(parts);
};

/**
 * The line at the foot of a room: what uses something in it first, then
 * how many of its things are found nowhere. Neutral, like the rest.
 */
export const roomSentence = (
  room: UsesRoom,
  language: string,
  t: Translate,
): string => {
  const kinds = kindsSentence(room.kinds, language, t);
  const parts: string[] = [];
  if (kinds !== undefined) {
    parts.push(t("xray.uses.tile.used_by", { kinds }));
  } else if (room.used > 0) {
    // No room yet: nothing names it, but its things can be named one by one.
    parts.push(t("xray.uses.tile.used_devices", { count: room.used }));
  } else {
    parts.push(t("xray.uses.tile.nothing"));
  }

  if (room.nowhere > 0) {
    parts.push(t("xray.uses.tile.nowhere", { count: room.nowhere }));
  }
  return parts.join(" · ");
};

/**
 * What a thing is used by, as a sentence: "Used by automations: 7, scenes:
 * 1." A hub also says how many places name a device behind it, apart.
 */
export const thingSentence = (
  thing: UsedThing,
  language: string,
  t: Translate,
): string => {
  const kinds = kindsSentence(thing.kinds, language, t);
  if (kinds === undefined) {
    return thing.behind > 0
      ? t("xray.uses.side.behind_short", { count: thing.behind })
      : t("xray.uses.side.nowhere_short");
  }

  const used = t("xray.uses.side.used_by", { kinds });
  return thing.behind > 0
    ? `${used} ${t("xray.uses.room.device.behind_also", { count: thing.behind })}`
    : used;
};

/** A thing and its room, like "Ceiling light, Living room". */
export const thingTitle = (thing: UsedThing, t: Translate): string =>
  thing.area === null
    ? thing.device.name
    : t("xray.uses.side.thing_in", {
        device: thing.device.name,
        area: thing.area.name,
      });

/** Where the ghost speaks: the whole home, one floor or one room. */
export type UsesScope = "home" | "floor" | "room";

// The words of each scope: on a floor or in a room, "your devices" would
// be more than the page shows.
const SCOPE_KEYS: Record<UsesScope, string> = {
  home: "xray.uses.side",
  floor: "xray.uses.floor",
  room: "xray.uses.room",
};

/** What the ghost says about the whole home, a floor or a room. */
export const ghostSentence = (
  reading: UsesHome,
  t: Translate,
  scope: UsesScope = "home",
): string => {
  const said: string[] = [];
  const own = SCOPE_KEYS[scope];

  const [most] = reading.most;
  if (most) {
    // What uses it is in the list right below: here only the name.
    said.push(t("xray.uses.side.say_most", { device: most.device.name }));
  } else {
    said.push(t(`${own}.say_nothing`));
  }

  if (reading.nowhere.length === 1) {
    said.push(t("xray.uses.side.say_nowhere_one"));
  } else if (reading.nowhere.length > 1) {
    said.push(
      t("xray.uses.side.say_nowhere_many", { count: reading.nowhere.length }),
    );
  } else if (most) {
    said.push(t(`${own}.say_every`));
  }

  return said.join(" ");
};

/** Up to three names, and how many more: "Printer, Fridge and 9 more". */
export const someNames = (
  names: readonly string[],
  language: string,
  t: Translate,
): string => {
  const shown = names.slice(0, 3);
  const more = names.length - shown.length;
  return new Intl.ListFormat(language, {
    style: "long",
    type: "conjunction",
  }).format(
    more > 0 ? [...shown, t("xray.uses.side.more", { count: more })] : shown,
  );
};
