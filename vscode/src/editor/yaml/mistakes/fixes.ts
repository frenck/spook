import {
  CodeAction,
  CodeActionKind,
  type DocumentSelector,
  languages,
  type TextDocument,
  WorkspaceEdit,
} from "vscode";

import { problemFixes } from "../problem-fixes.ts";
import { rangeOf } from "../ranges.ts";
import type { Mistake } from "./mistakes.ts";

type Find = (
  doc: TextDocument,
) => Mistake[] | undefined | Promise<Mistake[] | undefined>;

// Does what the message of a mistake says, and nothing else.
export function registerMistakeFixes(selector: DocumentSelector, find: Find) {
  const provideCodeActions = problemFixes(
    "yaml.syntax",
    find,
    (mistakes, { doc, diagnostics }) =>
      diagnostics.flatMap((diagnostic) => {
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
        for (const edit of mistake.fix.edits)
          action.edit.replace(doc.uri, rangeOf(doc, edit), edit.text);
        return action;
      }),
  );

  return languages.registerCodeActionsProvider(
    selector,
    { provideCodeActions },
    { providedCodeActionKinds: [CodeActionKind.QuickFix] },
  );
}
