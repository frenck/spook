/**
 * `spook/exclusions/make_label`: makes Spook's label again, after somebody
 * removed it. Administrators only.
 *
 * Spook never does that by itself. A label that is there is left as it is,
 * and its ID answered. A gone one is made the way Spook makes it at setup,
 * in the language of the house, or a label by that name is taken as
 * Spook's.
 *
 * Home Assistant makes a label's ID from its name. Made again under the
 * same name, it gets the old ID back if no other label took it. In another
 * language it gets a new one, and Spook goes by that from now on. Either
 * way, the old label went off everything that carried it when it was
 * removed: nothing is excluded until somebody puts the new one on
 * something. Ask `spook/exclusions/list` for what carries it, which also
 * covers a label that was taken as Spook's and carries things already.
 *
 * Fails with `not_set_up` until Home Assistant started, like the rules
 * commands, and with `no_label_name` when Spook has no name to give it.
 */
import type { HomeAssistant } from "../hass";
import { callSpookCommand } from "./command";

/** The error code of a label Spook has no name for: its strings did not load. */
export const ERR_NO_LABEL_NAME = "no_label_name";

/** What `spook/exclusions/make_label` answers. */
export interface SpookMadeExclusionLabel {
  /** The ID of Spook's label, the one that was there or the one made now. */
  label_id: string;
}

export const makeSpookExclusionLabel = (
  hass: HomeAssistant,
): Promise<SpookMadeExclusionLabel> =>
  callSpookCommand<SpookMadeExclusionLabel>(
    hass,
    "spook/exclusions/make_label",
  );
