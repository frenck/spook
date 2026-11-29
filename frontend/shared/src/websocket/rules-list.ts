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
import type { SpookExclusionKind } from "./exclusions-list";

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
  /**
   * Whether things can be kept out of it, by Spook's own list or its
   * label: true for a rule about entities or areas. The label does not
   * reach every one of them, like an alert, which has no registry entry to
   * carry it. Known for a rule that does not run too.
   */
  excludable: boolean;
  /**
   * The kinds on Spook's own list that keep things out of it: what its
   * issues are filed under, and what that is in. A rule about automations
   * says `["entity", "device", "area", "floor"]`, one about dashboards
   * `["dashboard"]`. In the order the kinds are listed in
   * `SpookExclusionKind`. Empty when `excludable` is false.
   */
  excluded_by: SpookExclusionKind[];
  /** Whether it runs, and when not, why not. */
  state: SpookRuleState;
  /**
   * Whether a look of it runs, or waits for its turn to. Never for a rule
   * that does not run.
   */
  looking: boolean;
  /**
   * How its last look went, or null when it has not looked yet. Always null
   * for a rule that does not run: how it looked before says nothing about
   * now.
   */
  last_look: SpookLastLook | null;
}

/**
 * Whether a rule runs: `set_up` does, `switched_off` and `failed_to_set_up`
 * do not.
 */
export type SpookRuleState = "set_up" | "switched_off" | "failed_to_set_up";

/**
 * How a look went: `fine`, `failed` with an error, or `could_not_look`,
 * when something it needs to tell right from wrong is not there. A look
 * that failed or could not look keeps what the rule reported before.
 * `nothing_to_look_at` went fine on a home with none of what the rule
 * reads, like no dashboard of its own: it cleans up like `fine` does.
 */
export type SpookLookOutcome =
  "fine" | "failed" | "could_not_look" | "nothing_to_look_at";

/** How the last look of a rule went. */
export interface SpookLastLook {
  /** When it ended, in ISO 8601, in UTC. */
  finished: string;
  outcome: SpookLookOutcome;
  /**
   * For `failed`, the type of the error, like `KeyError`, never its
   * message. For `could_not_look`, Spook's reason, in English: it is not
   * translated. Null for `fine` and `nothing_to_look_at`.
   */
  detail: string | null;
  /**
   * How many things Spook's label kept out of this look: they had a
   * finding, and got no issue. Counted per thing, not per issue. A rule
   * whose every finding is excluded looks `fine` with this above zero,
   * not clean. For `failed` and `could_not_look` it is what was counted
   * until the look stopped, so it can be short.
   */
  left_out: number;
}

/** What `spook/rules/list` answers: every rule, sorted by its ID. */
export interface SpookRules {
  rules: SpookRule[];
}

export const fetchSpookRules = (hass: HomeAssistant): Promise<SpookRules> =>
  callSpookCommand<SpookRules>(hass, "spook/rules/list");
