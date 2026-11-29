/**
 * `spook/exclusions/remove`: takes one thing off Spook's own exclusion
 * list. Administrators only.
 *
 * Only off the list: something that carries Spook's label stays excluded
 * until the label comes off it too. One that is not on the list is no
 * error. A kind Spook does not know fails with `invalid_format`.
 *
 * Fails with `not_set_up` until Home Assistant started, like the rules
 * commands.
 */
import type { HomeAssistant } from "../hass";
import { callSpookCommand } from "./command";
import type {
  SpookExclusionKind,
  SpookExclusionsAnswer,
} from "./exclusions-list";

/** Resolves with what is excluded now, the way `spook/exclusions/list` does. */
export const removeSpookExclusion = (
  hass: HomeAssistant,
  kind: SpookExclusionKind,
  thingId: string,
): Promise<SpookExclusionsAnswer> =>
  callSpookCommand<SpookExclusionsAnswer>(hass, "spook/exclusions/remove", {
    kind,
    thing_id: thingId,
  });
