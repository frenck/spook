import { CodeAction, CodeActionKind, languages, WorkspaceEdit } from "vscode";

import { t } from "../../../i18n.ts";
import { editsWhenSelected } from "../../yaml/problem-fixes.ts";
import { rangeOf } from "../../yaml/ranges.ts";
import { fileFixes } from "../file-fixes.ts";
import type { ConfigurationFile } from "../file-providers.ts";
import { configurationYaml } from "../sections.ts";
import { integrationProblems } from "./integration-problems.ts";

export function registerIntegrationFixes(local: ConfigurationFile) {
  const edits = editsWhenSelected();
  const provideCodeActions = fileFixes(
    local,
    "configuration.integration",
    (source, { doc, diagnostics, unchanged }) => {
      const area = source.data.area(source.path);
      if (!area) return;
      const syntax = configurationYaml(doc);
      if (syntax.errors.length) return;

      const actions: CodeAction[] = [];
      for (const problem of integrationProblems(syntax.contents, area)) {
        const { start, end, message, replacement } = problem;
        if (!replacement) continue;
        const range = rangeOf(doc, problem);
        const diagnostic = diagnostics.find(
          (item) => item.message === message && item.range.isEqual(range),
        );
        if (!diagnostic) continue;

        const old = doc.getText().slice(start, end);
        for (const review of [false, true]) {
          const title = review
            ? t("Review “{0}” → “{1}”…", old, replacement)
            : t("Change “{0}” to “{1}”", old, replacement);
          const action = new CodeAction(title, CodeActionKind.QuickFix);
          action.diagnostics = [diagnostic];
          edits.set(action, () => {
            if (!unchanged() || !source.current()) return;
            const edit = new WorkspaceEdit();
            edit.replace(
              doc.uri,
              range,
              replacement,
              review ? { label: title, needsConfirmation: true } : undefined,
            );
            return edit;
          });
          actions.push(action);
        }
      }
      return actions;
    },
  );

  return languages.registerCodeActionsProvider(
    local.selector,
    { provideCodeActions, resolveCodeAction: edits.resolveCodeAction },
    { providedCodeActionKinds: [CodeActionKind.QuickFix] },
  );
}
