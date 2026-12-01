/** What the pages of the panel get from Home Assistant. */
import type { HomeAssistant } from "@spook/shared/hass";
import { inject, type InjectionKey, type ShallowRef } from "vue";

declare global {
  interface Window {
    /**
     * Home Assistant's element around the iframe a panel runs in, set on the
     * window that holds the iframe. It takes navigation for the main window,
     * the way the frontend's own `custom-panel` entry uses it.
     */
    customPanel?: HTMLElement & {
      navigate(path: string, options?: { replace?: boolean }): void;
    };
  }
}

/** The newest `hass`, replaced every time Home Assistant sends one. */
export const HASS: InjectionKey<ShallowRef<HomeAssistant>> = Symbol("hass");

/** Where Nuxt UI puts its toasts and overlays: inside `<spook-panel>`. */
export const PORTAL: InjectionKey<HTMLElement> = Symbol("portal");

export const useHass = (): ShallowRef<HomeAssistant> => {
  const hass = inject(HASS);
  if (!hass) {
    throw new Error("The panel needs `hass`, from the <spook-panel> element");
  }
  return hass;
};

/**
 * Opens a page of Home Assistant itself, like Settings, Repairs, in the main
 * window rather than inside the panel's iframe. False when the panel does
 * not run in Home Assistant, like in `npm run dev`.
 */
export const navigateInHomeAssistant = (path: string): boolean => {
  const customPanel =
    window.parent === window ? undefined : window.parent.customPanel;
  if (!customPanel) {
    return false;
  }

  customPanel.navigate(path);
  return true;
};

/**
 * Opens Home Assistant's more info dialog of an entity, on its settings,
 * in the main window. False when the panel does not run in Home Assistant.
 */
export const openEntitySettingsInHomeAssistant = (
  entityId: string,
): boolean => {
  const customPanel =
    window.parent === window ? undefined : window.parent.customPanel;
  if (!customPanel) {
    return false;
  }

  // Home Assistant opens the dialog for this event, wherever on its page
  // it comes from. Made by the main window, as its own events are.
  customPanel.dispatchEvent(
    new (window.parent as typeof window).CustomEvent("hass-more-info", {
      bubbles: true,
      composed: true,
      detail: { entityId, view: "settings" },
    }),
  );
  return true;
};
