import { CodeAction, CodeActionKind, languages, WorkspaceEdit } from "vscode";

import { t } from "../../../i18n.ts";
import { editsWhenSelected } from "../../yaml/problem-fixes.ts";
import { rangeOf } from "../../yaml/ranges.ts";
import type { BlueprintHome } from "../blueprints/editor.ts";
import { fileFixes } from "../file-fixes.ts";
import type { ConfigurationFile } from "../file-providers.ts";
import { migrationsAt } from "./migration-check.ts";
import { removal } from "./remove-integration.ts";

export function registerMigrationFixes(
  local: ConfigurationFile,
  live: BlueprintHome,
) {
  const edits = editsWhenSelected();
  const provideCodeActions = fileFixes(
    local,
    "configuration.migrated",
    async (source, { doc, diagnostics, unchanged, token }) => {
      const matches = await migrationsAt(doc, source, live);
      if (!unchanged() || !source.current() || token.isCancellationRequested)
        return;

      const actions: CodeAction[] = [];
      for (const match of matches) {
        const key = rangeOf(doc, match);
        const diagnostic = diagnostics.find((item) => item.range.isEqual(key));
        if (match.canRemove === false || !diagnostic || !match.current())
          continue;
        const change = removal(doc.getText(), match.start, match.end);
        if (!change) continue;

        const title = t(
          "Remove obsolete {0} YAML… (verify settings in Home Assistant first)",
          match.platform ?? match.domain,
        );
        const action = new CodeAction(title, CodeActionKind.QuickFix);
        action.diagnostics = [diagnostic];
        edits.set(action, () => {
          if (!unchanged() || !source.current() || !match.current()) return;
          const edit = new WorkspaceEdit();
          edit.replace(doc.uri, rangeOf(doc, change), change.text, {
            label: title,
            needsConfirmation: true,
          });
          return edit;
        });
        actions.push(action);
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
