/**
 * The automations on hold, for the held automations card and badge.
 *
 * Read from the one subscription the page shares with the automation
 * actions feature, so a page with the feature, the card and the badge on it
 * still follows Spook's holds once.
 */
import type { HassEntity, HomeAssistant } from "@spook/shared/hass";
import type { HeldAutomations } from "@spook/shared/websocket/held-automations-subscribe";

// The icons of Spook's two actions, the same as on the automation actions
// feature, from Material Design Icons.
export const ICON_SNOOZE =
  "M23,12H17V10L20.39,6H17V4H23V6L19.62,10H23V12M15,16H9V14L12.39,10H9V8H15V10L11.62,14H15V16M7,20H1V18L4.39,14H1V12H7V14L3.62,18H7V20Z";
export const ICON_TURN_ON_FOR =
  "M15 3H9V1H15V3M13 19C13 20.03 13.26 21 13.71 21.83C13.16 21.94 12.59 22 12 22C7.03 22 3 17.97 3 13S7.03 4 12 4C14.12 4 16.07 4.74 17.62 6L19.04 4.56C19.55 5 20 5.46 20.45 5.97L19.03 7.39C20.26 8.93 21 10.88 21 13C21 13.12 21 13.23 21 13.35C20.36 13.13 19.7 13 19 13C15.69 13 13 15.69 13 19M13 7H11V14H13V7M17 16V22L22 19L17 16Z";

/** One automation on hold, the way the card shows it. */
export interface HeldRow {
  entityId: string;
  name: string;
  /** `off` is a snooze, `on` is turned on for a while. */
  state: "on" | "off";
  /** When it goes back, as Spook sent it: ISO 8601, in UTC. */
  until: string;
}

const nameOf = (stateObj: HassEntity): string => {
  const name = stateObj.attributes.friendly_name;
  return typeof name === "string" && name ? name : stateObj.entity_id;
};

/**
 * The automations on hold, the one that comes back soonest first.
 *
 * Only the ones in the state they are held in, the rule the automation
 * actions feature follows too. Spook writes a hold down a moment before it
 * moves the automation, and one that was away when its time came stays
 * written down until it is back: neither is on hold the way the card
 * means it. And one woken from the card leaves the list the moment it is
 * on, not a moment later when Spook says so.
 */
export const heldRows = (
  hass: HomeAssistant,
  held: HeldAutomations,
): HeldRow[] =>
  Object.entries(held)
    .flatMap(([entityId, holding]) => {
      const stateObj = hass.states[entityId];
      if (!stateObj || stateObj.state !== holding.state) {
        return [];
      }

      return [
        {
          entityId,
          name: nameOf(stateObj),
          state: holding.state,
          until: holding.until,
        },
      ];
    })
    .sort(
      (first, second) =>
        Date.parse(first.until) - Date.parse(second.until) ||
        first.name.localeCompare(second.name),
    );

/**
 * Ends a hold now: wakes a snoozed automation, or turns one off that was on
 * for a while.
 *
 * With the plain `automation.turn_on` and `automation.turn_off`. Spook
 * reads somebody putting a held automation back as the end of the hold,
 * and drops it from its books: nothing is put back later, and the card and
 * the tiles hear of it. That is the same thing a person at the toggle does.
 *
 * Turned off without stopping what it is doing, the way Spook turns it off
 * when the time is up: ending early is the same thing, sooner. A failure
 * shows in a toast, Home Assistant does that by itself.
 */
export const endHold = (
  hass: HomeAssistant,
  row: Pick<HeldRow, "entityId" | "state">,
): Promise<unknown> =>
  row.state === "off"
    ? hass.callService("automation", "turn_on", {}, { entity_id: row.entityId })
    : hass.callService(
        "automation",
        "turn_off",
        { stop_actions: false },
        { entity_id: row.entityId },
      );
