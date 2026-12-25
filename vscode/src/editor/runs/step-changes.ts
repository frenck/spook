import { countText, t } from "../../i18n.ts";
import { mapping } from "../../protocol/values.ts";
import { redact } from "../diagnostics/redaction.ts";
import { stepResponse } from "./step-labels.ts";
import { type RecordedVisit, timestamp } from "./trace-data.ts";

type Source = { domain: string; key: string; run: { id: string } };
export type ChangeRow = {
  label: string;
  description: string;
  children?: ChangeRow[];
};
type Budget = { remaining: number };
const privateName =
  /pass|secret|token|key|auth|pin|code|credential|cookie|signature|webhook|session|latitude|longitude|phone|otp|pwd|account|salary|address|postal|card_number|(?:^|_)(?:lat|lon|lng|gps|ssn|iban)(?:_|$)/i;

export function isSafeVariableName(name: string) {
  return (
    /^[a-zA-Z_][a-zA-Z0-9_]{0,63}$/.test(name) &&
    // “sleeping” contains “pin” but is a common sleep-state variable.
    (!privateName.test(name) || name.toLowerCase() === "sleeping") &&
    redact(name) === name
  );
}

// An unfamiliar numeric field could hold a coordinate, identifier or credential.
const numericField =
  /^(?:lux|brightness|brightness_pct|count|current_position|delay|dim_level|duration|hours|level|milliseconds|minutes|percentage|position|seconds|speed|transition|volume_level)$/;

export function visibleNumber(name: string, value: unknown) {
  return Number.isFinite(value) && numericField.test(name);
}

function summary(name: string, value: unknown): string {
  if (value === null) return t("Null");
  if (typeof value === "boolean") return String(value);
  if (typeof value === "number")
    return visibleNumber(name, value) ? String(value) : t("Number hidden");
  if (Array.isArray(value))
    return countText(value.length, "{0} item", "{0} items");
  if (mapping(value)) {
    const count = Object.keys(value).length;
    return countText(count, "{0} field", "{0} fields");
  }
  return t("Text hidden");
}

// A response can use personal data as a dictionary key. Only show known
// field names, and never descend through a sensitive key or trigger payload.
function collection(
  data: unknown,
  budget: Budget,
  depth: number,
  repeat = false,
): ChangeRow[] | undefined {
  if (
    depth >= 4 ||
    !budget.remaining ||
    (!mapping(data) && !Array.isArray(data))
  )
    return;
  const rows: ChangeRow[] = [];
  let scanned = 0;
  // Stops after a few keys, without a list of all of them first.
  // eslint-disable-next-line @typescript-eslint/no-for-in-array
  for (const key in data) {
    if (!Object.hasOwn(data, key)) continue;
    if (!budget.remaining || ++scanned > 50) break;
    budget.remaining--;
    const list = Array.isArray(data);
    if (
      !list &&
      (!isSafeVariableName(key) ||
        /^(?:this|context|trigger|payload|event)$/i.test(key))
    )
      continue;
    const item = list ? data[Number(key)] : data[key];
    const index =
      repeat &&
      key === "index" &&
      typeof item === "number" &&
      Number.isSafeInteger(item) &&
      item > 0;
    const known =
      numericField.test(key) ||
      /^(?:items|first|last|item|result|results|data|state|attributes|value|enabled|ready|done|note|success)$/.test(
        key,
      );
    const label = list
      ? "[" + key + "]"
      : known || index
        ? key
        : t("Field {0}", scanned);
    const children = collection(item, budget, depth + 1);
    rows.push({
      label,
      description: index ? String(item) : summary(key, item),
      ...(children ? { children } : {}),
    });
  }
  return rows.length ? rows : undefined;
}

// Never carry the full trace into a picker, a URI or a stored recording.
// A trace only reports deltas. Replaying all prior changes would mix scopes
// between parallel branches and iterations.
export function stepChanges(
  value: unknown,
  source: Source,
  step: RecordedVisit,
  budget?: Budget,
): ChangeRow[] | undefined {
  if (
    !mapping(value) ||
    value.domain !== source.domain ||
    value.item_id !== source.key ||
    value.run_id !== source.run.id ||
    !mapping(value.trace)
  )
    return;
  const entries = value.trace[step.path];
  if (!Array.isArray(entries)) return;
  const matches = entries.filter(
    (entry) =>
      mapping(entry) &&
      entry.path === step.path &&
      timestamp(entry.timestamp) === step.time,
  );
  if (matches.length !== 1) return;
  return summarizeChanges(
    matches[0].changed_variables,
    value.config,
    step.path,
    budget,
  );
}

export function moreVariables(shown: number): ChangeRow {
  return {
    label: t("More variables"),
    description: t("Showing the first {0} entries", shown),
  };
}

export function summarizeChanges(
  variables: unknown,
  config: unknown,
  path: string,
  budget?: Budget,
): ChangeRow[] {
  if (!mapping(variables)) return [];
  const response = mapping(config) ? stepResponse(config, path) : undefined;
  const rows: ChangeRow[] = [];
  let hidden = 0;
  for (const [name, data] of Object.entries(variables)) {
    if (name === "this" || name === "context") continue;
    if (rows.length >= 100) {
      rows.push(moreVariables(100));
      break;
    }
    if (!isSafeVariableName(name)) {
      hidden++;
      continue;
    }
    if (name === "trigger" && mapping(data)) {
      for (const field of ["platform", "entity_id"] as const) {
        const id = data[field];
        if (
          typeof id === "string" &&
          id.length <= 128 &&
          /^[a-z0-9_]+(?:\.[a-z0-9_]+)?$/.test(id) &&
          redact(id) === id
        )
          rows.push({ label: "trigger." + field, description: id });
      }
      if (typeof data.idx === "string" && /^\d{1,6}$/.test(data.idx))
        rows.push({ label: "trigger.idx", description: data.idx });
      rows.push({
        label: name,
        description: t("Trigger data") + " · " + summary(name, data),
      });
      continue;
    }
    const children =
      budget && !/^(?:trigger|this|context|payload|event)$/i.test(name)
        ? collection(data, budget, 0, name === "repeat")
        : undefined;
    rows.push({
      label: name,
      ...(children ? { children } : {}),
      description:
        (name === response ? t("Action response") + " · " : "") +
        summary(name, data),
    });
  }
  if (hidden)
    rows.push({ label: t("Hidden variables"), description: String(hidden) });
  return rows;
}
