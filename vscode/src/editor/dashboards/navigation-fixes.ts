import {
  CodeAction,
  CodeActionKind,
  CodeActionTriggerKind,
  type Diagnostic,
  type DiagnosticCollection,
  languages,
  WorkspaceEdit,
} from "vscode";

import { t } from "../../i18n.ts";
import { yamlSelector } from "../completion/source.ts";
import { display } from "../explore/inspection/attributes.ts";

const titles = new Map([
  ["dashboard.card.field", "Change card field"],
  ["dashboard.missing_view", "Change view link"],
  ["dashboard.unknown_action", "Change gesture action"],
  ["dashboard.visibility.condition", "Change visibility condition"],
  ["dashboard.visibility.field", "Change visibility field"],
  ["dashboard.visibility.option", "Change visibility value"],
]);

type ViewIssue = Diagnostic & { replacement?: string; original?: string };

export function registerNavigationFixes(
  problems: Pick<DiagnosticCollection, "get">,
) {
  return languages.registerCodeActionsProvider(
    yamlSelector,
    {
      provideCodeActions(doc, _range, context) {
        const actions: CodeAction[] = [];
        for (const issue of (problems.get(doc.uri) ??
          []) as readonly ViewIssue[]) {
          const title =
            typeof issue.code === "string" && titles.get(issue.code);
          if (
            issue.source !== "Spook" ||
            !title ||
            !issue.replacement ||
            !issue.original ||
            !context.diagnostics.some(
              (item) =>
                item === issue ||
                (item.source === issue.source &&
                  item.code === issue.code &&
                  item.message === issue.message &&
                  item.range.isEqual?.(issue.range)),
            ) ||
            doc.getText(issue.range) !== issue.original
          )
            continue;
          const from = display(issue.original);
          const to = display(issue.replacement);
          const fix = new CodeAction(
            t("{0} from “{1}” to “{2}”", t(title), from, to),
            CodeActionKind.QuickFix,
          );
          fix.diagnostics = [issue];
          fix.edit = new WorkspaceEdit();
          fix.edit.replace(doc.uri, issue.range, issue.replacement);
          actions.push(fix);

          // The review companion is only for an explicit lightbulb request.
          // Automatic requests keep the one-click fix as the only action.
          if (context.triggerKind !== CodeActionTriggerKind.Invoke) continue;

          const review = new CodeAction(
            t("Review “{0}” → “{1}”…", from, to),
            CodeActionKind.QuickFix,
          );
          review.diagnostics = [issue];
          review.edit = new WorkspaceEdit();
          review.edit.replace(doc.uri, issue.range, issue.replacement, {
            label: issue.original + " → " + issue.replacement,
            needsConfirmation: true,
          });
          actions.push(review);
        }
        return actions.length ? actions : undefined;
      },
    },
    { providedCodeActionKinds: [CodeActionKind.QuickFix] },
  );
}
