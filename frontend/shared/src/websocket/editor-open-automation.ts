/** Open a managed automation on a negotiated editor connection. */
import type { HomeAssistant } from "../hass";
import { callSpookCommand } from "./command";

export interface AutomationDocument {
  key: string;
  config: Record<string, unknown>;
  revision: string;
  ownership: "managed";
}

export const openAutomation = (
  hass: HomeAssistant,
  entityId: string,
): Promise<AutomationDocument> =>
  callSpookCommand<AutomationDocument>(hass, "spook/editor/open_automation", {
    entity_id: entityId,
  });
