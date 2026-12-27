/**
 * `spook/editor/studio_send`: hands a ticket for a saved document to a window
 * of Studio Code Server, or to the next one that connects. Administrators
 * only.
 */
import type { HomeAssistant } from "../hass";
import { callSpookCommand } from "./command";

export const sendSpookHandoffToStudio = (
  hass: Pick<HomeAssistant, "callWS">,
  ticket: string,
  session?: string,
): Promise<unknown> =>
  callSpookCommand(hass, "spook/editor/studio_send", {
    ticket,
    ...(session === undefined ? {} : { session }),
  });
