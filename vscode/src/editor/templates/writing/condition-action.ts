import {
  CodeAction,
  CodeActionKind,
  CodeActionTriggerKind,
  languages,
  Range,
  WorkspaceEdit,
} from "vscode";
import { t } from "../../../i18n.ts";
import { yamlSelector, type ResolveSource } from "../../completion/source.ts";
import { checkSectionEdit } from "../../configuration/sections.ts";
import { conditionRewrite } from "./condition.ts";

// A normal condition shows up in the visual editor and in traces with its own
// name. A template that says the same does not.
export function registerNormalConditions(resolve: ResolveSource) {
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
        const rewrite = conditionRewrite(
          source.text,
          source.kind,
          start - source.start,
        );
        if (!rewrite) return;
        if (doc.uri.scheme !== "spook") {
          try {
            checkSectionEdit(doc, source);
          } catch {
            return;
          }
        }

        const action = new CodeAction(
          t("Use a normal condition instead of a template"),
          kind,
        );
        const at = (offset: number) => doc.positionAt(source.start + offset);
        action.edit = new WorkspaceEdit();
        action.edit.replace(
          doc.uri,
          new Range(at(rewrite.start), at(rewrite.end)),
          rewrite.text,
        );
        return [action];
      },
    },
    { providedCodeActionKinds: [kind] },
  );
}
