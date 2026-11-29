/**
 * `spook/exclusions/list`: Spook's label, and what carries it.
 * Administrators only.
 *
 * What carries the label is left out of Spook's rules that are
 * `excludable`. Listed is only what carries it itself: an entity in a
 * labelled area, or of a labelled device, is left out too, and not listed.
 *
 * Fails with `not_set_up` until Home Assistant started, like the rules
 * commands.
 */
import type { HomeAssistant } from "../hass";
import { callSpookCommand } from "./command";

/** What `spook/exclusions/list` answers, every list sorted. */
export interface SpookExclusions {
  /**
   * The ID of Spook's label, or null while it does not exist, like after
   * somebody removed it, and nothing carries it then. Spook does not make
   * it again by itself: `spook/exclusions/make_label` does.
   */
  label_id: string | null;
  /** The entity IDs of the entities that carry it. */
  entities: string[];
  /** The IDs of the devices that carry it. */
  devices: string[];
  /** The IDs of the areas that carry it. */
  areas: string[];
}

export const fetchSpookExclusions = (
  hass: HomeAssistant,
): Promise<SpookExclusions> =>
  callSpookCommand<SpookExclusions>(hass, "spook/exclusions/list");
