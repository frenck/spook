/**
 * The dashboards a browser can open on: the same ones Home Assistant offers
 * for the default dashboard in a profile.
 */
import { isDashboardPath } from "@spook/shared/browser-dashboard";
import type { HassPanel, LocalizeFunc } from "@spook/shared/hass";

/** Home Assistant's own dashboards, in the order its own picker has them. */
export const BUILT_IN_DASHBOARDS = [
  "home",
  "light",
  "security",
  "climate",
  "energy",
  "maintenance",
];

/** What draws a dashboard somebody made. */
const LOVELACE = "lovelace";

/** A dashboard to pick. */
export interface DashboardChoice {
  /** Its address, without the `/` in front. */
  path: string;
  /** Its name, the way the sidebar shows it. */
  name: string;
}

/**
 * The name the sidebar shows: Home Assistant translates the ones it gives
 * its own pages, and shows a name somebody gave as it is.
 */
export const nameOf = (panel: HassPanel, localize: LocalizeFunc): string =>
  (panel.title && localize(`panel.${panel.title}`)) ||
  panel.title ||
  panel.url_path;

/**
 * A dashboard by the name the sidebar shows, not its address or the title
 * inside its configuration. One this person cannot open has no panel: then
 * what it was called is all there is.
 */
export const dashboardName = (
  panels: Record<string, HassPanel>,
  localize: LocalizeFunc,
  path: string,
  fallback = path,
): string => {
  const panel = panels[path];
  return panel ? nameOf(panel, localize) : fallback;
};

/**
 * Every dashboard this person can open: Home Assistant's own first, the
 * way its picker has them, then the ones somebody made, by name.
 */
export const dashboardChoices = (
  panels: Record<string, HassPanel>,
  localize: LocalizeFunc,
): DashboardChoice[] => {
  const builtIn = BUILT_IN_DASHBOARDS.flatMap((path) => {
    const panel = panels[path];
    return panel ? [{ path, name: nameOf(panel, localize) }] : [];
  });

  // The legacy Overview is only a dashboard while it has a configuration.
  // Without one, Home Assistant opens its own default in its place.
  //
  // Home Assistant takes any address with a `-` in it for a dashboard made
  // in the UI, like one with a `.` or a space. The cookie holds only the
  // plain ones, so the others are not offered: picked, the browser would
  // not open on them.
  const made = Object.values(panels)
    .filter(
      (panel) =>
        panel.component_name === LOVELACE &&
        isDashboardPath(panel.url_path) &&
        (panel.url_path !== LOVELACE || Boolean(panel.config)),
    )
    .map((panel) => ({ path: panel.url_path, name: nameOf(panel, localize) }))
    .sort((one, other) => one.name.localeCompare(other.name));

  return [...builtIn, ...made];
};
