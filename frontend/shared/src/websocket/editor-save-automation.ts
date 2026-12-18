/** Save against the revision read on opening a managed automation. */
import type { HomeAssistant } from "../hass";
import { callSpookCommand } from "./command";
import type { AutomationDocument } from "./editor-open-automation";

export interface AutomationSave {
  revision: string;
  loaded: boolean;
  load_error: string | null;
}

export const saveAutomation = (
  hass: HomeAssistant,
  { key, revision, config }: AutomationDocument,
): Promise<AutomationSave> =>
  callSpookCommand<AutomationSave>(hass, "spook/editor/save_automation", {
    key,
    revision,
    config,
  });
