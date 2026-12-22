import {
  CodeAction,
  CodeActionKind,
  CodeActionTriggerKind,
  languages,
  Range,
  SnippetString,
  SnippetTextEdit,
  WorkspaceEdit,
} from "vscode";
import { t } from "../../../i18n.ts";
import { yamlSelector, type ResolveSource } from "../../completion/source.ts";
import {
  selectedCards,
  stacks,
  unwrapCards,
  visibilityLines,
  wrapCards,
  type Stack,
} from "./wrap.ts";

function title(type: Stack) {
  switch (type) {
    case "horizontal-stack":
      return t("Put side by side in a stack");
    case "vertical-stack":
      return t("Put below each other in a stack");
    case "grid":
      return t("Put in a grid");
  }
}

// Refactorings for the selected cards, or for the card at the cursor.
export function registerCardWrapping(resolve: ResolveSource) {
  const kind = CodeActionKind.RefactorRewrite;
  return languages.registerCodeActionsProvider(
    yamlSelector,
    {
      async provideCodeActions(doc, range, context, token) {
        if (
          context.triggerKind === CodeActionTriggerKind.Automatic ||
          (context.only && !context.only.intersects(kind))
        )
          return;
        const start = doc.offsetAt(range.start);
        const source = await resolve(doc, start);
        if (token.isCancellationRequested || !source?.current()) return;
        if (source.kind !== "dashboard") return;

        const picked = doc.getText(range);
        const lead = picked.trim() ? picked.search(/\S/) : 0;
        const from = start - source.start + lead;
        const to = Math.max(from, from - lead + picked.trimEnd().length);
        const cards = selectedCards(source.text, from, to);
        if (!cards) return;

        const at = (offset: number) => doc.positionAt(source.start + offset);
        const span = new Range(at(cards.start), at(cards.end));
        const rewrite = (name: string, text: string) => {
          const action = new CodeAction(name, kind);
          action.edit = new WorkspaceEdit();
          action.edit.replace(doc.uri, span, text);
          return action;
        };
        const result = stacks.map((type) =>
          rewrite(title(type), wrapCards(cards, type)),
        );
        const loose = unwrapCards(source.text, cards);
        if (loose)
          result.push(rewrite(t("Take the cards out of this stack"), loose));

        const visibility = visibilityLines(cards);
        if (visibility) {
          const action = new CodeAction(t("Show only when…"), kind);
          const snippet = new SnippetString()
            .appendText(visibility)
            .appendTabstop(0);
          const end = at(cards.end);
          const edit = SnippetTextEdit.replace(new Range(end, end), snippet);
          edit.keepWhitespace = true;
          action.edit = new WorkspaceEdit();
          action.edit.set(doc.uri, [edit]);
          action.command = {
            command: "editor.action.triggerSuggest",
            title: t("Suggest values"),
          };
          result.push(action);
        }
        return result;
      },
    },
    { providedCodeActionKinds: [kind] },
  );
}
