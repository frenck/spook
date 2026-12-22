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
} from "vscode";
import { t } from "../../../i18n.ts";
import { yamlSelector, type ResolveSource } from "../../completion/source.ts";
import { checkSectionEdit } from "../../configuration/sections.ts";
import { selectedSteps } from "../wrap/steps.ts";
import { reshapes, type Reshaped, type Shape } from "./plan.ts";

function title(shape: Shape, { waitsFor }: Reshaped) {
  switch (shape) {
    case "combine":
      return t("Combine into one step");
    case "split":
      return t("Split into a step for each entity");
    case "choose":
      return t("Convert to choose");
    case "if":
      return t("Convert to if / then");
    case "otherwise":
      return t("Add what happens otherwise");
    case "option":
      return t("Add an option");
    case "later":
      return waitsFor
        ? t("Switch back once {0} is off", waitsFor)
        : t("Switch back after a while");
  }
}

function edit(doc: TextDocument, offset: number, reshaped: Reshaped) {
  const { start, end, head, placeholder, tail } = reshaped;
  const range = new Range(
    doc.positionAt(offset + start),
    doc.positionAt(offset + end),
  );
  const result = new WorkspaceEdit();
  if (tail === undefined) {
    result.replace(doc.uri, range, head);
    return result;
  }
  const snippet = new SnippetString().appendText(head);
  if (placeholder) snippet.appendPlaceholder(placeholder);
  else snippet.appendTabstop(0);
  const change = SnippetTextEdit.replace(range, snippet.appendText(tail));
  change.keepWhitespace = true;
  result.set(doc.uri, [change]);
  return result;
}

// The same steps in another form, or the part that usually comes next.
export function registerStepReshaping(resolve: ResolveSource) {
  const kind = CodeActionKind.RefactorRewrite;
  return languages.registerCodeActionsProvider(
    yamlSelector,
    {
      async provideCodeActions(doc, selection, context, token) {
        if (
          context.triggerKind === CodeActionTriggerKind.Automatic ||
          (context.only && !context.only.intersects(kind))
        )
          return;
        const at = doc.offsetAt(selection.start);
        const source = await resolve(doc, at);
        if (token.isCancellationRequested || !source?.current()) return;
        // Whole lines end at the start of the next one, which is not selected.
        const picked = doc.getText(selection);
        const from = at - source.start + Math.max(picked.search(/\S/), 0);
        const to = at - source.start + picked.trimEnd().length;
        const steps = selectedSteps(
          source.text,
          source.kind,
          from,
          Math.max(from, to),
        );
        if (!steps) return;
        const found = reshapes(source.text, source.kind, steps);
        if (!found.length) return;
        if (doc.uri.scheme !== "spook") {
          try {
            checkSectionEdit(doc, source);
          } catch {
            return;
          }
        }

        return found.map(([shape, reshaped]) => {
          const action = new CodeAction(title(shape, reshaped), kind);
          action.edit = edit(doc, source.start, reshaped);
          if (reshaped.suggest)
            action.command = {
              command: "editor.action.triggerSuggest",
              title: t("Suggest values"),
            };
          return action;
        });
      },
    },
    { providedCodeActionKinds: [kind] },
  );
}
