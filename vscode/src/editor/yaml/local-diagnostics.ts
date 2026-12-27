import {
  type Diagnostic,
  DiagnosticSeverity,
  type TextDocument,
  workspace,
} from "vscode";

import { selectorProblems } from "../configuration/blueprints/selector-problems.ts";
import type { ValidationSection } from "../configuration/sections.ts";
import type { DocumentKind } from "../drafts/draft.ts";
import { noteProblems } from "../roundtrip/keep-notes.ts";
import { managedLossWarnings } from "../roundtrip/losses.ts";
import { configurationSyntaxIssues } from "../validation/configuration-syntax.ts";
import { durationProblems } from "../validation/duration.ts";
import { responseProblems } from "../validation/response-values.ts";
import { diagnosticsFor } from "./live-diagnostics.ts";

// What is wrong inside YAML that can be read. No home is needed to see it.
export function contentDiagnostics(
  doc: TextDocument,
  kind: DocumentKind,
  section?: ValidationSection,
): Diagnostic[] {
  const diagnostic = diagnosticsFor(doc);
  const durations = section ? durationProblems(section) : [];
  const selectors =
    kind === "script" ? selectorProblems(doc.getText(), "script") : [];
  const responses = section ? responseProblems(section) : [];
  return [
    ...durations.map((problem) =>
      diagnostic(
        { ...problem, code: "duration.unit" },
        DiagnosticSeverity.Error,
      ),
    ),
    ...selectors.map((problem) =>
      diagnostic(
        problem,
        problem.uncertain
          ? DiagnosticSeverity.Warning
          : DiagnosticSeverity.Error,
      ),
    ),
    ...responses.map((problem) =>
      diagnostic(
        problem,
        problem.code === "response.empty"
          ? DiagnosticSeverity.Warning
          : DiagnosticSeverity.Error,
      ),
    ),
  ];
}

// What Home Assistant does not keep from a draft when it is saved.
export function savingDiagnostics(
  doc: TextDocument,
  kind: DocumentKind,
): Diagnostic[] {
  const diagnostic = diagnosticsFor(doc);
  const keepsComments = workspace
    .getConfiguration("spook.cleanup", doc.uri)
    .get("managedComments", true);
  const notes = keepsComments ? noteProblems(doc, kind) : [];
  return [
    ...(kind === "dashboard" || kind === "scene"
      ? []
      : configurationSyntaxIssues(doc, kind)),
    ...notes
      .filter(({ leftAlone }) => !leftAlone)
      .map((issue) => diagnostic(issue, DiagnosticSeverity.Information)),
    ...managedLossWarnings(doc.getText(), keepsComments, notes).map((issue) =>
      diagnostic(issue, DiagnosticSeverity.Warning),
    ),
  ];
}
