/**
 * What Spook's cards and badges all need, whatever they show.
 */

/**
 * Whether a click is a plain one. One with a modifier, or the middle
 * button, is somebody opening a new tab: the link does that by itself.
 */
export const isPlainClick = (event: MouseEvent): boolean =>
  event.button === 0 &&
  !event.metaKey &&
  !event.ctrlKey &&
  !event.shiftKey &&
  !event.altKey;

/**
 * Hides a card or a badge, or shows it again, so it takes no room at all.
 *
 * The way Home Assistant's own cards and badges do it, like its repairs
 * card: the element sets `hidden`, and tells the card or badge around it,
 * which then hides itself. The section closes the gap.
 */
export const setShown = (
  element: HTMLElement,
  kind: "card" | "badge",
  shown: boolean,
): void => {
  if (element.hidden === !shown) {
    return;
  }

  element.hidden = !shown;
  element.dispatchEvent(
    new CustomEvent(`${kind}-visibility-changed`, {
      bubbles: true,
      composed: true,
      detail: { value: shown },
    }),
  );
};

/**
 * Asks Home Assistant to do what a tap or a hold does, the way a card asks:
 * with a `hass-action`, so Home Assistant navigates or opens a dialog
 * itself. It reads `tap_action` or `hold_action` of the config for that.
 */
export const fireAction = (
  element: HTMLElement,
  config: Record<string, unknown>,
  action: "tap" | "hold",
): void => {
  element.dispatchEvent(
    new CustomEvent("hass-action", {
      bubbles: true,
      composed: true,
      detail: { config, action },
    }),
  );
};

/** Asks Home Assistant to do what a tap does. See `fireAction`. */
export const fireTapAction = (
  element: HTMLElement,
  config: Record<string, unknown>,
): void => {
  fireAction(element, config, "tap");
};
