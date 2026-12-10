/**
 * The words and icons of one device under the What uses it lens: a line per
 * place that says its kind and how it reaches the device, the groups, and
 * what the ghost says.
 *
 * Never a word the answer does not back: no trigger in words, no chain
 * through a group, no "if it stops". Counts are "Label: count", the panel
 * has no plural forms.
 */
import type { XrayPlaceKind } from "@spook/shared/websocket/xray-usage-counts";
import type { Translate } from "./composables/strings";
import type { ImpactGroupKey, ImpactReading, ImpactRow } from "./xray-impact";
import {
  AUTOMATION_ACTION_ICON,
  AUTOMATION_CONDITION_ICON,
  AUTOMATION_TRIGGER_ICON,
  type Icon,
} from "./spook-icons";
import { kindsSentence } from "./xray-uses-words";

/** Each group's icon: Spook's own for the parts of an automation. */
export const GROUP_ICONS: Record<ImpactGroupKey, Icon> = {
  starts: AUTOMATION_TRIGGER_ICON,
  checks: AUTOMATION_CONDITION_ICON,
  does: AUTOMATION_ACTION_ICON,
  shows: "i-mdi-view-dashboard-outline",
  builds: "i-mdi-function-variant",
  names: "i-mdi-tag-text-outline",
};

/** Each kind of place, the way the rest of the panel draws it. */
export const PLACE_ICONS: Record<XrayPlaceKind, Icon> = {
  automation: "i-mdi-robot-outline",
  script: "i-mdi-script-text-outline",
  scene: "i-mdi-palette-outline",
  group: "i-mdi-google-circles-communities",
  helper: "i-mdi-function-variant",
  template: "i-mdi-code-braces",
  dashboard: "i-mdi-view-dashboard-outline",
};

const listOf = (
  parts: readonly string[],
  language: string,
  type: "conjunction" | "unit",
): string => new Intl.ListFormat(language, { type }).format(parts);

/**
 * How a place reaches the device: the entities it names, the device
 * itself, or the areas, floors and labels it reaches it through.
 */
export const howSentence = (
  row: ImpactRow,
  entityName: (entityId: string) => string,
  language: string,
  t: Translate,
): string => {
  const { place } = row;
  const parts: string[] = [];

  if (place.entities.length > 0) {
    parts.push(
      t("xray.uses.device.how.entities", {
        names: listOf(place.entities.map(entityName), language, "conjunction"),
      }),
    );
  }
  if (place.device) {
    parts.push(t("xray.uses.device.how.device"));
  }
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
  }

  return listOf(parts, language, "unit");
};

/**
 * The line under a place's name: its kind and how it reaches the device,
 * the roles it has besides, whether it is working, and for one that only
 * names it, that how it uses it is not told.
 */
export const rowSentence = (
  row: ImpactRow,
  group: ImpactGroupKey,
  entityName: (entityId: string) => string,
  language: string,
  t: Translate,
): string => {
  const sentences = [
    t("xray.uses.device.line", {
      kind: t(`xray.uses.device.kind.${row.kind}`),
      how: howSentence(row, entityName, language, t),
    }),
  ];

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
  if (group === "names") {
    sentences.push(t("xray.uses.device.how_unknown"));
  }
  if (row.place.off) {
    sentences.push(t(`xray.uses.device.off.${row.place.off}`));
  }

  return sentences.join(" ");
};

/**
 * What the ghost says: what uses it, kind by kind. Found nowhere stands
 * alone, the way the whole home says it: not the same as unused.
 */
export const deviceGhostSentence = (
  reading: ImpactReading,
  language: string,
  t: Translate,
): string => {
  const kinds = kindsSentence(reading.kinds, language, t);
  return kinds === undefined
    ? t("xray.uses.side.nowhere_short")
    : t("xray.uses.side.used_by", { kinds });
};
