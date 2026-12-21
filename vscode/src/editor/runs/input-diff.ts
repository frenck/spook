import { t } from "../../i18n.ts";
import { redact } from "../diagnostics/redaction.ts";
import { isSafeVariableName, visibleNumber } from "./step-changes.ts";

export type RecordedInputs = ReadonlyMap<
  string,
  number | boolean | string | null
>;

export function safeValue(key: string, value: unknown) {
  if (key.startsWith("field."))
    return (
      isSafeVariableName(key.slice(6)) &&
      (typeof value === "boolean" || visibleNumber(key.slice(6), value))
    );
  if (key === "trigger.idx")
    return (
      (typeof value === "string" || typeof value === "number") &&
      /^\d{1,6}$/.test(String(value))
    );
  if (
    typeof value !== "string" ||
    value.length > 128 ||
    redact(value) !== value
  )
    return false;
  if (key === "trigger.entity_id")
    return /^[a-z0-9_]+\.[a-z0-9_]+$/.test(value);
  return (
    key === "trigger.platform" && /^[a-z0-9_]+(?:\.[a-z0-9_]+)?$/.test(value)
  );
}

export function inputDiff(
  a?: RecordedInputs,
  b?: RecordedInputs,
): [string[], string[]] {
  if (!a && !b) return [[], []];
  if (!a || !b)
    return [
      [t("Input comparison unavailable")],
      [t("Input comparison unavailable")],
    ];

  const left: string[] = [];
  const right: string[] = [];
  const keys = new Set([...a.keys(), ...b.keys()]);
  for (const key of [...keys].sort()) {
    const before = a.get(key);
    const after = b.get(key);
    // Never present a suppressed value as a missing recording.
    if (
      before === after ||
      (a.has(key) && !safeValue(key, before)) ||
      (b.has(key) && !safeValue(key, after))
    )
      continue;
    const oldValue = String(before ?? t("Not recorded"));
    const newValue = String(after ?? t("Not recorded"));
    if (oldValue === newValue) continue;
    left.push(key + " · " + oldValue);
    right.push(key + " · " + newValue);
    if (left.length === 10) break;
  }
  return [left, right];
}
