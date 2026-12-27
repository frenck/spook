import { Diagnostic, DiagnosticSeverity, type TextDocument } from "vscode";

import { rangeOf } from "../../yaml/ranges.ts";
import { blueprintDomain } from "../paths.ts";
import type { ConfigurationSource } from "../workspace.ts";
import { selectorProblems } from "./selector-problems.ts";
import { blueprintProblems } from "./usage.ts";

export async function blueprintDiagnostics(
  doc: TextDocument,
  source: ConfigurationSource,
) {
  // As long as the project is current, it read this same text.
  const known = source.current()
    ? source.data.instanceIndex(source.path)?.items
    : undefined;
  const issues = await blueprintProblems(source, doc.getText(), known);
  if (!source.current()) return [];
  const diagnostics = issues.map((issue) => {
    const diagnostic = new Diagnostic(
      rangeOf(doc, issue),
      issue.message,
      issue.kind === "unused"
        ? DiagnosticSeverity.Hint
        : DiagnosticSeverity.Warning,
    );
    if (issue.kind === "missing") diagnostic.code = "missing-blueprint-input";
    else if ("code" in issue && typeof issue.code === "string")
      diagnostic.code = issue.code;
    return diagnostic;
  });
  if (blueprintDomain(source.path))
    for (const issue of selectorProblems(doc.getText())) {
      const diagnostic = new Diagnostic(
        rangeOf(doc, issue),
        issue.message,
        issue.uncertain ? DiagnosticSeverity.Warning : DiagnosticSeverity.Error,
      );
      diagnostic.code = issue.code;
      diagnostics.push(diagnostic);
    }
  return diagnostics;
}
