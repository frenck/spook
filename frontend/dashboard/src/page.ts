/**
 * Finding the way in the page of Home Assistant. Every page loads this file,
 * so it imports nothing but types.
 */
import type { HomeAssistant } from "@spook/shared/hass";

/** Home Assistant as the page has it now, once there is one. */
export const getHass = (): HomeAssistant | undefined =>
  document.querySelector<HTMLElement & { hass?: HomeAssistant }>(
    "home-assistant",
  )?.hass;

/** The element whose shadow root holds this one. None at the top. */
export const hostOf = (element: Element): Element | undefined => {
  const root = element.getRootNode();
  return root instanceof ShadowRoot ? root.host : undefined;
};
