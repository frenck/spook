/**
 * The rules of the state badge: which one holds for the state an entity is
 * in, and the colour it asks for.
 *
 * A rule reads like a visibility condition of Home Assistant: `state`,
 * `state_not`, `above` and `below`, with the same meaning. Every one of
 * those a rule has must hold. A rule with none of them never holds: that is
 * a rule still being made in the editor, not an "otherwise".
 */
import type { HassEntity } from "@spook/shared/hass";
import { activeColour, isActive } from "../action-buttons/state";

export interface StateRule {
  /** Holds when the state is this one, or one of these. */
  state?: string | string[];
  /** Holds when the state is none of these. */
  state_not?: string | string[];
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
 * The colours Home Assistant has a variable for, so a theme decides what
 * they look like. Copied from the frontend,
 * `src/common/color/compute-color.ts`: keep them in step.
 */
const THEME_COLOURS = new Set([
  "primary",
  "accent",
  "red",
  "pink",
  "purple",
  "deep-purple",
  "indigo",
  "blue",
  "light-blue",
  "cyan",
  "teal",
  "green",
  "light-green",
  "lime",
  "yellow",
  "amber",
  "orange",
  "deep-orange",
  "brown",
  "light-grey",
  "grey",
  "dark-grey",
  "blue-grey",
  "black",
  "white",
  "primary-text",
  "secondary-text",
  "disabled",
]);

/** A colour as the colour picker hands it, as a CSS value. */
export const cssColour = (colour: string): string =>
  THEME_COLOURS.has(colour) ? `var(--${colour}-color)` : colour;

const asList = (value: string | string[]): string[] =>
  Array.isArray(value) ? value : [value];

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
  rule.state !== undefined ||
  rule.state_not !== undefined ||
  rule.above !== undefined ||
  rule.below !== undefined;

/** Whether this rule holds for the state the entity is in now. */
export const ruleHolds = (rule: StateRule, stateObj: HassEntity): boolean => {
  if (!hasCondition(rule)) {
    return false;
  }

  const { state } = stateObj;

  if (rule.state !== undefined && !asList(rule.state).includes(state)) {
    return false;
  }
  if (rule.state_not !== undefined && asList(rule.state_not).includes(state)) {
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

/**
 * The colour of the badge without a rule, the way Home Assistant's own
 * entity badge picks it: a colour of its own only while the entity is on,
 * the colour of its state otherwise, grey when it rests.
 */
export const normalColour = (stateObj: HassEntity, colour?: string): string => {
  const active = isActive(stateObj);
  const chosen = colour && colour !== "state" ? cssColour(colour) : undefined;
  const own = chosen ? (active ? chosen : undefined) : activeColour(stateObj);

  return (
    own ?? (active ? "var(--primary-color)" : "var(--state-inactive-color)")
  );
};

/**
 * The colour of the badge while a rule holds. The rule's own, whether the
 * entity is on or not: that it holds is the point. Without one, or with
 * `state`, the badge keeps its normal colour.
 */
export const ruleColour = (
  rule: StateRule,
  stateObj: HassEntity,
  colour?: string,
): string =>
  rule.color && rule.color !== "state"
    ? cssColour(rule.color)
    : normalColour(stateObj, colour);
