import { flowContext } from "../configuration/package-scope.ts";
import {
  CodeActionKind,
  Diagnostic,
  DiagnosticSeverity,
  languages,
  Range,
  type Disposable,
  type TextDocument,
} from "vscode";
import type { ConfigurationFile } from "../configuration/file-providers.ts";
import { cachedAnalysis } from "../configuration/sections.ts";
import { configurationSyntaxFixes } from "./modern-syntax.ts";
import { syntaxActions } from "./validation-editor.ts";

const suggestions = cachedAnalysis(configurationSyntaxFixes);

export function configurationSyntaxIssues(
  doc: TextDocument,
  domain?: string,
): Diagnostic[] {
  return suggestions(doc, domain).map(
    ({ title, findings: [{ code, span }] }) => {
      const item = new Diagnostic(
        new Range(doc.positionAt(span.start), doc.positionAt(span.end)),
        title,
        DiagnosticSeverity.Information,
      );
      item.source = "Spook";
      item.code = code;
      return item;
    },
  );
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
        return syntaxActions(doc, selection, fixes, "file");
      },
    },
    { providedCodeActionKinds: [CodeActionKind.QuickFix] },
  );
}
