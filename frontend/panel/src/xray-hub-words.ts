/**
 * The words of a hub under the What uses it lens: what leans on what is
 * behind it, a line per place, and how much of the home that is.
 *
 * Never a forecast: no "would not start", no "would keep working". Only
 * what the answer backs: what a place names, and what it does with it.
 * Counts are "Label: count", the panel has no plural forms.
 */
import type { Translate } from "./composables/strings";
import { shareBand, type HubReading, type HubRow } from "./xray-hub";
import type { ImpactGroupKey } from "./xray-impact";

/** At most this many names in a line, before "and others". */
const NAMES_SAID = 3;

const listOf = (
  parts: readonly string[],
  language: string,
  type: "conjunction" | "unit",
): string => new Intl.ListFormat(language, { type }).format(parts);

/** A few names of many, then "and others": never a cut sentence. */
export const someNames = (
  names: readonly string[],
  language: string,
  t: Translate,
): string =>
  names.length > NAMES_SAID
    ? t("xray.uses.hub.and_others", {
        names: listOf(names.slice(0, NAMES_SAID), language, "unit"),
      })
    : listOf(names, language, "conjunction");

/** How a place reaches what is behind the hub. */
const howSentence = (
  row: HubRow,
  deviceName: (deviceId: string) => string,
  language: string,
  t: Translate,
): string => {
  const { place } = row;
  const parts: string[] = [];

  if (place.through.length > 0) {
    parts.push(
      t("xray.uses.device.how.through", {
        ways: listOf(
          place.through.map((way) =>
            t(`xray.uses.device.way.${way.kind}`, { name: way.name }),
          ),
          language,
          "conjunction",
        ),
      }),
    );
  } else if ((place.devices ?? []).length > 0) {
    parts.push(
      t("xray.uses.device.how.entities", {
        names: someNames((place.devices ?? []).map(deviceName), language, t),
      }),
    );
  }

  return listOf(parts, language, "unit");
};

/**
 * The line under a place's name: its kind and what behind the hub it
 * names, how much of what it reaches through a room is behind it, its
 * other roles, whether it names the hub too, and whether it is working.
 */
export const hubRowSentence = (
  row: HubRow,
  group: ImpactGroupKey | "reached" | "elsewhere",
  hubName: string,
  deviceName: (deviceId: string) => string,
  language: string,
  t: Translate,
): string => {
  const sentences = [
    t("xray.uses.device.line", {
      kind: t(`xray.uses.device.kind.${row.kind}`),
      how: howSentence(row, deviceName, language, t),
    }),
  ];

  // A dashboard says how many it shows: its names stop at a few.
  if (row.kind === "dashboard" && row.place.devices !== undefined) {
    sentences.push(
      t("xray.uses.hub.shows_behind", { count: row.place.devices.length }),
    );
  }
  if (row.place.behind !== undefined && row.place.of !== undefined) {
    sentences.push(
      t("xray.uses.hub.share", {
        behind: row.place.behind,
        of: row.place.of,
      }),
    );
  }
  if (row.also.length > 0) {
    sentences.push(
      t("xray.uses.device.also", {
        roles: listOf(
          row.also.map((role) => t(`xray.uses.device.roles.${role}`)),
          language,
          "conjunction",
        ),
      }),
    );
  }
  if (row.namesHub) {
    sentences.push(t("xray.uses.hub.names_hub", { device: hubName }));
  }
  if (group === "names") {
    sentences.push(t("xray.uses.device.how_unknown"));
  }
  if (row.place.off) {
    sentences.push(t(`xray.uses.device.off.${row.place.off}`));
  }

  return sentences.join(" ");
};

/**
 * The first words beside a hub: how much of the home talks through it, and
 * how many places lean on it. Its side says them, and so does a room with
 * the hub picked.
 */
export const hubGhostSentence = (
  reading: HubReading,
  name: string,
  t: Translate,
): string =>
  `${t(`xray.uses.hub.say.${shareBand(reading.behind, reading.home)}`, { device: name })} ${t("xray.uses.hub.places", { count: reading.places })}`;
