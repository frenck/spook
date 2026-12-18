import {
  CompletionItem,
  CompletionItemKind,
  Disposable,
  Hover,
  languages,
  MarkdownString,
  Range,
  type TextDocument,
  type Uri,
} from "vscode";
import type { Remote } from "../connection/session.ts";
import type { Draft } from "./draft.ts";
import { completionPosition, dashboardPosition } from "./action-position.ts";
import { registerTemplateHelp } from "./template-help.ts";
import { templatePosition } from "./template-position.ts";
import { homeData, type HomeData } from "./home-data.ts";
import { suggestions, describe } from "./suggestions.ts";

const kinds = {
  action: CompletionItemKind.Function,
  field: CompletionItemKind.Property,
  entity: CompletionItemKind.Reference,
  option: CompletionItemKind.EnumMember,
};

export function registerActionCompletion(
  lookup: (uri: Uri) => Draft | undefined,
) {
  let connection: { home: string; data: HomeData } | undefined;
  function dataFor(doc: TextDocument) {
    if (connection && lookup(doc.uri)?.home === connection.home)
      return connection.data;
  }

  function positionFor(doc: TextDocument, offset: number, data: HomeData) {
    const locate =
      lookup(doc.uri)?.kind === "dashboard"
        ? dashboardPosition
        : completionPosition;
    const text = doc.getText();
    return (
      locate(text, offset) ?? templatePosition(text, offset, data.functions)
    );
  }

  const selector = { scheme: "spook" };
  const completion = languages.registerCompletionItemProvider(
    selector,
    {
      async provideCompletionItems(doc, position, token) {
        const data = dataFor(doc);
        if (!data) return;
        const text = doc.getText();
        const version = doc.version;
        const span = await positionFor(doc, doc.offsetAt(position), data);
        if (
          !span ||
          token.isCancellationRequested ||
          version !== doc.version ||
          dataFor(doc) !== data
        )
          return;
        const items = await suggestions(data, span, text[span.start - 1]).catch(
          () => [],
        );
        if (
          token.isCancellationRequested ||
          dataFor(doc) !== data ||
          doc.version !== version
        )
          return;
        const range = new Range(
          doc.positionAt(span.start),
          doc.positionAt(span.end),
        );
        return items.map(
          ({
            kind,
            label,
            detail,
            description,
            insertText,
            required,
            suggestValues,
            replaceQuotes,
          }) => {
            const item = new CompletionItem(label, kinds[kind]);
            item.detail = detail;
            item.documentation = description;
            item.insertText = insertText ?? label;
            item.range = replaceQuotes
              ? new Range(
                  doc.positionAt(span.start - 1),
                  doc.positionAt(span.end + 1),
                )
              : range;
            if (required) item.sortText = "!" + label;
            if (suggestValues)
              item.command = {
                command: "editor.action.triggerSuggest",
                title: "Suggest values",
              };
            return item;
          },
        );
      },
    },
    " ",
    ".",
    '"',
    "'",
  );

  const hover = languages.registerHoverProvider(selector, {
    async provideHover(doc, position, token) {
      const data = dataFor(doc);
      if (!data) return;
      const range = doc.getWordRangeAtPosition(
        position,
        /[a-z0-9_]+(?:\.[a-z0-9_]+)?/,
      );
      if (!range) return;
      const version = doc.version;
      const span = await positionFor(doc, doc.offsetAt(position), data);
      if (
        !span ||
        token.isCancellationRequested ||
        version !== doc.version ||
        dataFor(doc) !== data
      )
        return;
      const id = doc.getText(range);
      const entry = await describe(data, span, id).catch(() => undefined);
      if (
        !entry ||
        token.isCancellationRequested ||
        dataFor(doc) !== data ||
        doc.version !== version
      )
        return;
      const content = new MarkdownString().appendText(entry.detail || id);
      if (entry.description) content.appendText("\n\n" + entry.description);
      return new Hover(content, range);
    },
  });
  return {
    provider: Disposable.from(completion, hover, registerTemplateHelp(dataFor)),
    changeHome(next?: Remote) {
      connection = next && {
        home: next.home,
        data: homeData(next.client, next.client.result.capabilities),
      };
    },
  };
}
