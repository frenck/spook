import {
  CodeAction,
  CodeActionKind,
  type Diagnostic,
  type Range,
  type TextDocument,
  WorkspaceEdit,
} from "vscode";

import { t } from "../../i18n.ts";
import { rangeOf } from "../yaml/ranges.ts";
import type { SyntaxFix } from "./modern-syntax.ts";

function fixActions(doc: TextDocument, title: string, fixes: SyntaxFix[]) {
  const direct = fixes.length === 1 ? new WorkspaceEdit() : undefined;
  const review = new WorkspaceEdit();
  let count = 0;
  const labels = new Map<string, number>();
  for (const fix of fixes) {
    for (const change of fix.changes) {
      count++;
      const span = rangeOf(doc, change);
      const label = doc.getText(span) + " → " + change.text;
      labels.set(label, (labels.get(label) ?? 0) + 1);
      direct?.replace(doc.uri, span, change.text, {
        label,
        needsConfirmation: false,
      });
      review.replace(doc.uri, span, change.text, {
        label,
        needsConfirmation: true,
      });
    }
  }
  // Individual key fixes already name both tokens. A dashboard gesture
  // can require several coordinated changes even for a single fix.
  const summary = [...labels]
    .map(([label, count]) =>
      count === 1 ? label : label + " (×" + count + ")",
    )
    .join(", ");
  const edits = count > fixes.length ? ` (${t("{0} edits", count)})` : "";
  if (!direct || fixes[0].findings[0].code === "dashboard_call_service")
    title += edits + " · " + summary;
  const preview = new CodeAction(
    direct ? t("Review {0}…", summary + edits) : title,
    CodeActionKind.QuickFix,
  );
  preview.edit = review;
  if (!direct) return [preview];
  const action = new CodeAction(title, CodeActionKind.QuickFix);
  action.edit = direct;
  action.isPreferred = true;
  return [action, preview];
}

export function syntaxActions(
  doc: TextDocument,
  selection: Range,
  fixes: SyntaxFix[],
  target: "draft" | "file",
  problems: readonly Diagnostic[] = [],
) {
  const actions = fixes
    .filter((fix) =>
      fix.findings.some((finding) =>
        rangeOf(doc, finding.span).intersection(selection),
      ),
    )
    .flatMap((fix) => fixActions(doc, fix.title, [fix]));
  if (actions.length && fixes.length > 1)
    actions.push(
      ...fixActions(
        doc,
        target === "draft"
          ? t("Update all {0} legacy syntax uses in this draft", fixes.length)
          : t("Update all {0} legacy syntax uses in this file", fixes.length),
        fixes,
      ),
    );
  // VS Code lists actions that name the problem they solve first.
  const solved = problems.filter(
    (problem) =>
      problem.source === "Spook" && problem.range.intersection(selection),
  );
  if (solved.length) for (const action of actions) action.diagnostics = solved;
  return actions;
}
