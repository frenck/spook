import { t } from "../../i18n.ts";
import {
  CodeAction,
  CodeActionKind,
  CodeActionTriggerKind,
  languages,
  workspace,
  type Disposable,
} from "vscode";
import { yamlSelector, type ResolveSource } from "../completion/source.ts";
import { decodedTemplate, selectedTemplate, templateText } from "./decoded.ts";

export function registerInspectionActions(resolve: ResolveSource): Disposable {
  const kind = CodeActionKind.Refactor;
  return languages.registerCodeActionsProvider(
    yamlSelector,
    {
      async provideCodeActions(doc, range, context, token) {
        if (
          token.isCancellationRequested ||
          context.triggerKind === CodeActionTriggerKind.Automatic ||
          (context.only && !context.only.contains(kind)) ||
          /(?:^|\/)secrets\.ya?ml$/i.test(doc.uri.path)
        )
          return;
        const { version } = doc;
        const start = doc.offsetAt(range.start);
        const end = doc.offsetAt(range.end);
        const source = await resolve(doc, start);
        if (
          !source?.current() ||
          token.isCancellationRequested ||
          doc.isClosed ||
          doc.version !== version ||
          start < source.start ||
          end > source.start + source.text.length
        )
          return;

        const offset = start - source.start;
        const text = templateText(source, doc);
        const scalar = decodedTemplate(text, offset);
        if (!scalar || end - source.start > scalar.end) return;
        const template =
          end > start
            ? selectedTemplate(text, offset, end - source.start)
            : scalar.value;
        if (!template) return;

        // Keep private YAML out of command arguments. The command checks
        // the document and selection again before reading the template.
        const actions: CodeAction[] = [];
        function offer(title: string, command: string) {
          const action = new CodeAction(title, kind);
          action.command = {
            command,
            title,
            arguments: [{ uri: doc.uri.toString(), version, start, end }],
          };
          actions.push(action);
        }
        offer(t("Inspect Decoded Template"), "spook.decodeTemplate");
        if (/!secret\b/i.test(template)) return actions;
        const connected = source.data && workspace.isTrusted;
        if (connected) offer(t("Render Template"), "spook.renderTemplate");
        // Writing needs no home. The scratchpad says what a result needs.
        offer(t("Try in Scratchpad"), "spook.tryInScratchpad");
        if (connected && template.length <= 4096)
          offer(t("Watch Template"), "spook.watchTemplate");
        return actions;
      },
    },
    { providedCodeActionKinds: [kind] },
  );
}
