import { t } from "../../../i18n.ts";
import {
  CodeAction,
  CodeActionKind,
  languages,
  Range,
  workspace,
  WorkspaceEdit,
} from "vscode";
import type { ConfigurationFile } from "../file-providers.ts";
import { configurationYaml } from "../sections.ts";
import { integrationProblems } from "./integration-problems.ts";

export function registerIntegrationFixes(local: ConfigurationFile) {
  const plans = new WeakMap<CodeAction, () => WorkspaceEdit | undefined>();
  return languages.registerCodeActionsProvider(
    local.selector,
    {
      async provideCodeActions(doc, _range, context, token) {
        const diagnostics = context.diagnostics.filter(
          (item) =>
            item.source === "Spook" &&
            item.code === "configuration.integration",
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
        const area = source.data.area(source.path);
        if (!area) return;
        const syntax = configurationYaml(doc);
        if (syntax.errors.length) return;
        const actions: CodeAction[] = [];
        for (const { start, end, message, replacement } of integrationProblems(
          syntax.contents,
          area,
        )) {
          if (!replacement) continue;
          const range = new Range(doc.positionAt(start), doc.positionAt(end));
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
            plans.set(action, () => {
              if (!valid() || !source.current()) return;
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
