/**
 * `spook/rules/inspect`: has rules look again now, one, several or every
 * rule that runs. Administrators only.
 *
 * Answers at once, before any of them looked. How each look goes comes
 * through `spook/rules/subscribe`: `looking`, and then `last_look`. Asking
 * again while a rule looks gives it one more look after that one, never two
 * at once. A rule that still waits for its first look after Home Assistant
 * started lets the ask go, and looks once its time comes.
 *
 * All or nothing: a rule Spook does not have fails the whole command with
 * `unknown_rule`, one that is switched off or failed to set up with
 * `not_running`, and no rule is asked.
 */
import type { HomeAssistant } from "../hass";
import { callSpookCommand } from "./command";

/** The error code of a look asked of a rule that does not run. */
export const ERR_NOT_RUNNING = "not_running";

/** What `spook/rules/inspect` answers: the IDs of the rules asked, sorted. */
export interface SpookRulesInspected {
  rules: string[];
}

/**
 * Has these rules look again, or every rule that runs without any, and
 * resolves with the rules asked.
 */
export const inspectSpookRules = (
  hass: HomeAssistant,
  rules?: string[],
): Promise<SpookRulesInspected> =>
  callSpookCommand<SpookRulesInspected>(
    hass,
    "spook/rules/inspect",
    rules === undefined ? {} : { rules },
  );
