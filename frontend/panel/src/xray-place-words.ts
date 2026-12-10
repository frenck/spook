/**
 * The words of one automation or script under the What uses it lens: what
 * starts it, what it checks, what it changes, room by room, and what that
 * leans on.
 *
 * Names and roles only: the answer has no trigger or action of its own, so
 * no "is pressed", no "off", no "to 10%". Never a forecast either: no
 * "would not start". Counts are "Label: count", never inside a sentence:
 * the panel has no plural forms.
 */
import type { XrayReachRole } from "@spook/shared/websocket/xray-reach";
import type { Translate } from "./composables/strings";
import { shareBand } from "./xray-hub";
import { someNames } from "./xray-hub-words";
import {
  PLACE_ROLES,
  type PlaceDevice,
  type PlaceHub,
  type PlaceLooseEntity,
  type PlaceReading,
  type PlaceRoom,
} from "./xray-place";

/** The mark of each role: its own icon, never colour alone. */
export const ROLE_ICONS: Record<XrayReachRole, string> = {
  starts: "i-mdi-play",
  checks: "i-mdi-eye-outline",
  does: "i-mdi-lightning-bolt",
};

/**
 * What it does with one thing, in the words of this page, where "it" is the
 * automation or script: the device page's "Acts on it" would say the device
 * acts on it.
 */
export const roleWords = (
  roles: readonly XrayReachRole[],
  t: Translate,
): string =>
  roles.map((role) => t(`xray.uses.place.row_roles.${role}`)).join(" · ");

/** What a device row says: what it does with it, and how it gets there. */
export const deviceLine = (row: PlaceDevice, t: Translate): string =>
  [
    row.roles.length > 0
      ? roleWords(row.roles, t)
      : t("xray.uses.device.how_unknown"),
    ...(row.stepped ? [t("xray.uses.place.stepped")] : []),
  ].join(" · ");

/** What a row of an entity without a device says, or that it is gone. */
export const looseLine = (entity: PlaceLooseEntity, t: Translate): string => {
  if (!entity.known) {
    return t("xray.uses.place.gone_entity");
  }

  return entity.roles.length > 0
    ? roleWords(entity.roles, t)
    : t("xray.uses.device.how_unknown");
};

/** What starts it, or what it checks: a few names, then "and others". */
export const namesLine = (
  names: readonly string[],
  language: string,
  t: Translate,
): string | undefined =>
  names.length > 0 ? someNames(names, language, t) : undefined;

/** What it changes, the way the strip says it: how many, in how many rooms. */
export const changesLine = (reading: PlaceReading, t: Translate): string =>
  reading.changesRooms > 0
    ? [
        t("xray.uses.place.things", { count: reading.changes }),
        t("xray.uses.place.rooms", { count: reading.changesRooms }),
      ].join(" ")
    : t("xray.uses.place.things", { count: reading.changes });

/** The head: how many devices, in how many rooms. */
export const headLine = (reading: PlaceReading, t: Translate): string =>
  [
    t("xray.uses.place.devices", {
      count: reading.devices.length + reading.outside.length,
    }),
    t("xray.uses.place.rooms", { count: reading.roomCount }),
  ].join(" ");

/** What it does in one room, a sentence per role, each with a few names. */
export const roomSentence = (
  room: PlaceRoom,
  language: string,
  t: Translate,
): string =>
  PLACE_ROLES.flatMap((role) => {
    const names = room.devices
      .filter((row) => row.roles.includes(role))
      .map((row) => row.device.name);
    return names.length > 0
      ? [
          t(`xray.uses.place.role.${role}`, {
            names: someNames(names, language, t),
          }),
        ]
      : [];
  }).join(" ");

/**
 * What leans on one hub, in the role labels of this page: how many of what
 * starts it, what it checks and what it changes are behind it, then how
 * many devices in all. Two lines, the counts never inside a sentence.
 *
 * The labels are the room sentences', with a count where the names go:
 * "Starts it: 1." reads the same as "Starts it: Remote."
 */
export const hubLines = (hub: PlaceHub, t: Translate): string[] => {
  const roles = PLACE_ROLES.filter((role) => hub.roles[role] > 0).map((role) =>
    t(`xray.uses.place.role.${role}`, { names: String(hub.roles[role]) }),
  );
  return [
    ...(roles.length > 0 ? [roles.join(" ")] : []),
    t("xray.uses.place.devices", { count: hub.devices }),
  ];
};

/**
 * The ghost: how much of what it touches talks through its busiest hub,
 * in the bands of a hub's own page. Nothing on a hub says so, plainly.
 */
export const ghostSentence = (
  reading: PlaceReading,
  hubName: (hub: PlaceHub) => string,
  t: Translate,
): string => {
  const touched = reading.devices.length + reading.outside.length;
  const busiest = reading.hubs[0];
  // Helpers and other things without a device are named too, so not nothing.
  if (touched === 0 && reading.loose.length === 0) {
    return t("xray.uses.place.say.nothing");
  }
  if (!busiest) {
    return t("xray.uses.place.say.no_hub");
  }
  // All of them is not "most": the bands of a hub's page end below it.
  if (busiest.devices >= touched) {
    return t("xray.uses.place.say.all", { device: hubName(busiest) });
  }
  return t(`xray.uses.place.say.${shareBand(busiest.devices, touched)}`, {
    device: hubName(busiest),
  });
};

/** Why part of it is worked out only when it runs, one sentence each. */
export const unsureSentence = (reason: string, t: Translate): string => {
  const known = [
    "template_not_read",
    "worked_out_when_it_runs",
    "goes_through_many",
    "not_loaded",
    "calls_worked_out",
  ];
  return known.includes(reason)
    ? t(`xray.uses.place.unsure.${reason}`)
    : t("xray.uses.place.unsure.other");
};
