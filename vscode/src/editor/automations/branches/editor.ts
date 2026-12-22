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
import { triggerBranches } from "./plan.ts";

// One automation with several triggers usually does something else for each.
export function registerTriggerBranches(resolve: ResolveSource) {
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
        const cursor = doc.offsetAt(range.start);
        const source = await resolve(doc, cursor);
        if (token.isCancellationRequested || !source?.current()) return;
        if (source.kind !== "automation") return;
        const edits = triggerBranches(source.text, cursor - source.start);
        if (!edits) return;
        if (doc.uri.scheme !== "spook") {
          try {
            checkSectionEdit(doc, source);
          } catch {
            return;
          }
        }

        const action = new CodeAction(
          t("Give every trigger its own steps"),
          kind,
        );
        const at = (offset: number) => doc.positionAt(source.start + offset);
        action.edit = new WorkspaceEdit();
        for (const { start, end, text } of edits)
          action.edit.replace(doc.uri, new Range(at(start), at(end)), text);
        return [action];
      },
    },
    { providedCodeActionKinds: [kind] },
  );
}
