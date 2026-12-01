/**
 * `spook/happiness/list_moves`: what moved Spook's happiness, and why.
 * Administrators only, like the happiness: a move names the checks behind
 * it, like a leaked password.
 *
 * Not followed live. `spook/happiness/subscribe` sends an event for every
 * move, and Spook notes the move before that event goes out: ask again on
 * it.
 */
import type { HomeAssistant } from "../hass";
import { callSpookCommand } from "./command";
import type { HappinessCheckState } from "./happiness-subscribe";

/** What one check did in a move. */
export interface HappinessCheckMove {
  /** The key of the check, as in the happiness. */
  check: string;
  /**
   * Where it stood before. Null for a check a new model version added: it
   * was not part of the number before.
   */
  from: HappinessCheckState | null;
  /** Where it stands now. Null for a check a new model version removed. */
  to: HappinessCheckState | null;
  /**
   * Only for a check that failed before and fails still, by more or by
   * less, like Home Assistant falling another month behind.
   */
  worse?: boolean;
}

/** One move of the number, and why. */
export interface HappinessMove {
  /** When, in ISO 8601 with its time zone. */
  at: string;
  /** Spook started keeping track here: nothing before it to compare with. */
  started: boolean;
  /** The number after the move. Null when nothing counts. */
  number: number | null;
  /** The number before it. Null when nothing counted, or when it started. */
  previous: number | null;
  model_version: number;
  /** Null when it started. Not the same as `model_version` when that moved. */
  previous_model_version: number | null;
  /**
   * The scored checks that went somewhere else, in the order of the
   * catalogue. Can be empty for a move of the number alone.
   */
  checks: HappinessCheckMove[];
}

export interface HappinessMoves {
  /** Every move that is kept, the oldest first. */
  moves: HappinessMove[];
}

export const fetchHappinessMoves = (
  hass: HomeAssistant,
): Promise<HappinessMoves> =>
  callSpookCommand<HappinessMoves>(hass, "spook/happiness/list_moves");
