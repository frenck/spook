/** `spook/editor/compatibility`: what an editor can use. Administrators only. */
import type { HomeAssistant } from "../hass";
import { callSpookCommand } from "./command";

export interface EditorCompatibility {
  version: string;
  homeassistant_min: string;
  protocol_min: number;
  protocol_max: number;
  protocol: number | null;
  reason: "home_assistant_too_old" | "client_too_old" | "server_too_old" | null;
  capabilities: string[];
}

export const checkEditorCompatibility = (
  hass: HomeAssistant,
  editor: { version: string; protocol_min: number; protocol_max: number },
): Promise<EditorCompatibility> =>
  callSpookCommand<EditorCompatibility>(
    hass,
    "spook/editor/compatibility",
    editor,
  );
