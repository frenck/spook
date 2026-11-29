/**
 * `spook/exclusions/add`: puts one thing on Spook's own exclusion list.
 * Administrators only.
 *
 * By kind, and the ID Home Assistant knows it by: a dashboard by its URL
 * path, a config entry by its ID. A blueprint as `domain:path`, a dashboard
 * resource as `type|target`, a folder in `www` by its name: the ID the one
 * rule about it files its issue under. An ID that nothing has is allowed: an
 * entity can be there only some of the time. One that is on the list
 * already is left as it is. A kind Spook does not know fails with
 * `invalid_format`.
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
export const addSpookExclusion = (
  hass: HomeAssistant,
  kind: SpookExclusionKind,
  thingId: string,
): Promise<SpookExclusionsAnswer> =>
  callSpookCommand<SpookExclusionsAnswer>(hass, "spook/exclusions/add", {
    kind,
    thing_id: thingId,
  });
