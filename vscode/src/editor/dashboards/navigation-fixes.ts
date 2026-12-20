import {
  CodeAction,
  CodeActionKind,
  languages,
  WorkspaceEdit,
  type Diagnostic,
  type DiagnosticCollection,
} from "vscode";
import { yamlSelector } from "../completion/source.ts";

const titles = new Map([
  ["dashboard.card.field", "Change card field to "],
  ["dashboard.missing_view", "Change view link to "],
  ["dashboard.unknown_action", "Change gesture action to "],
  ["dashboard.visibility.condition", "Change visibility condition to "],
  ["dashboard.visibility.field", "Change visibility field to "],
  ["dashboard.visibility.option", "Change visibility value to "],
]);

type ViewIssue = Diagnostic & { replacement?: string; original?: string };

export function registerNavigationFixes(problems: DiagnosticCollection) {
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
            title + issue.replacement,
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
