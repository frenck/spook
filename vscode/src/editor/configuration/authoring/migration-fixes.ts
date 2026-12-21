import { t } from "../../../i18n.ts";
import {
  CodeAction,
  CodeActionKind,
  languages,
  Range,
  workspace,
  WorkspaceEdit,
} from "vscode";
import type { BlueprintHome } from "../blueprints/editor.ts";
import type { ConfigurationFile } from "../file-providers.ts";
import { migrationsAt } from "./migration-check.ts";
import { removal } from "./remove-integration.ts";

export function registerMigrationFixes(
  local: ConfigurationFile,
  live: BlueprintHome,
) {
  const plans = new WeakMap<CodeAction, () => WorkspaceEdit | undefined>();
  return languages.registerCodeActionsProvider(
    local.selector,
    {
      async provideCodeActions(doc, _range, context, token) {
        const diagnostics = context.diagnostics.filter(
          (item) =>
            item.source === "Spook" &&
            (typeof item.code === "object" ? item.code.value : item.code) ===
              "configuration.migrated",
        );
        const version = doc.version;
        const valid = () =>
          doc === local.doc &&
          workspace.isTrusted &&
          !doc.isClosed &&
          version === doc.version;
        if (!diagnostics.length || !valid() || token.isCancellationRequested)
          return;
        const source = await local.source(doc);
        if (!source?.current() || !valid() || token.isCancellationRequested)
          return;
        const matches = await migrationsAt(doc, source, live);
        if (!valid() || !source.current() || token.isCancellationRequested)
          return;
        const range = (span: { start: number; end: number }) =>
          new Range(doc.positionAt(span.start), doc.positionAt(span.end));
        const actions: CodeAction[] = [];
        for (const match of matches) {
          const key = range(match);
          const diagnostic = diagnostics.find((item) =>
            item.range.isEqual(key),
          );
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
          // Resolve only on selection. A link or document can change while the menu is open.
          plans.set(action, () => {
            if (!valid() || !source.current() || !match.current()) return;
            const edit = new WorkspaceEdit();
            edit.replace(doc.uri, range(change), change.text, {
              label: title,
              needsConfirmation: true,
            });
            return edit;
          });
          actions.push(action);
        }
        return actions;
      },
      resolveCodeAction(action, token) {
        action.edit = token.isCancellationRequested
          ? undefined
          : plans.get(action)?.();
        return action;
      },
    },
    { providedCodeActionKinds: [CodeActionKind.QuickFix] },
  );
}
