import {
  CodeAction,
  CodeActionKind,
  languages,
  Range,
  workspace,
  WorkspaceEdit,
  type DocumentSelector,
  type TextDocument,
} from "vscode";
import type { Mistake } from "./mistakes.ts";

type Find = (
  doc: TextDocument,
) => Mistake[] | undefined | Promise<Mistake[] | undefined>;

// Does what the message of a mistake says, and nothing else.
export function registerMistakeFixes(selector: DocumentSelector, find: Find) {
  return languages.registerCodeActionsProvider(
    selector,
    {
      async provideCodeActions(doc, _range, context, token) {
        const diagnostics = context.diagnostics.filter(
          ({ source, code }) => source === "Spook" && code === "yaml.syntax",
        );
        const { version } = doc;
        const valid = () =>
          workspace.isTrusted &&
          !doc.isClosed &&
          version === doc.version &&
          !token.isCancellationRequested;
        if (!diagnostics.length || !valid()) return;
        const mistakes = await find(doc);
        if (!mistakes || !valid()) return;

        return diagnostics.flatMap((diagnostic) => {
          const start = doc.offsetAt(diagnostic.range.start);
          const mistake = mistakes.find(
            (one) => one.start === start && one.message === diagnostic.message,
          );
          if (!mistake?.fix) return [];
          const action = new CodeAction(
            mistake.fix.title,
            CodeActionKind.QuickFix,
          );
          action.diagnostics = [diagnostic];
          action.isPreferred = true;
          action.edit = new WorkspaceEdit();
          for (const { start, end, text } of mistake.fix.edits)
            action.edit.replace(
              doc.uri,
              new Range(doc.positionAt(start), doc.positionAt(end)),
              text,
            );
          return action;
        });
      },
    },
    { providedCodeActionKinds: [CodeActionKind.QuickFix] },
  );
}
