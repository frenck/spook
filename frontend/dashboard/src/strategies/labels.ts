/**
 * The labels dashboard: one section per label, with what carries it.
 * Picked from the new dashboard dialog. Like Home Assistant's areas
 * dashboard, by label instead of by area.
 *
 * Home Assistant writes it in a dashboard as `custom:spook-labels`. That
 * type is forever once shipped, like a tag.
 *
 * Only this class is in the bundle. What it is made of, and its editor, are
 * chunks of their own: see `labels/`.
 */
import type { HomeAssistant } from "@spook/shared/hass";
import { loadTranslations, translationKey } from "@spook/shared/localize";
import { defineDashboardStrategy } from "../registration";
import type { LabelsDashboardConfig } from "./labels/dashboard";

type Made = typeof import("./labels/dashboard");

// There once the dashboard was made the first time: `shouldRegenerate` is
// not async, so it can only ask a chunk that is loaded already.
let made: Made | undefined;

class SpookLabelsDashboardStrategy extends HTMLElement {
  static async generate(config: LabelsDashboardConfig, hass: HomeAssistant) {
    const [chunk, localize] = await Promise.all([
      import("./labels/dashboard"),
      loadTranslations(hass),
    ]);
    made = chunk;
    return chunk.generateLabelsDashboard(
      config,
      hass,
      localize,
      translationKey,
    );
  }

  static shouldRegenerate(
    _config: unknown,
    oldHass: HomeAssistant,
    newHass: HomeAssistant,
  ) {
    return made?.shouldRegenerate(oldHass, newHass) ?? false;
  }

  static async getConfigElement() {
    const { createEditor } = await import("./labels/editor");
    return createEditor({ loadTranslations, translationKey });
  }

  /** Filled in for the dashboard's name and icon in the create dialog. */
  static async getCreateSuggestions(hass: HomeAssistant) {
    const localize = await loadTranslations(hass);
    return {
      title: localize(translationKey("labels_dashboard.title")),
      icon: "spook:view-dashboard-label",
    };
  }
}

export default defineDashboardStrategy({
  type: "spook-labels",
  element: SpookLabelsDashboardStrategy,
  name: "Labels (Spook)",
  description:
    "A section per label, with everything that carries it, like the areas dashboard.",
  documentationURL: "https://spook.boo/labels-dashboard",
});
