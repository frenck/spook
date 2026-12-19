import type { Step } from "./trace-data.ts";

function annotation(step: Step, includePath: boolean) {
  return [includePath && step.path, step.outcome, step.detail]
    .filter(Boolean)
    .join(" · ")
    .replace(/[\p{Cc}\s]+/gu, " ");
}

export function comparisonText(
  text: string,
  steps: Step[],
  ranges: Map<string, { start: number; end: number }>,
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
    const offset = text.lastIndexOf("\n", range.start - 1) + 1;
    const visits = lines.get(offset);
    if (visits) visits.push(step);
    else lines.set(offset, [step]);
  }

  let result = "";
  let cursor = 0;
  for (const [offset, visits] of [...lines].sort(([a], [b]) => a - b)) {
    result += text.slice(cursor, offset);
    const indent = text.slice(offset).match(/^ */)?.[0] ?? "";
    const shared = visits.some((visit) => visit.path !== visits[0].path);
    for (const visit of visits) {
      result += indent + "# " + annotation(visit, shared) + newline;
    }
    cursor = offset;
  }
  result += text.slice(cursor);

  // A blank line here could become part of a trailing |+ scalar.
  if (!steps.length || unmatched.length) {
    if (text && !text.endsWith("\n")) result += newline;
    result +=
      (steps.length
        ? "# Steps without a matching line"
        : "# No steps recorded") + newline;
    for (const step of unmatched)
      result += "# " + annotation(step, true) + newline;
  }
  return result;
}
