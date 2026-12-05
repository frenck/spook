/**
 * `spook/sessions/remove`: removes one session or long-lived access token,
 * of any user. Whoever used it is signed out on the spot. Administrators
 * only.
 *
 * Fails with `current_session` for the session that asks: signing out ends
 * that one. With `not_allowed` for a system token, and `not_found` for an
 * ID nobody has, like one removed in another tab.
 */
import type { HomeAssistant } from "../hass";
import { callSpookCommand } from "./command";
import type { SpookSessions } from "./sessions-list";

/** Resolves with every user's sessions as they are now. */
export const removeSpookSession = (
  hass: Pick<HomeAssistant, "callWS">,
  tokenId: string,
): Promise<SpookSessions> =>
  callSpookCommand<SpookSessions>(hass, "spook/sessions/remove", {
    token_id: tokenId,
  });
