/**
 * `spook/issues/owners`: what each of Spook's issues is about, to keep that
 * thing out. Administrators only.
 *
 * By the issue ID Home Assistant knows the issue by, as `repairs/list_issues`
 * gives it. The kind and ID are what `spook/exclusions/add` takes: passing
 * them on keeps that one thing out, nothing wider, and its issue goes once
 * Spook has looked again. Per issue, not per rule: a template made in the
 * UI is a `config_entry`, one from YAML an `entity`, in the same rule.
 *
 * Only for the issues filed since Spook started, which is every issue Home
 * Assistant shows. An issue of a rule that files one issue for everything
 * it finds is not in the answer: there is nothing to keep out.
 *
 * Fails with `not_set_up` until Home Assistant started, like the rules
 * commands.
 */
import type { HomeAssistant } from "../hass";
import { callSpookCommand } from "./command";
import type { SpookExclusionKind } from "./exclusions-list";

/** What one issue is about. */
export interface SpookIssueOwner {
  kind: SpookExclusionKind;
  /** The ID Home Assistant knows it by, like `automation.hallway`. */
  thing_id: string;
}

/** What `spook/issues/owners` answers. */
export interface SpookIssueOwners {
  /** By issue ID. */
  owners: Record<string, SpookIssueOwner>;
}

export const fetchSpookIssueOwners = (
  hass: HomeAssistant,
): Promise<SpookIssueOwners> =>
  callSpookCommand<SpookIssueOwners>(hass, "spook/issues/owners");
