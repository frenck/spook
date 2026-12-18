import {
  CodeAction,
  CodeActionKind,
  languages,
  Range,
  SnippetString,
  SnippetTextEdit,
  WorkspaceEdit,
  type TextDocument,
  type Uri,
} from "vscode";
import type { Draft } from "./draft.ts";
import type { HomeData } from "./home-data.ts";
import { requiredInputs } from "./required-inputs.ts";

export function registerInputFixes(
  lookup: (uri: Uri) => Draft | undefined,
  dataFor: (doc: TextDocument) => HomeData | undefined,
) {
  return languages.registerCodeActionsProvider(
    { scheme: "spook" },
    {
      async provideCodeActions(doc, range, context, token) {
        if (context.only && !context.only.contains(CodeActionKind.QuickFix))
          return;
        const draft = lookup(doc.uri);
        const data = dataFor(doc);
        if (
          !draft ||
          draft.kind === "dashboard" ||
          !data ||
          token.isCancellationRequested
        )
          return;
        const version = doc.version;
        const plan = await requiredInputs(
          doc.getText(),
          doc.offsetAt(range.start),
          data,
        );
        if (
          !plan ||
          token.isCancellationRequested ||
          doc.isClosed ||
          doc.version !== version ||
          dataFor(doc) !== data
        )
          return;

        const action = new CodeAction(
          "Add missing required fields — " + plan.fields.join(", "),
          CodeActionKind.QuickFix,
        );
        const edit = SnippetTextEdit.replace(
          new Range(doc.positionAt(plan.start), doc.positionAt(plan.end)),
          new SnippetString(plan.snippet),
        );
        edit.keepWhitespace = true;
        action.edit = new WorkspaceEdit();
        action.edit.set(doc.uri, [edit]);
        return [action];
      },
    },
    { providedCodeActionKinds: [CodeActionKind.QuickFix] },
  );
}
