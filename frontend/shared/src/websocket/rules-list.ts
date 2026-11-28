/**
 * `spook/rules/list`: every rule of Spook, and whether it is on.
 * Administrators only.
 *
 * A rule is one of Spook's repairs. Its name and description are not in the
 * answer: they are strings, `rules.<rule_id>.name` and
 * `rules.<rule_id>.description`, read with `localize`.
 */
import type { HomeAssistant } from "../hass";
import { callSpookCommand } from "./command";

/**
 * The error code of a rules command called before Home Assistant started.
 * Spook is loaded, but sets up its rules only once Home Assistant runs. Ask
 * again later.
 */
export const ERR_NOT_SET_UP = "not_set_up";

/** One rule, the way every rules command describes it. */
export interface SpookRule {
  /** The rule's ID, the name of its repair, like `empty_areas`. */
  rule_id: string;
  /** What the rule looks at, like `automation` or `lovelace`. */
  domain: string;
  /** Whether the rule is on. Every rule is, until somebody switches it off. */
  enabled: boolean;
  /** Its issues that are up and not ignored. */
  open_issues: number;
  /** Its issues that are up and ignored. */
  ignored_issues: number;
  /** Where the documentation explains it, or null when it has none. */
  documentation_url: string | null;
}

/** What `spook/rules/list` answers: every rule, sorted by its ID. */
export interface SpookRules {
  rules: SpookRule[];
}

export const fetchSpookRules = (hass: HomeAssistant): Promise<SpookRules> =>
  callSpookCommand<SpookRules>(hass, "spook/rules/list");
