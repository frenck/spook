import { isMap, isScalar, isSeq, type YAMLMap } from "yaml";
import { atKey } from "./cursor.ts";
import type { Analysis, Section } from "./types.ts";

const common = {
  name: "Display name in Home Assistant.",
  icon: "Icon for the entity, for example mdi:bell.",
};
const unit = "Unit shown alongside the value.";
const options: Record<string, Record<string, string>> = {
  input_boolean: {
    initial: "Start on or off instead of restoring the previous state.",
  },
  input_button: {},
  input_datetime: {
    has_date: "Include a calendar date. Enable a date, a time, or both.",
    has_time: "Include a time of day. Enable a date, a time, or both.",
    initial:
      "Startup date or time matching the enabled parts, for example '08:30:00'.",
  },
  input_number: {
    min: "Required lower bound, below max.",
    max: "Required upper bound, above min.",
    initial: "Startup value between min and max, inclusive.",
    step: "Amount to increase or decrease the value. Defaults to 1.",
    mode: "Show a slider or a box for numeric input.",
    unit_of_measurement: unit,
    device_class:
      "Type of measurement, such as temperature. Use a compatible unit.",
  },
  input_select: {
    options: "Required non-empty list of choices.",
    initial: "Choice selected at startup. Must appear in options.",
  },
  input_text: {
    min: "Minimum length in characters. Defaults to 0.",
    max: "Maximum length in characters. Defaults to 100 and cannot exceed 255.",
    initial: "Text to use at startup.",
    mode: "Use text for plain input or password to mask the displayed text.",
    pattern: "Regular expression for validating input in the frontend.",
    unit_of_measurement: unit,
  },
  timer: {
    duration: "Default countdown, for example '00:05:00' for five minutes.",
    restore:
      "Restore active and paused timers after a restart. Defaults to false.",
  },
  counter: {
    initial: "Value after a reset. Defaults to 0.",
    minimum: "Lowest allowed count.",
    maximum: "Highest allowed count.",
    step: "Amount added or subtracted on each change. Defaults to 1.",
    restore: "Restore the last count after a restart. Defaults to true.",
  },
  group: {
    entities: "Entity IDs belonging to the group.",
    all: "Require all members to be on for the group to turn on.",
  },
};

function literal(node: unknown) {
  if (isScalar(node) && !node.tag && node.value != null) return node.value;
}

function check(domain: string, map: YAMLMap, issues: Analysis["issues"]) {
  const report = (key: string, message: string) => {
    const node = map.get(key, true);
    if (isScalar(node) && node.range)
      issues.push({ start: node.range[0], end: node.range[1], message });
  };
  const initial = literal(map.get("initial", true));
  if (domain === "input_select") {
    const choices = map.get("options", true);
    if (
      isSeq(choices) &&
      !choices.tag &&
      typeof initial === "string" &&
      choices.items.every(
        (item) =>
          typeof literal(item) === "string" && literal(item) !== initial,
      )
    )
      report("initial", "Choose an initial value listed in options.");
    return;
  }
  if (!["input_number", "input_text", "counter"].includes(domain)) return;
  const number = (key: string, fallback?: number) => {
    if (!map.has(key)) return fallback;
    const value = literal(map.get(key, true));
    if (
      typeof value === "number" ||
      (typeof value === "string" &&
        value.trim() &&
        Number.isFinite(Number(value)))
    )
      return Number(value);
  };
  const step = number("step");
  if (domain === "counter") {
    if ((number("minimum") ?? -Infinity) > (number("maximum") ?? Infinity))
      report("maximum", "Set maximum to at least minimum.");
    if (step !== undefined && step < 0)
      report("step", "Counter step cannot be negative.");
    return;
  }
  const text = domain === "input_text";
  const min = number("min", text ? 0 : undefined);
  const max = number("max", text ? 100 : undefined);
  if (!text && step !== undefined && step < 1e-9)
    report("step", "Set step to at least 0.000000001.");
  if (min === undefined || max === undefined) return;
  if (text && (min < 0 || min > 255))
    report("min", "Set min between 0 and 255 characters.");
  else if (text && (max < 1 || max > 255))
    report("max", "Set max between 1 and 255 characters.");
  else if (min > max || (!text && min === max))
    report(
      map.has("max") ? "max" : "min",
      text
        ? "The minimum length cannot exceed the maximum length."
        : "Set max greater than min.",
    );
  else {
    const value = text
      ? typeof initial === "string"
        ? [...initial].length
        : undefined
      : number("initial");
    if (value !== undefined && (value < min || value > max))
      report(
        "initial",
        `Set the initial ${text ? "length" : "value"} between ${min} and ${max}.`,
      );
  }
}

export function helpers({ domain, text, node, named }: Section): Analysis {
  const keys: Record<string, string> = { ...common, ...options[domain] };
  const entries: { value: unknown; start: number }[] = [];
  const result: Analysis = {
    fields: [],
    issues: [],
    symbols: [],
    suggestions(offset) {
      for (const { value, start } of entries) {
        if (named && value == null) {
          if (text.slice(0, offset).trim()) continue;
        } else if (
          isScalar(value) &&
          !value.tag &&
          value.source === "" &&
          value.range
        ) {
          // A blank line under an empty helper has no mapping yet.
          const column = start - text.lastIndexOf("\n", start - 1) - 1;
          const line = text.lastIndexOf("\n", offset - 1) + 1;
          if (
            line <= start ||
            offset - line <= column ||
            text.slice(value.range[0], offset).trim()
          )
            continue;
        } else if (!atKey(text, offset, value)) continue;
        return Object.entries(keys)
          .filter(([key]) => !isMap(value) || !value.has(key))
          .map(([key, description]) => ({ key, description }));
      }
      return [];
    },
  };
  if (!Object.hasOwn(options, domain)) return result;
  function add(id: string, value: unknown, start: number, end: number) {
    const name = isMap(value) && literal(value.get("name", true));
    result.symbols.push({
      label: `${domain}.${id}`,
      detail: typeof name === "string" ? name : undefined,
      start,
      end,
    });
    entries.push({ value, start });
    if (!isMap(value) || value.tag) return;
    for (const { key } of value.items) {
      if (
        !isScalar(key) ||
        !key.range ||
        !Object.hasOwn(keys, String(key.value))
      )
        continue;
      const label = String(key.value);
      result.fields.push({
        start: key.range[0],
        end: key.range[1],
        label,
        description: keys[label],
      });
    }
    if (!value.has("<<")) check(domain, value, result.issues);
  }
  if (named) add(named, node, 0, text.length);
  else if (isMap(node) && !node.tag) {
    for (const { key, value } of node.items) {
      if (isScalar(key) && key.range && !key.tag && key.value !== "<<")
        add(String(key.value), value, key.range[0], key.range[1]);
    }
  }
  return result;
}
