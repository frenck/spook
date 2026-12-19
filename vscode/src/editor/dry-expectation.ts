import { mapping } from "./action-catalog.ts";
import { compact } from "./hover-card.ts";

export type ExpectedAction = {
  action: string;
  target?: { entity_id: string };
  data?: Record<string, number | boolean>;
};
export type Expectation = { no_actions: true } | ExpectedAction;

export type CallExample = {
  action: string;
  targets: string[];
  fields: Record<string, number | boolean>;
};

const identifier = /^[a-z0-9_]+\.[a-z0-9_]+$/;

// Carry only values that the expectation editor can check.
export function callExample(
  row: Record<string, unknown>,
): CallExample | undefined {
  if (typeof row.call !== "string" || !identifier.test(row.call)) return;
  const targets = mapping(row.entities)
    ? Object.keys(row.entities).filter((id) => identifier.test(id))
    : [];
  const fields: CallExample["fields"] = {};
  if (mapping(row.data)) {
    for (const [key, value] of Object.entries(row.data)) {
      if (
        /^[a-z0-9_]+$/.test(key) &&
        (typeof value === "boolean" ||
          (typeof value === "number" && Number.isFinite(value)))
      )
        fields[key] = value;
    }
  }
  return { action: row.call, targets, fields };
}

export function expectedValue(text: string) {
  const value = text.trim();
  if (value === "true" || value === "false") return value === "true";
  if (!/^-?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(value)) return;
  const number = Number(value);
  if (
    Number.isFinite(number) &&
    (!Number.isInteger(number) || Number.isSafeInteger(number))
  )
    return number;
}

export function describeExpectation(expect: Expectation) {
  if ("no_actions" in expect) return "No action calls";
  return [
    expect.action,
    expect.target?.entity_id,
    ...Object.entries(expect.data ?? {}).map(
      ([field, value]) => field + " = " + value,
    ),
  ]
    .filter(Boolean)
    .join(" · ");
}

const labels = {
  passed: "$(pass) Passed",
  failed: "$(error) Failed",
  inconclusive: "$(question) Inconclusive",
  error: "$(warning) Could not check",
};

export function verdict(value: unknown) {
  if (
    !mapping(value) ||
    typeof value.status !== "string" ||
    !Object.hasOwn(labels, value.status) ||
    typeof value.message !== "string" ||
    !value.message.trim()
  )
    throw new Error("Spook did not return a usable expectation result.");
  return {
    status: value.status as keyof typeof labels,
    label: labels[value.status as keyof typeof labels],
    detail: compact(value.message, 240),
    path: typeof value.path === "string" ? value.path : undefined,
  };
}
