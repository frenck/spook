/**
 * How Spook's counting badges look: like Home Assistant's own badges, from
 * the same variables. Each badge colours its own icon.
 */
import { css } from "lit";

// A badge to press lists what it counts. Focused, it gets an outline with
// a gap: apart from the border, also in a theme that draws borders in the
// primary colour, and kept by forced colours, which drop shadows. Comments
// stay out of the styles below: they ship in the bundle.
export const badgeStyles = css`
  :host {
    display: block;
  }
  :host([hidden]) {
    display: none;
  }
  .badge {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: var(--ha-space-2, 8px);
    height: var(--ha-badge-size, 36px);
    min-width: var(--ha-badge-size, 36px);
    padding: 0 12px;
    box-sizing: border-box;
    border-radius: var(
      --ha-badge-border-radius,
      calc(var(--ha-badge-size, 36px) / 2)
    );
    background: var(--ha-card-background, var(--card-background-color, white));
    backdrop-filter: var(--ha-card-backdrop-filter, none);
    border-width: var(--ha-card-border-width, 1px);
    border-style: solid;
    border-color: var(--ha-card-border-color, var(--divider-color, #e0e0e0));
    box-shadow: var(--ha-card-box-shadow, none);
  }
  .badge[role="button"] {
    cursor: pointer;
    -webkit-tap-highlight-color: transparent;
  }
  .badge[role="button"]:focus-visible {
    outline: 2px solid var(--primary-color);
    outline-offset: 2px;
  }
  .icon {
    --mdc-icon-size: var(--ha-badge-icon-size, 18px);
    width: var(--ha-badge-icon-size, 18px);
    height: var(--ha-badge-icon-size, 18px);
    margin-inline-start: -4px;
  }
  .content {
    color: var(--primary-text-color);
    font-size: var(--ha-badge-font-size, var(--ha-font-size-s, 12px));
    font-weight: var(--ha-font-weight-medium, 500);
    line-height: var(--ha-line-height-condensed, 1.2);
    letter-spacing: 0.1px;
    white-space: nowrap;
  }
`;
