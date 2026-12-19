import {
  CodeAction,
  CodeActionKind,
  CodeActionTriggerKind,
  languages,
  Range,
  WorkspaceEdit,
} from "vscode";
import { yamlSelector, type ResolveSource } from "../completion/source.ts";
import { checkSectionEdit } from "../configuration/sections.ts";
import { scriptCallFix } from "./call-style.ts";

export function registerScriptCalls(resolve: ResolveSource) {
  const kind = CodeActionKind.RefactorRewrite;
  return languages.registerCodeActionsProvider(
    yamlSelector,
    {
      async provideCodeActions(doc, range, context, token) {
        if (
          context.triggerKind === CodeActionTriggerKind.Automatic ||
          (context.only && !context.only.contains(kind))
        )
          return;
        if (
          !/\b(action|service):\s*['"]?script\./.test(
            doc.lineAt(range.start.line).text,
          )
        )
          return;
        const cursor = doc.offsetAt(range.start);
        const source = await resolve(doc, cursor);
        if (
          !source?.data ||
          !source.kind ||
          source.kind === "dashboard" ||
          !source.current() ||
          token.isCancellationRequested
        )
          return;
        const { data, start, text } = source;
        const scripts = await data.scripts().catch(() => undefined);
        if (!scripts || !source.current() || token.isCancellationRequested)
          return;
        const fix = scriptCallFix(text, cursor - start, scripts);
        if (!fix) return;
        const catalog = await data.actions().catch(() => undefined);
        if (
          !catalog?.known?.has(fix.id) ||
          !catalog.known.has("script.turn_on") ||
          !source.current() ||
          token.isCancellationRequested
        )
          return;
        if (doc.uri.scheme !== "spook") {
          try {
            checkSectionEdit(doc, source);
          } catch {
            return;
          }
        }
        const action = new CodeAction(fix.title, kind);
        action.edit = new WorkspaceEdit();
        for (const change of fix.changes) {
          const span = new Range(
            doc.positionAt(start + change.start),
            doc.positionAt(start + change.end),
          );
          action.edit.replace(doc.uri, span, change.text);
        }
        return [action];
      },
    },
    { providedCodeActionKinds: [kind] },
  );
}
