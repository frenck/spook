import { mapping } from "../../protocol/values.ts";

export function durationUnits(selector: unknown): string[] {
  if (!mapping(selector) || !Object.hasOwn(selector, "duration")) return [];
  const settings = selector.duration === null ? {} : selector.duration;
  if (!mapping(settings) || settings.read_only === true) return [];
  for (const key of [
    "enable_day",
    "enable_second",
    "enable_millisecond",
    "read_only",
  ])
    if (key in settings && typeof settings[key] !== "boolean") return [];
  return [
    ...(settings.enable_day ? ["days"] : []),
    "hours",
    "minutes",
    ...(settings.enable_second === false ? [] : ["seconds"]),
    ...(settings.enable_millisecond ? ["milliseconds"] : []),
  ];
}
