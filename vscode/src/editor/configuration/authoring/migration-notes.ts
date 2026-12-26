import {
  DiagnosticSeverity,
  MarkdownString,
  type TextDocument,
  Uri,
} from "vscode";

import { referral } from "../../../referral.ts";
import { problemDiagnostic } from "../../yaml/problem-diagnostic.ts";
import type { migrationsAt } from "./migration-check.ts";

type Match = Awaited<ReturnType<typeof migrationsAt>>[number];

export function migrationDiagnostic(doc: TextDocument, match: Match) {
  const { start, end, message, warning, history } = match;
  const item = problemDiagnostic(
    doc,
    { start, end, message },
    warning ? DiagnosticSeverity.Warning : DiagnosticSeverity.Error,
  );
  const notes = warning
    ? (history.deprecatedSource ?? history.source)
    : history.source;
  item.code = {
    value: warning ? "configuration.deprecated" : "configuration.migrated",
    target: Uri.parse(referral(notes)),
  };
  return item;
}

function releaseNotes(release: string, url: string) {
  return (
    "[Home Assistant " + release + " release notes](" + referral(url) + ")"
  );
}

export function migrationNotes({ history }: Match) {
  const { version, source, moved, movedSource, deprecated, deprecatedSource } =
    history;
  const notes = new MarkdownString(releaseNotes(version, source));
  if (deprecated && deprecatedSource)
    notes.appendMarkdown(
      "\n\nDeprecation · " + releaseNotes(deprecated, deprecatedSource),
    );
  if (moved && movedSource && movedSource !== source)
    notes.appendMarkdown("\n\nUI setup · " + releaseNotes(moved, movedSource));
  return notes;
}
