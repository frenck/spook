import { isMap, isScalar, isSeq, type YAMLMap } from "yaml";

import { t } from "../../../i18n.ts";
import { lineStart } from "../../yaml/lines.ts";
import { primitiveText } from "../../yaml/plain.ts";
import { column } from "../../yaml/spans.ts";
import { atKey } from "./cursor.ts";
import type { Analysis, Section } from "./types.ts";

const common = {
  name: t("Display name in Home Assistant."),
  icon: t("Icon for the entity, for example mdi:bell."),
};
const unit = t("Unit shown alongside the value.");
const duration = {
  days: t("Add days to the countdown. One day is 24 hours."),
  hours: t("Add hours to the countdown. One hour is 60 minutes."),
  minutes: t("Add minutes to the countdown. One minute is 60 seconds."),
  seconds: t("Add seconds to the countdown."),
  milliseconds: t(
    "Add milliseconds to the countdown. Home Assistant stores the total in whole seconds, discarding any fraction.",
  ),
};
const options: Record<string, Record<string, string>> = {
  input_boolean: {
    initial: t("Start on or off instead of restoring the previous state."),
  },
  input_button: {},
  input_datetime: {
    has_date: t("Include a calendar date. Enable a date, a time, or both."),
    has_time: t("Include a time of day. Enable a date, a time, or both."),
    initial: t(
      "Startup date or time matching the enabled parts, for example '08:30:00'.",
    ),
  },
  input_number: {
    min: t("Required lower bound, below max."),
    max: t("Required upper bound, above min."),
    initial: t("Startup value between min and max, inclusive."),
    step: t("Amount to increase or decrease the value. Defaults to 1."),
    mode: t("Use slider (the default) or box for numeric input."),
    unit_of_measurement: unit,
    device_class: t(
      "Type of measurement, such as temperature. Use a compatible unit.",
    ),
  },
  input_select: {
    options: t(
      "Required non-empty list of choices. Home Assistant removes duplicates.",
    ),
    initial: t("Choice selected at startup. Must appear in options."),
  },
  input_text: {
    min: t("Minimum length in characters. Defaults to 0."),
    max: t(
      "Maximum length in characters. Defaults to 100 and cannot exceed 255.",
    ),
    initial: t("Text to use at startup."),
    mode: t("Use text for plain input or password to mask the displayed text."),
    pattern: t("Regular expression for validating input in the frontend."),
    unit_of_measurement: unit,
  },
  timer: {
    duration: t(
      "Set the countdown in seconds, as a time such as '00:05:00', or as a mapping of time units.",
    ),
    restore: t(
      "Restore active and paused timers after a restart. Defaults to false.",
    ),
  },
  counter: {
    initial: t("Value after a reset. Defaults to 0."),
    minimum: t("Lowest allowed count."),
    maximum: t("Highest allowed count."),
    step: t("Amount added or subtracted on each change. Defaults to 1."),
    restore: t("Restore the last count after a restart. Defaults to true."),
  },
  group: {
    entities: t(
      "List one entity ID per item or use a comma-separated string such as light.hall, light.porch.",
    ),
    all: t("Require all members to be on for the group to turn on."),
  },
};

function literal(node: unknown) {
  if (isScalar(node) && !node.tag && node.value != null) return node.value;
}

// Home Assistant splits and trims a single string, but treats each list
// entry as one complete ID. Each side of the dot is a slug.
function memberId(id: string) {
  const parts = id.toLowerCase().split(".");
  return (
    parts.length === 2 &&
    parts.every((part) => /^[a-z\d]+(?:_[a-z\d]+)*$/.test(part))
  );
}

function groupMembers(value: unknown, issues: Analysis["issues"]) {
  const list = isSeq(value);
  if (list && value.tag) return;
  for (const item of list ? value.items : [value]) {
    if (!isScalar(item) || item.tag || !item.range) continue;
    const raw = primitiveText(item.value);
    if (raw === undefined || /\{[{%#]/.test(raw)) continue;
    const members = list ? [raw] : raw.split(",").map((id) => id.trim());
    if (!members.every(memberId))
      issues.push({
        start: item.range[0],
        end: item.range[1],
        message: list
          ? t("Use one entity ID per group member, such as light.hall.")
          : t("Use entity IDs such as light.hall, separated by commas."),
      });
  }
}

function check(domain: string, map: YAMLMap, issues: Analysis["issues"]) {
  const report = (key: string, message: string) => {
    const node = map.get(key, true);
    if (isScalar(node) && node.range)
      issues.push({ start: node.range[0], end: node.range[1], message });
  };
  const initial = literal(map.get("initial", true));
  if (domain === "timer") {
    const time = map.get("duration", true);
    if (isMap(time) && !time.tag && !time.items.length && time.range)
      issues.push({
        start: time.range[0],
        end: time.range[1],
        message: t("Add at least one time unit to duration."),
      });
    return;
  }
  if (domain === "input_datetime") {
    const disabled = (key: string) =>
      !map.has(key) || literal(map.get(key, true)) === false;
    if (disabled("has_date") && disabled("has_time"))
      report(
        map.has("has_time") ? "has_time" : "has_date",
        t("Set has_date or has_time to true, or enable both."),
      );
    return;
  }
  if (domain === "input_select") {
    const choices = map.get("options", true);
    if (
      isSeq(choices) &&
      !choices.tag &&
      !choices.items.length &&
      choices.range
    ) {
      issues.push({
        start: choices.range[0],
        end: choices.range[1],
        message: t("Add at least one choice to options."),
      });
      return;
    }
    if (
      isSeq(choices) &&
      !choices.tag &&
      typeof initial === "string" &&
      choices.items.every(
        (item) =>
          typeof literal(item) === "string" && literal(item) !== initial,
      )
    )
      report("initial", t("Choose an initial value listed in options."));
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
      report("maximum", t("Set maximum to at least minimum."));
    if (step !== undefined && step < 0)
      report("step", t("Counter step cannot be negative."));
    return;
  }
  const text = domain === "input_text";
  const mode = literal(map.get("mode", true));
  const modes = text ? ["text", "password"] : ["slider", "box"];
  if (
    typeof mode === "string" &&
    !/\{[{%#]/.test(mode) &&
    !modes.includes(mode)
  )
    report("mode", t("Set mode to {0} or {1}.", modes[0], modes[1]));
  const min = number("min", text ? 0 : undefined);
  const max = number("max", text ? 100 : undefined);
  if (!text && step !== undefined && step < 1e-9)
    report("step", t("Set step to at least 0.000000001."));
  if (min === undefined || max === undefined) return;
  if (text && (min < 0 || min > 255))
    report("min", t("Set min between 0 and 255 characters."));
  else if (text && (max < 1 || max > 255))
    report("max", t("Set max between 1 and 255 characters."));
  else if (min > max || (!text && min === max))
    report(
      map.has("max") ? "max" : "min",
      text
        ? t("The minimum length cannot exceed the maximum length.")
        : t("Set max greater than min."),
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
        text
          ? t("Set the initial length between {0} and {1}.", min, max)
          : t("Set the initial value between {0} and {1}.", min, max),
      );
  }
}

export function helpers({ domain, text, node, named }: Section): Analysis {
  const keys: Record<string, string> = { ...common, ...options[domain] };
  const entries: {
    value: unknown;
    start: number;
    keys: Record<string, string>;
  }[] = [];
  const result: Analysis = {
    fields: [],
    issues: [],
    symbols: [],
    suggestions(offset) {
      for (const { value, start, keys } of entries) {
        if (named && value == null) {
          if (text.slice(0, offset).trim()) continue;
        } else if (
          isScalar(value) &&
          !value.tag &&
          value.source === "" &&
          value.range
        ) {
          // A blank line under an empty helper has no mapping yet.
          const indent = column(text, start);
          const line = lineStart(text, offset);
          if (
            line <= start ||
            offset - line <= indent ||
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
    describe(value, start, keys);
    if (domain === "group" && !isMap(value)) {
      groupMembers(value, result.issues);
      if (!named && (isScalar(value) || isSeq(value)) && !value.tag)
        result.fields.push({
          start,
          end,
          label: "group." + id,
          description: keys.entities,
        });
    }
    if (isMap(value) && !value.tag && !value.has("<<"))
      check(domain, value, result.issues);
  }
  function describe(
    value: unknown,
    start: number,
    fields: Record<string, string>,
  ) {
    entries.push({ value, start, keys: fields });
    if (!isMap(value) || value.tag) return;
    for (const { key, value: child } of value.items) {
      if (!isScalar(key) || !key.range || key.tag || key.value === "<<")
        continue;
      const label = String(key.value);
      if (!Object.hasOwn(fields, label)) {
        if (domain === "group" && !value.has("<<"))
          result.issues.push({
            start: key.range[0],
            end: key.range[1],
            message: t("A YAML group accepts name, icon, entities and all."),
          });
        continue;
      }
      result.fields.push({
        start: key.range[0],
        end: key.range[1],
        label,
        description: fields[label],
      });
      if (domain === "timer" && label === "duration")
        describe(child, key.range[0], duration);
      if (domain === "group" && label === "entities" && !value.has("<<"))
        groupMembers(child, result.issues);
    }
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
