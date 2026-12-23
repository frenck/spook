import { locale, t } from "../../i18n.ts";
import type { Step } from "./trace-data.ts";

// Comparisons and filters use the original trace labels. Localize only the
// bounded summaries created by trace-data and wait-detail, never raw payloads.
export function outcomeLabel(outcome: string) {
  const choice = /^Choice (\d+)$/.exec(outcome);
  return choice
    ? t("Choice {0}", Number(choice[1]).toLocaleString(locale))
    : t(outcome);
}

// Home Assistant records what it was asked for. What came of that is not in the
// recording, so this never says that a light is on.
export function stepOutcome({
  outcome,
  asked,
}: Pick<Step, "outcome" | "asked">) {
  switch (asked?.split(".")[1]) {
    case undefined:
      return outcomeLabel(outcome);
    case "turn_on":
      return t("Asked to turn on");
    case "turn_off":
      return t("Asked to turn off");
    case "toggle":
      return t("Asked to toggle");
    default:
      return t("Asked for {0}", asked!);
  }
}

function reading(value: string) {
  const number = Number(value);
  return Number.isFinite(number)
    ? number.toLocaleString(locale, { maximumSignificantDigits: 17 })
    : value;
}

export function detailLabel(detail?: string) {
  if (!detail) return;
  const remaining = detail.match(
    /^(Wait completed|Waiting when recorded) · (.+) remaining$/,
  );
  if (remaining)
    return (
      t(remaining[1]) + " · " + t("{0} remaining", durationLabel(remaining[2]))
    );
  const sample = detail.match(/^Value (\S+)(?: · (.+))?$/);
  if (!sample) return t(detail);
  const value = reading(sample[1]);
  const expectation = sample[2];
  if (!expectation) return t("Value {0}", value);
  if (!expectation.startsWith("expected "))
    return t("Value {0}", value) + " · " + t(expectation);
  const limits = expectation
    .slice("expected ".length)
    .split(" and ")
    .map((bound) => {
      const [comparison, limit] = bound.split(" ");
      return comparison === "above"
        ? t("above {0}", reading(limit))
        : t("below {0}", reading(limit));
    });
  return t(
    "Value {0} · expected {1}",
    value,
    new Intl.ListFormat(locale).format(limits),
  );
}

export function durationLabel(duration: string) {
  return duration.replace(/\d+(?:\.\d+)?/g, reading);
}
