import type { Diagnostic, DiagnosticSeverity, TextDocument } from "vscode";

import { compareText, t } from "../../i18n.ts";
import type { CompletionSource } from "../completion/source.ts";
import { display } from "../explore/inspection/attributes.ts";
import type { Node } from "./nodes.ts";

// DiagnosticSeverity values in the VS Code API.
const error: DiagnosticSeverity.Error = 0;
const warning: DiagnosticSeverity.Warning = 1;
const limit = 50;

type Problem = {
  severity: DiagnosticSeverity;
  start: number;
  end: number;
  line: number;
  label: string;
};

// What the checks say about the part of the document that is in the outline.
function problemsIn(
  doc: TextDocument,
  source: CompletionSource,
  diagnostics: readonly Diagnostic[],
) {
  const sourceEnd = source.start + source.text.length;
  const problems = new Map<string, Problem>();
  for (const { source: check, severity, range, message } of diagnostics) {
    // Validation of a managed draft attributes server errors to Home Assistant.
    if (
      check !== "Spook" &&
      check !== "Spook templates" &&
      !(check === "Home Assistant" && doc.uri.scheme === "spook")
    )
      continue;
    if (severity !== error && severity !== warning) continue;

    // Unlike the YAML outline, diagnostics already use document coordinates.
    const start = doc.offsetAt(range.start);
    const end = doc.offsetAt(range.end);
    if (start < source.start || end > sourceEnd) continue;
    const label = display(message, 160);
    if (!label) continue;

    // Two checks can report the same finding. Keep the higher severity.
    const identity = JSON.stringify([start, end, label]);
    if (problems.has(identity) && severity === warning) continue;
    const line = range.start.line + 1;
    problems.set(identity, { severity, start, end, line, label });
  }
  return [...problems.values()];
}

export function problemGroup(
  doc: TextDocument,
  source: CompletionSource,
  diagnostics: readonly Diagnostic[],
): Node | undefined {
  const problems = problemsIn(doc, source, diagnostics);
  if (!problems.length) return;

  problems.sort(
    (a, b) =>
      a.severity - b.severity ||
      a.start - b.start ||
      a.end - b.end ||
      compareText(a.label, b.label),
  );
  const counts = new Map<string, number>();
  const children = problems
    .slice(0, limit)
    .map(({ severity, start, end, line, label }) => {
      const place = `problems/${start}/${end}`;
      const index = counts.get(place) ?? 0;
      counts.set(place, index + 1);
      return {
        id: place + "/" + index,
        label,
        description: t("Line {0}", line),
        icon: severity === error ? "error" : "warning",
        target: { start, end },
        children: [],
      };
    });
  const { length } = problems;
  return {
    id: "problems",
    label: t("Problems"),
    icon: "issues",
    description:
      length > limit ? t("{0} of {1}", limit, length) : String(length),
    children,
  };
}
