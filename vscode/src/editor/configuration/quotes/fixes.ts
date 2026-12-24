import {
  CodeAction,
  CodeActionKind,
  languages,
  Range,
  workspace,
  WorkspaceEdit,
  type TextDocument,
} from "vscode";
import { countText, t } from "../../../i18n.ts";
import type { ConfigurationFile } from "../file-providers.ts";
import { flowContext } from "../package-scope.ts";
import { configurationYaml } from "../sections.ts";
import { quoteProblems, quotesCode, type QuoteProblem } from "./problems.ts";

type Fixable = QuoteProblem & { text: string };

function edit(doc: TextDocument, words: Fixable[]) {
  const result = new WorkspaceEdit();
  for (const { start, end, text } of words)
    result.replace(
      doc.uri,
      new Range(doc.positionAt(start), doc.positionAt(end)),
      text,
    );
  return result;
}

export function registerQuoteFixes(local: ConfigurationFile) {
  return languages.registerCodeActionsProvider(
    local.selector,
    {
      async provideCodeActions(doc, _range, context, token) {
        const diagnostics = context.diagnostics.filter(
          ({ source, code }) => source === "Spook" && code === quotesCode,
        );
        const { version } = doc;
        const valid = () =>
          doc === local.doc &&
          workspace.isTrusted &&
          !doc.isClosed &&
          version === doc.version &&
          !token.isCancellationRequested;
        if (!diagnostics.length || !valid()) return;
        const source = await local.source(doc);
        if (!source?.current() || !valid()) return;
        if (configurationYaml(doc).errors.length) return;

        const words = quoteProblems(
          doc,
          source.data.area(source.path),
          flowContext(source),
        ).filter((word): word is Fixable => !!word.text);
        const line = ({ start }: Fixable) => doc.positionAt(start).line;

        const actions: CodeAction[] = [];
        const offered = new Set<Fixable>();
        for (const diagnostic of diagnostics) {
          const start = doc.offsetAt(diagnostic.range.start);
          const word = words.find((word) => word.start === start);
          if (!word) continue;
          const one = new CodeAction(t("Add quotes"), CodeActionKind.QuickFix);
          one.diagnostics = [diagnostic];
          one.isPreferred = true;
          one.edit = edit(doc, [word]);
          actions.push(one);

          const together = words.filter(
            (other) => other.value === word.value || line(other) === line(word),
          );
          if (together.length < 2 || offered.has(word)) continue;
          for (const other of together) offered.add(other);
          const all = new CodeAction(
            countText(
              together.length,
              "Add quotes to {0} value here",
              "Add quotes to all {0} values here",
            ),
            CodeActionKind.QuickFix,
          );
          all.diagnostics = diagnostics.filter(({ range }) =>
            together.some(({ start }) => start === doc.offsetAt(range.start)),
          );
          all.edit = edit(doc, together);
          actions.push(all);
        }
        return actions;
      },
    },
    { providedCodeActionKinds: [CodeActionKind.QuickFix] },
  );
}
