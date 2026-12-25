import {
  Diagnostic,
  DiagnosticSeverity,
  Range,
  Selection,
  type TextDocument,
  window,
} from "vscode";

import { syntaxCode } from "./syntax-code.ts";
import type { Finding } from "./validation.ts";

const severity = {
  error: DiagnosticSeverity.Error,
  warning: DiagnosticSeverity.Warning,
  info: DiagnosticSeverity.Information,
};

// The places of a finding count from the start of what was checked: a whole
// draft, or one section of a file.
export function diagnosticFor(doc: TextDocument, finding: Finding, start = 0) {
  const item = new Diagnostic(
    new Range(
      doc.positionAt(start + finding.span.start),
      doc.positionAt(start + finding.span.end),
    ),
    finding.message,
    severity[finding.severity],
  );

  // Home Assistant finds the errors. The advice comes from Spook.
  const error = finding.severity === "error";
  item.source = error ? "Home Assistant" : "Spook";
  item.code = error
    ? finding.code
    : syntaxCode(finding.code, finding.path.at(-1));
  return item;
}

export function firstProblem(items: Diagnostic[]): Diagnostic | undefined {
  return (
    items.find((item) => item.severity === DiagnosticSeverity.Error) ?? items[0]
  );
}

// Only when somebody is still looking at it.
export function goTo(doc: TextDocument, range: Range) {
  const editor = window.activeTextEditor;
  if (editor?.document !== doc) return;

  editor.selection = new Selection(range.start, range.end);
  editor.revealRange(range);
}
