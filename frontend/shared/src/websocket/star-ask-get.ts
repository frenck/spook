/**
 * `spook/star_ask/get`: what the panel needs to know to ask for a star on
 * GitHub, or not. Administrators only, like the panel.
 *
 * About the user who asks. The first call for a user is the first time
 * they opened the panel, and the answer says so: ask it once a page shows,
 * not on the side.
 */
import type { HomeAssistant } from "../hass";
import { callSpookCommand } from "./command";

export interface SpookStarAsk {
  /** When this user first opened the panel, in ISO 8601 with its time zone. */
  first_seen: string;
  /** Whether this user answered the ask: a star or a no thanks, the same. */
  answered: boolean;
  /** Since when Spook is installed, in ISO 8601. Null when nobody knows. */
  installed: string | null;
}

export const fetchSpookStarAsk = (
  hass: Pick<HomeAssistant, "callWS">,
): Promise<SpookStarAsk> =>
  callSpookCommand<SpookStarAsk>(hass, "spook/star_ask/get");
