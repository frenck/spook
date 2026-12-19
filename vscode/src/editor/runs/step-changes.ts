import { mapping } from "../../protocol/values.ts";
import { redact } from "../diagnostics/redaction.ts";
import { timestamp, type RecordedVisit } from "./trace-data.ts";
import { stepResponse } from "./step-labels.ts";

type Source = { domain: string; key: string; run: { id: string } };
type Row = { label: string; description: string };
const privateName =
  /pass|secret|token|key|auth|pin|code|credential|cookie|signature|webhook|session|latitude|longitude|phone|otp|pwd|account|salary|address|postal|card_number|(?:^|_)(?:lat|lon|lng|gps|ssn|iban)(?:_|$)/i;

export function isSafeVariableName(name: string) {
  return (
    /^[a-zA-Z_][a-zA-Z0-9_]{0,63}$/.test(name) &&
    !privateName.test(name) &&
    redact(name) === name
  );
}

// An unfamiliar numeric field could hold a coordinate, identifier or credential.
export function visibleNumber(name: string, value: unknown) {
  return (
    Number.isFinite(value) &&
    /^(?:brightness|brightness_pct|count|current_position|delay|dim_level|duration|hours|level|milliseconds|minutes|percentage|position|seconds|speed|transition|volume_level)$/.test(
      name,
    )
  );
}

function summary(name: string, value: unknown): string {
  if (value === null) return "Null";
  if (typeof value === "boolean") return String(value);
  if (typeof value === "number")
    return visibleNumber(name, value) ? String(value) : "Number hidden";
  if (Array.isArray(value))
    return value.length + (value.length === 1 ? " item" : " items");
  if (mapping(value)) {
    const count = Object.keys(value).length;
    return count + (count === 1 ? " field" : " fields");
  }
  return "Text hidden";
}

// Never carry the full trace into a picker, a URI or a stored recording.
// A trace only reports deltas. Replaying all prior changes would mix scopes
// between parallel branches and iterations.
export function stepChanges(
  value: unknown,
  source: Source,
  step: RecordedVisit,
): Row[] | undefined {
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
  const variables: unknown = matches[0].changed_variables;
  if (!mapping(variables)) return [];
  const response = mapping(value.config)
    ? stepResponse(value.config, step.path)
    : undefined;
  const rows: Row[] = [];
  let hidden = 0;
  for (const [name, data] of Object.entries(variables)) {
    if (name === "this" || name === "context") continue;
    if (rows.length >= 100) {
      rows.push({
        label: "More variables",
        description: "Showing the first 100 entries",
      });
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
        description: "Trigger data · " + summary(name, data),
      });
      continue;
    }
    rows.push({
      label: name,
      description:
        (name === response ? "Action response · " : "") + summary(name, data),
    });
  }
  if (hidden)
    rows.push({ label: "Hidden variables", description: String(hidden) });
  return rows;
}
