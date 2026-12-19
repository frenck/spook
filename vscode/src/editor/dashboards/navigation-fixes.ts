import {
  CodeAction,
  CodeActionKind,
  languages,
  WorkspaceEdit,
  type Diagnostic,
  type DiagnosticCollection,
} from "vscode";
import { yamlSelector } from "../completion/source.ts";

type ViewIssue = Diagnostic & { replacement?: string; original?: string };

export function registerNavigationFixes(problems: DiagnosticCollection) {
  return languages.registerCodeActionsProvider(
    yamlSelector,
    {
      provideCodeActions(doc, _range, context) {
        const actions: CodeAction[] = [];
        for (const issue of (problems.get(doc.uri) ??
          []) as readonly ViewIssue[]) {
          if (
            issue.source !== "Spook" ||
            (issue.code !== "dashboard.missing_view" &&
              issue.code !== "dashboard.unknown_action") ||
            !issue.replacement ||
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
          const fix = new CodeAction(
            (issue.code === "dashboard.unknown_action"
              ? "Change gesture action to "
              : "Change view link to ") + issue.replacement,
            CodeActionKind.QuickFix,
          );
          fix.diagnostics = [issue];
          fix.edit = new WorkspaceEdit();
          fix.edit.replace(doc.uri, issue.range, issue.replacement);
          actions.push(fix);
        }
        return actions.length ? actions : undefined;
      },
    },
    { providedCodeActionKinds: [CodeActionKind.QuickFix] },
  );
}
