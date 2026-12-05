/**
 * Where a text goes, for each kind of entity that takes one, and whether
 * the entity would take it.
 */
import type { HassEntity } from "@spook/shared/hass";

/**
 * What a text does to the entity.
 *
 * - `value`: it becomes the value of a text helper or a text entity.
 * - `todo`: it is added to a to-do list, as a new item.
 * - `notify`: it is sent, as a message.
 * - `announce`: a speaker says it out loud.
 */
export type TargetKind = "value" | "todo" | "notify" | "announce";

export interface Target {
  kind: TargetKind;
  domain: string;
  service: string;
  /** The field of the action the text goes in. */
  field: string;
}

/** Why the entity would refuse a value. */
export type Refusal =
  | { reason: "too_short"; min: number }
  | { reason: "too_long"; max: number }
  | { reason: "pattern" };

// `TodoListEntityFeature.CREATE_TODO_ITEM` in Home Assistant.
const TODO_CREATE_ITEM = 1;
// `AssistSatelliteEntityFeature.ANNOUNCE` in Home Assistant.
const ASSIST_SATELLITE_ANNOUNCE = 1;

const supports = (stateObj: HassEntity, feature: number): boolean =>
  ((Number(stateObj.attributes.supported_features) || 0) & feature) !== 0;

/**
 * The action a text goes to for this entity, or nothing when it takes no
 * text. A to-do list that cannot add items, or a satellite that cannot
 * announce, takes none: a box that can only fail is not shown.
 */
export const targetOf = (stateObj: HassEntity): Target | undefined => {
  const domain = stateObj.entity_id.split(".", 1)[0];

  switch (domain) {
    case "text":
    case "input_text":
      return { kind: "value", domain, service: "set_value", field: "value" };

    case "todo":
      return supports(stateObj, TODO_CREATE_ITEM)
        ? { kind: "todo", domain, service: "add_item", field: "item" }
        : undefined;

    case "notify":
      return {
        kind: "notify",
        domain,
        service: "send_message",
        field: "message",
      };

    case "assist_satellite":
      return supports(stateObj, ASSIST_SATELLITE_ANNOUNCE)
        ? { kind: "announce", domain, service: "announce", field: "message" }
        : undefined;

    default:
      return undefined;
  }
};

/**
 * The length Home Assistant counts: characters, not the UTF-16 units of a
 * JavaScript string. An emoji is one, like Python's `len` says.
 */
export const lengthOf = (value: string): number => [...value].length;

// Where Python and JavaScript read the same pattern differently, without a
// word:
//
// - `\A` and `\Z` become the letters A and Z.
// - Named groups and inline flags are written differently.
// - `\w`, `\d`, `\s` and `\b` know every script in Python, only ASCII in
//   JavaScript: `café` is one word in Python, not in JavaScript.
// - A backreference to a group that matched nothing: JavaScript takes it as
//   empty, Python as a failed match. `(a)?\1b` takes `b` in one, not in the
//   other.
//
// A pattern with one of these is left to Home Assistant to judge. Refusing
// a value Home Assistant takes is as wrong as sending one it drops.
const READ_DIFFERENTLY = /\\[AZwWdDsSbB1-9k]|\(\?P|\(\?#|\(\?[aiLmsux]+[:)-]/;

/**
 * The pattern as JavaScript reads it, anchored at the start the way
 * Python's `re.match` is: Home Assistant only asks that the value starts
 * with a match, not that all of it matches. Nothing when JavaScript cannot
 * read it the same.
 *
 * With the `u` flag, `.` and `[^a]` take an emoji as one character, like
 * Python does. It is strict too: a pattern it cannot read the same way, like
 * `{,3}`, does not compile, and goes to Home Assistant.
 *
 * With the `s` flag, `.` takes every character. Python's takes all but a
 * newline, and a text box holds no newlines: the browser strips them. So
 * they agree, also on the line separators JavaScript's `.` leaves out
 * without it.
 */
export const patternOf = (pattern: unknown): RegExp | undefined => {
  if (
    typeof pattern !== "string" ||
    !pattern ||
    READ_DIFFERENTLY.test(pattern)
  ) {
    return undefined;
  }

  try {
    return new RegExp(pattern, "suy");
  } catch {
    return undefined;
  }
};

const numberOf = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isFinite(value) ? value : undefined;

/**
 * Why a text helper or text entity would refuse this value, or nothing when
 * it would take it. The same checks as Home Assistant's `set_value`, in the
 * same order.
 *
 * It matters most for a text helper: it does not refuse a value with an
 * error, it drops it, and writes a warning in the log nobody reads.
 */
export const refusalOf = (
  stateObj: HassEntity,
  value: string,
): Refusal | undefined => {
  const length = lengthOf(value);
  const min = numberOf(stateObj.attributes.min);
  const max = numberOf(stateObj.attributes.max);

  if (min !== undefined && length < min) {
    return { reason: "too_short", min };
  }
  if (max !== undefined && length > max) {
    return { reason: "too_long", max };
  }

  const pattern = patternOf(stateObj.attributes.pattern);
  if (pattern) {
    pattern.lastIndex = 0;
    if (!pattern.test(value)) {
      return { reason: "pattern" };
    }
  }

  return undefined;
};
