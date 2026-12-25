import {
  CodeActionKind,
  Diagnostic,
  DiagnosticSeverity,
  type Disposable,
  languages,
  type TextDocument,
  workspace,
} from "vscode";

import { cleanupProblems, suggestions } from "../cleanup/analysis.ts";
import type { ConfigurationFile } from "../configuration/file-providers.ts";
import { flowContext } from "../configuration/package-scope.ts";
import { rangeOf } from "../yaml/ranges.ts";
import { syntaxCode } from "./syntax-code.ts";
import { syntaxActions } from "./validation-editor.ts";

export function configurationSyntaxIssues(
  doc: TextDocument,
  domain?: string,
): Diagnostic[] {
  const settings = workspace.getConfiguration("spook.checks", doc.uri);
  return cleanupProblems(
    doc,
    domain,
    settings.get("oldSyntax", true),
    settings.get("deviceTriggers", true),
  ).map(({ message, code, start, end }) => {
    const item = new Diagnostic(
      rangeOf(doc, { start, end }),
      message,
      DiagnosticSeverity.Warning,
    );
    item.source = "Spook";
    item.code = syntaxCode(
      code,
      code === "template_keys" ? doc.getText(item.range) : undefined,
    );
    return item;
  });
}

export function registerConfigurationSyntax(
  local: ConfigurationFile,
): Disposable {
  return languages.registerCodeActionsProvider(
    local.selector,
    {
      async provideCodeActions(doc, selection, context, token) {
        if (context.only && !context.only.contains(CodeActionKind.QuickFix))
          return;
        const version = doc.version;
        const source = await local.source(doc);
        if (
          !source?.current() ||
          token.isCancellationRequested ||
          version !== doc.version
        )
          return;
        const fixes = suggestions(doc, flowContext(source));
        return syntaxActions(
          doc,
          selection,
          fixes,
          "file",
          context.diagnostics,
        );
      },
    },
    { providedCodeActionKinds: [CodeActionKind.QuickFix] },
  );
}
