/**
 * The rules of the state badge: which one holds for the state an entity is
 * in. What it looks like is in `colour.ts`.
 *
 * A rule reads like a visibility condition of Home Assistant: `state`,
 * `state_not`, `above` and `below`, with the same meaning. Every one of
 * those a rule has must hold. A rule with none of them never holds: that is
 * a rule still being made in the editor, not an "otherwise".
 */
import type { HassEntity } from "@spook/shared/hass";

/** A state, as written. YAML makes `3` a number; it means the state `3`. */
type StateValue = string | number;

export interface StateRule {
  /** Holds when the state is this one, or one of these. */
  state?: StateValue | StateValue[];
  /** Holds when the state is none of these. */
  state_not?: StateValue | StateValue[];
  /** Holds when the state is a number above this one. */
  above?: number;
  /** Holds when the state is a number below this one. */
  below?: number;
  /** The icon while the rule holds, like `mdi:door-open`. */
  icon?: string;
  /** The colour while the rule holds: a theme colour by name, or any CSS colour. */
  color?: string;
  /** Shown in place of the state while the rule holds. */
  text?: string;
}

/**
 * The states of a `state` or `state_not`, as text. Nothing for an empty
 * list: that is what the editor leaves behind when the last state is
 * cleared, and it means the rule does not ask about the state.
 */
const statesOf = (
  value: StateValue | StateValue[] | undefined,
): string[] | undefined => {
  if (value === undefined) {
    return undefined;
  }

  const states = (Array.isArray(value) ? value : [value]).map(String);
  return states.length ? states : undefined;
};

/**
 * The state as a number, or nothing when it is not one. An empty state is
 * not zero, and neither are `unavailable`, `unknown` or any text.
 */
export const numericState = (state: string): number | undefined => {
  if (state.trim() === "") {
    return undefined;
  }

  const value = Number(state);
  return Number.isFinite(value) ? value : undefined;
};

/** Whether the rule asks anything of the state at all. */
const hasCondition = (rule: StateRule): boolean =>
  statesOf(rule.state) !== undefined ||
  statesOf(rule.state_not) !== undefined ||
  rule.above !== undefined ||
  rule.below !== undefined;

/** Whether this rule holds for the state the entity is in now. */
export const ruleHolds = (rule: StateRule, stateObj: HassEntity): boolean => {
  if (!hasCondition(rule)) {
    return false;
  }

  const { state } = stateObj;
  const states = statesOf(rule.state);
  const notStates = statesOf(rule.state_not);

  if (states && !states.includes(state)) {
    return false;
  }
  if (notStates?.includes(state)) {
    return false;
  }

  // Above and below hold for numbers only. Anything else, `unavailable`
  // included, is not above or below anything.
  if (rule.above === undefined && rule.below === undefined) {
    return true;
  }

  const value = numericState(state);
  if (value === undefined) {
    return false;
  }
  if (rule.above !== undefined && !(value > rule.above)) {
    return false;
  }

  return rule.below === undefined || value < rule.below;
};

/** The first rule that holds, or nothing when none does. */
export const holdingRule = (
  rules: StateRule[] | undefined,
  stateObj: HassEntity,
): StateRule | undefined => rules?.find((rule) => ruleHolds(rule, stateObj));
