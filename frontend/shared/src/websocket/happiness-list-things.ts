/**
 * `spook/happiness/list_things`: what Spook's happiness costs per thing,
 * and why. Administrators only, like the happiness: it names every
 * automation, dashboard and entity something is wrong with.
 *
 * Only Spook's own rules that count are in it: the checks about one thing.
 * Ignored issues cost nothing and are left out. Not followed live: ask
 * again on an event of `spook/happiness/subscribe`.
 */
import type { HomeAssistant } from "../hass";
import { callSpookCommand } from "./command";

/** One finding of a rule on a thing, and why it is not there. */
export interface HappinessThingFinding {
  /** What the rule found, like the entity ID an automation points at. */
  finding: string;
  /** Renamed, from Spook's rename log: what to, and when. */
  renamed_to: string | null;
  renamed_at: string | null;
  /** Removed, from the entity registry's record of deleting it: when. */
  removed_at: string | null;
}

/** One rule that hits a thing. */
export interface HappinessThingCheck {
  /** The key of the check, as in the happiness. */
  check: string;
  /** The issues it filed on this thing, as the issue registry knows them. */
  issue_ids: string[];
  /**
   * How many things this rule hits, this one included. The rule passes
   * once none are left, so with more than one, fixing this one alone does
   * not move the number yet.
   */
  things: number;
  findings: HappinessThingFinding[];
}

/** A thing, by the kind and ID its issues are filed under. */
export interface HappinessThing {
  /** Like `entity`, `area` or `dashboard`: the kinds Spook's list keeps out. */
  kind: string;
  thing_id: string;
  /** In the order of the catalogue. */
  checks: HappinessThingCheck[];
}

export interface HappinessThings {
  things: HappinessThing[];
}

export const fetchHappinessThings = (
  hass: HomeAssistant,
): Promise<HappinessThings> =>
  callSpookCommand<HappinessThings>(hass, "spook/happiness/list_things");
