import { locale } from "../../i18n.ts";

// Home Assistant sends weekday codes, independent of the editor's time zone.
export const weekdays = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"];
export function weekdayNames(days: string[], weekday: "long" | "short") {
  const format = new Intl.DateTimeFormat(locale, { weekday, timeZone: "UTC" });
  // 2024-01-01 was a Monday.
  return days.map((day) =>
    format.format(Date.UTC(2024, 0, weekdays.indexOf(day) + 1)),
  );
}

export function ruleList(
  values: string[],
  type: Intl.ListFormatType = "conjunction",
) {
  return new Intl.ListFormat(locale, { type }).format(values);
}

export function timeUnit(count: number, unit: string) {
  return new Intl.NumberFormat(locale, {
    style: "unit",
    unit,
    unitDisplay: "long",
    maximumSignificantDigits: 17,
  }).format(count);
}
