/**
 * `spook/editor/web_send`: hands a ticket to a window of VS Code for the
 * Web that this user has connected. Administrators only.
 */
import type { HomeAssistant } from "../hass";
import { callSpookCommand } from "./command";

export const sendSpookHandoff = (
  hass: Pick<HomeAssistant, "callWS">,
  session: string,
  ticket: string,
): Promise<unknown> =>
  callSpookCommand(hass, "spook/editor/web_send", { session, ticket });
