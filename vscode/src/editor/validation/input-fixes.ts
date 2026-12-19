import {
  CodeAction,
  CodeActionKind,
  CodeActionTriggerKind,
  languages,
  Range,
  SnippetString,
  SnippetTextEdit,
  WorkspaceEdit,
  type TextDocument,
  type Uri,
} from "vscode";
import type { Draft } from "../drafts/draft.ts";
import type { HomeData } from "../home/home-data.ts";
import { inputProblems } from "./input-problems.ts";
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
        const text = doc.getText();
        const offset = doc.offsetAt(range.start);
        const cancelled = () =>
          token.isCancellationRequested ||
          doc.isClosed ||
          doc.version !== version ||
          dataFor(doc) !== data;
        const [plan, problems] = await Promise.all([
          requiredInputs(text, offset, data),
          context.triggerKind === CodeActionTriggerKind.Automatic &&
          !context.diagnostics.some((issue) => issue.source === "Spook")
            ? []
            : inputProblems(
                text,
                (name, scope) =>
                  scope === "action"
                    ? data.schema(name)
                    : data.platforms.schema(scope, name),
                cancelled,
                offset,
              ),
        ]);
        if (cancelled()) return;
        const actions = problems.flatMap(({ start, end, replacements }) =>
          replacements.map((value) => {
            const fix = new CodeAction(
              "Replace with " + value,
              CodeActionKind.QuickFix,
            );
            fix.edit = new WorkspaceEdit();
            fix.edit.replace(
              doc.uri,
              new Range(doc.positionAt(start), doc.positionAt(end)),
              value,
            );
            return fix;
          }),
        );
        if (!plan) return actions;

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
        return [...actions, action];
      },
    },
    { providedCodeActionKinds: [CodeActionKind.QuickFix] },
  );
}
