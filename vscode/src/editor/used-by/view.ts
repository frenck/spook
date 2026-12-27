import {
  CodeLens,
  Diagnostic,
  DiagnosticSeverity,
  Range,
  type TextDocument,
  type Uri,
} from "vscode";

import { type Away, awayNotice } from "../../connection/away.ts";
import { t } from "../../i18n.ts";
import { type Change, lineBreaks } from "../validation/calm/moved-range.ts";
import { rangeOf } from "../yaml/ranges.ts";
import type { Findings, UserCount } from "./gather.ts";
import type { Page } from "./pages.ts";
import type { Subject } from "./subjects.ts";
import { misfitText, neverCounted, usedByLine } from "./words.ts";

// One line above a script, a blueprint or a macro, and what is behind it.
export type View = Findings & {
  subject: Pick<Subject, "kind" | "id" | "name">;
  line: number;
  counted?: UserCount;
};

export const showUsersCommand = "spook.showUsers";

export type MacroCommand = { command: string; title: () => string };

export function title({ subject, counted, findings }: View) {
  if (!counted) return t("Looking for who uses this…");
  const misfits = new Set(findings.flatMap(({ users }) => users));
  return usedByLine({
    ...counted,
    kind: subject.kind,
    users: counted.users.map((user) => ({
      kind: user.kind,
      misfit: misfits.has(user),
    })),
  });
}

export function notes({ subject, counted }: View, away?: Away) {
  return [
    away && awayNotice(away),
    ...(counted?.gaps ?? []),
    ...(counted && !counted.users.length ? counted.doubts : []),
    !away && counted?.problem,
    ...neverCounted(subject.kind),
  ].flatMap((note) => note || []);
}

// The line stays above its item while the person types above it.
export function movedLine(line: number, changes: readonly Change[]) {
  let moved = line;
  for (const { range, text } of changes) {
    const { start, end } = range;
    const above = end.line < line || (end.line === line && !end.character);
    if (above || (start.line < line && end.line === line))
      moved += lineBreaks(text) - (end.line - start.line);
  }
  return Math.max(0, moved);
}

export function sameView(a: View[] | undefined, b: View[]) {
  return (
    a?.length === b.length &&
    b.every(
      (view, index) =>
        view.line === a[index].line &&
        view.subject.id === a[index].subject.id &&
        title(view) === title(a[index]),
    )
  );
}

export function misfitProblems(
  doc: TextDocument,
  { subjects }: Page,
  views: View[],
) {
  return views.flatMap(({ findings }, index) => {
    const { kind, spanOf } = subjects[index];
    return findings.map(({ misfit, users }) => {
      const names = users.map(({ name }) => name);
      const problem = new Diagnostic(
        rangeOf(doc, spanOf(misfit.name)),
        misfitText(kind, misfit, names),
        DiagnosticSeverity.Warning,
      );
      problem.source = "Spook";
      problem.code = kind + ".used_by";
      return problem;
    });
  });
}

export function viewLenses(
  uri: Uri,
  view: View,
  macroCommand: MacroCommand,
  away?: Away,
) {
  const range = new Range(view.line, 0, view.line, 0);
  const { kind, id } = view.subject;
  const line = new CodeLens(range, {
    title: title(view),
    tooltip: notes(view, away).join("\n\n"),
    command: showUsersCommand,
    arguments: [uri.toString(), id],
  });
  if (kind !== "macro") return [line];
  return [
    line,
    new CodeLens(range, {
      title: macroCommand.title(),
      command: macroCommand.command,
      arguments: [uri, id],
    }),
  ];
}
