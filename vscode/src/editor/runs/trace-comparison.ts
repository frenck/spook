import { countText, t } from "../../i18n.ts";
import { clip, redact } from "../diagnostics/redaction.ts";
import { lineStart } from "../yaml/lines.ts";
import { inputDiff } from "./input-diff.ts";
import { stepOutcome } from "./presentation.ts";
import type { Recording } from "./recording.ts";
import type { Step } from "./trace-data.ts";

// Keep the fixed waitDetail labels, never the remaining time or raw result.
function waitStatus(step: Step) {
  if (step.failed || !step.detail) return;
  if (step.detail === "Wait timed out") return step.detail;
  return /^(Wait completed|Waiting when recorded)(?: · (?:<1 ms|[0-9.e+]+ (?:ms|s|h|min)(?: [0-9]+ (?:min|s)){0,2}) remaining)?$/.exec(
    step.detail,
  )?.[1];
}

// Compare numeric evidence in memory. There is no field name to establish
// whether a reading is safe to copy into a diff.
function evidence(step: Step) {
  if (
    !step.failed &&
    step.detail &&
    /^Value [0-9.e+-]+(?: · expected (?:above|below) [0-9.e+-]+(?: and below [0-9.e+-]+)?)?$/.test(
      step.detail,
    )
  )
    return step.detail;
}

function annotation(step: Step, includePath: boolean) {
  const wait = waitStatus(step);
  const outcome =
    wait && ["Recorded", "Timed out"].includes(step.outcome)
      ? undefined
      : stepOutcome(step);
  return [includePath && step.path, outcome, wait && t(wait)]
    .filter(Boolean)
    .join(" · ")
    .replace(/[\p{Cc}\s]+/gu, " ");
}

export function comparisonText(
  text: string,
  steps: Step[],
  ranges: Map<string, { start: number; end: number }>,
  focus?: Step,
): string {
  const newline = text.includes("\r\n") ? "\r\n" : "\n";
  const lines = new Map<number, Step[]>();
  const unmatched: Step[] = [];

  // Use the start of the YAML node, never a line inside a block scalar.
  for (const step of steps) {
    const range = ranges.get(step.path);
    if (!range) {
      unmatched.push(step);
      continue;
    }
    const offset = lineStart(text, range.start);
    const visits = lines.get(offset);
    if (visits) visits.push(step);
    else lines.set(offset, [step]);
  }

  const note = (step: Step, shared: boolean) =>
    (step === focus ? "# → " : "# ") + annotation(step, shared) + newline;
  let result = "";
  let cursor = 0;
  for (const [offset, visits] of [...lines].sort(([a], [b]) => a - b)) {
    result += text.slice(cursor, offset);
    const indent = text.slice(offset).match(/^ */)?.[0] ?? "";
    const shared = visits.some((visit) => visit.path !== visits[0].path);
    for (const visit of visits) {
      result += indent + note(visit, shared);
    }
    cursor = offset;
  }
  result += text.slice(cursor);

  // A blank line here could become part of a trailing |+ scalar.
  if (!steps.length || unmatched.length) {
    if (text && !text.endsWith("\n")) result += newline;
    result +=
      (steps.length
        ? "# " + t("Steps without a matching line")
        : "# " + t("No steps recorded")) + newline;
    for (const step of unmatched) result += note(step, true);
  }
  return result;
}

type Side = Pick<
  Recording,
  "run" | "steps" | "labels" | "ranges" | "text" | "inputs"
>;
type Visit = { path: string; number: number };

// Match occurrences rather than positions in the timeline. Parallel branches
// need not finish in the same order, and a loop can visit one path repeatedly.
function visits(steps: Step[]) {
  const counts = new Map<string, number>();
  const entries = new Map<string, Visit & { step: Step }>();
  for (const step of steps) {
    const path = step.path;
    const number = (counts.get(path) ?? 0) + 1;
    counts.set(path, number);
    entries.set(path + "#" + number, { path, number, step });
  }
  return entries;
}

export function comparisonPair(older: Side, newer: Side) {
  const left = visits(older.steps);
  const right = visits(newer.steps);
  let decision: string | undefined;
  let input: string | undefined;
  let gap: string | undefined;
  for (const [id, { step }] of left) {
    const other = right.get(id)?.step;
    if (!other) gap ??= id;
    else {
      const before = waitStatus(step);
      const after = waitStatus(other);
      if (
        step.outcome !== other.outcome ||
        step.asked !== other.asked ||
        (before && after && before !== after)
      )
        decision ??= id;
      if (evidence(step) !== evidence(other)) input ??= id;
    }
  }
  if (!gap)
    for (const id of right.keys())
      if (!left.has(id)) {
        gap = id;
        break;
      }

  const [beforeInputs, afterInputs] = inputDiff(older.inputs, newer.inputs);
  function side(recording: Side, entries: typeof left, changes: string[]) {
    const { run, steps, labels, text, ranges } = recording;
    const newline = text.includes("\r\n") ? "\r\n" : "\n";
    const summary = [
      t(run.outcome),
      countText(steps.length, "{0} recorded visit", "{0} recorded visits"),
      run.trigger && clip(redact(run.trigger), 100),
    ]
      .filter(Boolean)
      .join(" · ");
    const lines = [
      summary,
      ...changes.map((change) =>
        change.startsWith("field.")
          ? t("Recorded field") + " · " + change.slice(6)
          : change,
      ),
    ];
    if (older.text !== newer.text)
      lines.push(
        t("Recorded YAML differs. Visits are matched by path and occurrence."),
      );
    function describe(title: string, id: string) {
      const { path, number } = left.get(id) ?? right.get(id)!;
      const label = labels.get(path);
      const step = entries.get(id)?.step;
      lines.push(
        [
          title,
          label && clip(redact(label), 100),
          path,
          t("visit {0}", number),
          step ? annotation(step, false) : t("No recorded visit"),
          id === input && step && !evidence(step) && t("Input not recorded"),
          id === input &&
            step &&
            evidence(step) &&
            (entries === left ? "− " : "+ ") + t("Number hidden"),
        ]
          .filter(Boolean)
          .join(" · "),
      );
    }
    if (decision) describe(t("First differing decision"), decision);
    if (input && input !== decision)
      describe(t("First differing input"), input);
    if (!decision && gap) describe(t("Unmatched visit"), gap);
    const focus = decision ?? input ?? gap;
    return (
      lines
        .map(
          (line) => "# " + line.replace(/[\p{Cc}\p{Cf}\s]+/gu, " ") + newline,
        )
        .join("") +
      comparisonText(
        text,
        steps,
        ranges,
        focus ? entries.get(focus)?.step : undefined,
      )
    );
  }
  return [side(older, left, beforeInputs), side(newer, right, afterInputs)];
}
