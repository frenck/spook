import type { YAMLMap } from "yaml";

import { t } from "../../i18n.ts";
import { mapping } from "../../protocol/values.ts";
import { ruleList, timeUnit, weekdayNames, weekdays } from "./rule-format.ts";
import { clock, offsetSeconds } from "./schedule-trigger.ts";
import { scalar, validKeys, values } from "./state-config.ts";

function fields(condition: unknown) {
  if (condition === "time") return ["condition", "after", "before", "weekday"];
  if (condition === "sun")
    return ["condition", "after", "before", "after_offset", "before_offset"];
}

export function scheduleCondition(
  row: YAMLMap,
): Record<string, unknown> | undefined {
  const keys = fields(scalar(row.get("condition", true)));
  if (!keys || !validKeys(row, keys)) return;
  const config: Record<string, unknown> = {};
  for (const key of keys) {
    if (!row.has(key)) continue;
    const node = row.get(key, true);
    const value =
      key === "weekday"
        ? values(
            node,
            (day) => typeof day === "string" && weekdays.includes(day),
          )
        : scalar(node);
    if (value === undefined) return;
    config[key] = value;
  }
  if (scheduleRule(config)) return config;
}

function normalized(time: string) {
  const [hours, minutes, seconds = "00"] = time.split(":");
  return hours.padStart(2, "0") + minutes + seconds;
}

function timeRule({ after, before, weekday }: Record<string, unknown>) {
  for (const time of [after, before]) {
    if (time !== undefined && (typeof time !== "string" || !clock.test(time)))
      return;
  }
  const rules: string[] = [];
  if (weekday !== undefined) {
    const list = Array.isArray(weekday) ? weekday : [weekday];
    if (
      !list.length ||
      list.length > 16 ||
      !list.every((day) => typeof day === "string" && weekdays.includes(day))
    )
      return;
    const names = weekdayNames([...new Set<string>(list)], "long");
    rules.push(t("Today must be {0}.", ruleList(names, "disjunction")));
  }
  const bounds = [];
  if (typeof after === "string") bounds.push(t("at or after {0}", after));
  if (typeof before === "string") bounds.push(t("before {0}", before));
  if (bounds.length) {
    const overnight =
      typeof after === "string" &&
      typeof before === "string" &&
      normalized(after) >= normalized(before);
    rules.push(
      t(
        "Local time must be {0}.",
        ruleList(bounds, overnight ? "disjunction" : "conjunction"),
      ),
    );
  }
  return rules.join(" ") || undefined;
}

function sunEvent(event: unknown, shift: unknown) {
  if (event !== "sunrise" && event !== "sunset") return;
  const seconds = shift === undefined ? 0 : offsetSeconds(shift);
  if (seconds === undefined) return;
  if (!seconds) return t(event);
  const amount = Math.abs(seconds);
  const unit = amount % 3600 === 0 ? 3600 : amount % 60 === 0 ? 60 : 1;
  const label = unit === 3600 ? "hour" : unit === 60 ? "minute" : "second";
  const duration = timeUnit(amount / unit, label);
  return seconds < 0
    ? t("{0} minus {1}", t(event), duration)
    : t("{0} plus {1}", t(event), duration);
}

export function scheduleRule(config: unknown): string | undefined {
  if (!mapping(config)) return;
  const keys = fields(config.condition);
  if (!keys || !Object.keys(config).every((key) => keys.includes(key))) return;
  if (config.condition === "time") return timeRule(config);
  // Home Assistant treats sunset to sunrise as two strict alternatives.
  const night = config.after === "sunset" && config.before === "sunrise";
  const bounds: string[] = [];
  for (const key of ["after", "before"]) {
    const shift = config[key + "_offset"];
    if (config[key] === undefined && shift === undefined) continue;
    const event = sunEvent(config[key], shift);
    if (!event) return;
    if (key === "after")
      bounds.push(night ? t("after {0}", event) : t("at or after {0}", event));
    else
      bounds.push(
        night ? t("before {0}", event) : t("at or before {0}", event),
      );
  }
  if (bounds.length)
    return t(
      "Local time must be {0}.",
      ruleList(bounds, night ? "disjunction" : "conjunction"),
    );
}
