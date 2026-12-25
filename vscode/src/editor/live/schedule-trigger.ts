import type { YAMLMap } from "yaml";

import { t } from "../../i18n.ts";
import { mapping } from "../../protocol/values.ts";
import { ruleList, timeUnit, weekdayNames, weekdays } from "./rule-format.ts";
import { entity, literal, scalar, validKeys, values } from "./state-config.ts";

export const clock = /^(?:[01]?\d|2[0-3]):[0-5]\d(?::[0-5]\d)?$/;
const units = ["hours", "minutes", "seconds"];

function time(value: unknown): value is string {
  return (
    literal(value) &&
    (clock.test(value) ||
      (entity.test(value) && /^(?:sensor|input_datetime)\./.test(value)))
  );
}

function weekday(value: unknown): value is string {
  return literal(value) && weekdays.includes(value);
}

function pattern(unit: string, value: unknown) {
  // A fixed second keeps a pattern to at most one event per minute.
  const steps = unit !== "seconds";
  if (steps && value === "*") return true;
  const step = typeof value === "string" && value.startsWith("/");
  if (step && !steps) return false;
  if (
    typeof value !== "number" &&
    !(literal(value) && /^\/?\d{1,2}$/.test(value))
  )
    return false;
  const n = step ? Number(value.slice(1)) : Number(value);
  return (
    Number.isInteger(n) &&
    n >= (step ? 1 : 0) &&
    n <= (unit === "hours" ? 23 : 59)
  );
}

export function offsetSeconds(value: unknown) {
  if (
    typeof value === "number" &&
    Number.isInteger(value) &&
    Math.abs(value) <= 86400
  )
    return value;
  if (!literal(value) || !clock.test(value.replace(/^[+-]/, ""))) return;
  const [h, m, s = 0] = value.replace(/^[+-]/, "").split(":").map(Number);
  return (value.startsWith("-") ? -1 : 1) * (3600 * h + 60 * m + s);
}

export function scheduleTrigger(
  row: YAMLMap,
): Record<string, unknown> | undefined {
  const key = row.has("trigger") ? "trigger" : "platform";
  const trigger = scalar(row.get(key, true));
  const id = scalar(row.get("id", true));
  if (row.has("id") && !literal(id) && !Number.isFinite(id)) return;
  if (trigger === "time") {
    if (!validKeys(row, [key, "id", "at", "weekday"])) return;
    const at = values(row.get("at", true), time);
    if (!at) return;
    if (!row.has("weekday")) return { trigger, at };
    const days = values(row.get("weekday", true), weekday);
    if (days) return { trigger, at, weekday: days };
  }
  if (trigger === "sun") {
    if (!validKeys(row, [key, "id", "event", "offset"])) return;
    const event = scalar(row.get("event", true));
    if (event !== "sunrise" && event !== "sunset") return;
    if (!row.has("offset")) return { trigger, event };
    const offset = scalar(row.get("offset", true));
    if (offsetSeconds(offset) !== undefined) return { trigger, event, offset };
  }
  if (trigger !== "time_pattern" || !validKeys(row, [key, "id", ...units]))
    return;
  const result: Record<string, unknown> = {};
  for (const unit of units) {
    if (!row.has(unit)) continue;
    const value = scalar(row.get(unit, true));
    if (!pattern(unit, value)) return;
    result[unit] = value;
  }
  if (Object.keys(result).length) return { trigger, ...result };
}

export function scheduleTriggerRule(config: unknown): string | undefined {
  if (!mapping(config)) return;
  if (config.trigger === "time") {
    const times = [config.at].flat();
    if (!times.length || times.length > 16 || !times.every(time)) return;
    const at = times.map((value) =>
      clock.test(value) ? value : t("the time set by {0}", value),
    );
    const timeList = ruleList(at, "disjunction");
    if (config.weekday !== undefined) {
      const days = [config.weekday].flat();
      if (!days.length || days.length > 16 || !days.every(weekday)) return;
      return t(
        "Fires at {0} on {1}.",
        timeList,
        ruleList(weekdayNames(days, "short"), "disjunction"),
      );
    }
    return t("Fires at {0}.", timeList);
  }
  if (config.trigger === "sun") {
    const { event, offset = 0 } = config;
    if (event !== "sunrise" && event !== "sunset") return;
    const seconds = offsetSeconds(offset);
    if (seconds === undefined) return;
    if (!seconds) return t("Fires at {0}.", t(event));
    const scale = seconds % 60 ? 1 : seconds % 3600 ? 60 : 3600;
    const count = Math.abs(seconds) / scale;
    const unit = scale === 1 ? "second" : scale === 60 ? "minute" : "hour";
    const duration = timeUnit(count, unit);
    return seconds < 0
      ? t("Fires {0} before {1}.", duration, t(event))
      : t("Fires {0} after {1}.", duration, t(event));
  }
  if (
    config.trigger !== "time_pattern" ||
    !units.some((unit) => Object.hasOwn(config, unit))
  )
    return;
  // Home Assistant fills in omitted smaller units with zero.
  const {
    hours = "*",
    minutes = config.hours === undefined ? "*" : 0,
    seconds = 0,
  } = config;
  const parts: string[] = [];
  for (const [unit, value] of Object.entries({ hours, minutes, seconds })) {
    if (!pattern(unit, value)) return;
    if (value === "*") continue;
    const match = String(value).startsWith("/")
      ? t("divisible by {0}", String(value).slice(1))
      : String(value);
    parts.push(
      unit === "hours"
        ? t("the hour is {0}", match)
        : unit === "minutes"
          ? t("the minute is {0}", match)
          : t("the second is {0}", match),
    );
  }
  if (hours === "*" && Number(seconds) === 0) {
    if (minutes === "*" || minutes === "/1" || minutes === "/01")
      return t("Fires every minute.");
    if (
      typeof minutes === "string" &&
      minutes.startsWith("/") &&
      60 % Number(minutes.slice(1)) === 0
    )
      return t("Fires every {0} minutes.", Number(minutes.slice(1)));
  }
  return t("Fires when {0}.", ruleList(parts));
}
