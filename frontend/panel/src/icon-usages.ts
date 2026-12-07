/**
 * Where an icon is used, for the Icons tab: what `spook/icons/usages`
 * answers, put in the order a person reads it.
 *
 * Spook already counts an old name of a `my:` icon as a use of that icon,
 * with what was written under `as`. So a rename shows the places that keep
 * drawing it under the old name, and a delete the places that draw nothing
 * after.
 */
import {
  ICON_USAGE_KINDS,
  type IconUsage,
  type IconUsageKind,
  type IconUsages,
} from "@spook/shared/websocket/icons-usages";
import type { HomeAssistant } from "@spook/shared/hass";

/** An icon for each kind of place. Named here, so the bundle has them. */
export const ICON_USAGE_ICONS: Record<IconUsageKind, string> = {
  dashboard: "i-mdi-view-dashboard-outline",
  sidebar: "i-mdi-dock-left",
  automation: "i-mdi-robot-outline",
  script: "i-mdi-script-text-outline",
  entity: "i-mdi-shape-outline",
  helper: "i-mdi-tools",
  zone: "i-mdi-map-marker-radius-outline",
  area: "i-mdi-sofa-outline",
  floor: "i-mdi-home-floor-1",
  label: "i-mdi-label-outline",
  category: "i-mdi-folder-outline",
  customize: "i-mdi-file-code-outline",
  customize_domain: "i-mdi-file-code-outline",
};

const rank = (kind: IconUsageKind) => {
  const index = ICON_USAGE_KINDS.indexOf(kind);
  return index === -1 ? ICON_USAGE_KINDS.length : index;
};

/** The places an icon is used in: by kind, then by name. */
export const usagesOf = (
  usages: IconUsages | undefined,
  icon: string,
): IconUsage[] =>
  [...(usages?.icons[icon] ?? [])].sort(
    (a, b) =>
      rank(a.kind) - rank(b.kind) ||
      a.name.localeCompare(b.name) ||
      (a.where ?? "").localeCompare(b.where ?? ""),
  );

/** Every icon something in the home uses, for the filter. */
export const iconsInUse = (usages: IconUsages | undefined): Set<string> =>
  new Set(
    Object.entries(usages?.icons ?? {})
      .filter(([, found]) => found.length > 0)
      .map(([icon]) => icon),
  );

/** The old names these places use the icon by, each once. */
export const oldNamesUsed = (usages: readonly IconUsage[]): string[] => [
  ...new Set(usages.flatMap((usage) => (usage.as ? [usage.as] : []))),
];

/**
 * The places that use an icon by this old name, like `my:ship`. Read the
 * way Spook reads what was written: the prefix and the name, anything
 * after a second colon dropped.
 */
export const usagesOfOldName = (
  usages: readonly IconUsage[],
  oldName: string,
): IconUsage[] =>
  usages.filter((usage) => {
    if (!usage.as) {
      return false;
    }

    const [prefix, name] = usage.as.trim().split(":");
    return `${prefix}:${name}` === oldName;
  });

/**
 * Where to go for a place: a page of the panel, or one of Home Assistant.
 * An entity and a helper open their settings on top of the page you are
 * on, so they go by ID.
 */
export type UsageWay =
  { panel: string } | { entity: string; path: string } | { path: string };

export const wayToUsage = (usage: IconUsage): UsageWay | undefined => {
  if (usage.kind === "sidebar") {
    return { panel: "/settings?section=sidebar" };
  }

  if (!usage.edit_url) {
    return undefined;
  }

  if (usage.kind === "entity" || usage.kind === "helper") {
    return { entity: usage.id, path: usage.edit_url };
  }
  return { path: usage.edit_url };
};

/**
 * What a person knows a place by. An item of the sidebar that Home
 * Assistant made has a key for a title, like `history`, which the sidebar
 * translates: so does this, the way the Sidebar page does.
 */
export const usageName = (
  hass: Pick<HomeAssistant, "localize">,
  usage: IconUsage,
): string =>
  usage.kind === "sidebar"
    ? hass.localize(`panel.${usage.name}`) || usage.name
    : usage.name;
