/**
 * The Spook dashboard: how Spook feels about the home, and what needs
 * somebody. Picked from the new dashboard dialog, with nothing to set.
 *
 * Home Assistant writes it in a dashboard as `custom:spook`. That type is
 * forever once shipped, like a tag.
 */
import type { HomeAssistant } from "@spook/shared/hass";
import { defineDashboardStrategy } from "../registration";
import { dashboardConfig } from "./spook/layouts";

class SpookDashboardStrategy extends HTMLElement {
  /** Nothing to set, so editing goes straight to taking control. */
  static noEditor = true;

  static async generate(_config: unknown, hass: HomeAssistant) {
    return dashboardConfig(hass);
  }

  /**
   * Never made again while it is open: nothing in it comes from the home.
   * Every card follows the home by itself. A new language shows in the
   * titles from the next time the dashboard loads.
   */
  static shouldRegenerate() {
    return false;
  }

  /** Filled in for the dashboard's name and icon in the create dialog. */
  static getCreateSuggestions() {
    // Not Spook's own ghost icon: the sidebar shows this on every page,
    // also when the dashboard elements are switched off, and Spook's icons
    // with them.
    return { title: "Spook", icon: "mdi:ghost" };
  }
}

export default defineDashboardStrategy({
  type: "spook",
  element: SpookDashboardStrategy,
  name: "Spook",
  description:
    "How Spook feels about your home, and what needs you: repairs, failed integrations, devices that dropped off, batteries and held automations. Nothing to set up.",
  documentationURL: "https://spook.boo/spook-dashboard",
});
