/**
 * `spook/exclusions/label`: which label is Spook's. Open to everybody.
 *
 * What carries a label is in every user's frontend already, in `hass`. Only
 * which label is Spook's is not, and a card on a dashboard needs it for
 * everybody in the house. By ID: the name is the user's to change.
 *
 * Known from the moment Spook is loaded, also while Home Assistant starts.
 */
import type { HomeAssistant } from "../hass";
import { callSpookCommand } from "./command";

/** What `spook/exclusions/label` answers. */
export interface SpookExclusionLabel {
  /**
   * The ID of Spook's label, or null while it does not exist, like after
   * somebody removed it. Nothing is excluded then.
   */
  label_id: string | null;
}

export const fetchSpookExclusionLabel = (
  hass: HomeAssistant,
): Promise<SpookExclusionLabel> =>
  callSpookCommand<SpookExclusionLabel>(hass, "spook/exclusions/label");
