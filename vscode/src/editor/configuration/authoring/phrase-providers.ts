import { t } from "../../../i18n.ts";
import {
  CompletionItem,
  CompletionItemKind,
  Disposable,
  Hover,
  languages,
  Location,
  MarkdownString,
  Range,
  type CancellationToken,
  type Position,
  type TextDocument,
} from "vscode";
import type { ConfigurationFile } from "../file-providers.ts";
import { firstOf } from "../../first-of.ts";
import { projectUri } from "../workspace.ts";
import { phraseContext, phraseOptions } from "./phrases.ts";

export function registerPhrases(local: ConfigurationFile) {
  async function lookup(
    doc: TextDocument,
    position: Position,
    token: CancellationToken,
  ) {
    if (!doc.uri.path.includes("/custom_sentences/")) return;
    const version = doc.version;
    const source = await local.source(doc);
    if (!source || source.data.area(source.path) !== "sentences") return;
    const current = () =>
      !token.isCancellationRequested &&
      doc.version === version &&
      source.current();
    if (!current()) return;
    const context = phraseContext(doc.getText(), doc.offsetAt(position));
    if (!context) return;
    const { files, limited } = await source.data.sentenceFiles(source.path);
    if (!current()) return;
    const options = phraseOptions(context, source.path, files);
    const range = new Range(
      doc.positionAt(context.start),
      doc.positionAt(context.end),
    );
    const selected =
      context.closed && context.name ? options.get(context.name) : undefined;
    return {
      folder: source.folder,
      context,
      range,
      options,
      selected,
      limited,
    };
  }

  return Disposable.from(
    languages.registerCompletionItemProvider(
      local.selector,
      {
        async provideCompletionItems(doc, position, token) {
          const match = await lookup(doc, position, token);
          if (!match) return;
          const { context, options, range } = match;
          const close = context.closed
            ? ""
            : context.kind === "list"
              ? "}"
              : ">";
          return Array.from(options.values(), ({ name, detail }) => {
            const item = new CompletionItem(
              name,
              context.kind === "list"
                ? CompletionItemKind.Value
                : CompletionItemKind.Reference,
            );
            item.range = range;
            item.insertText = name + close;
            item.detail = detail;
            return item;
          });
        },
      },
      "{",
      "<",
      "@",
    ),
    languages.registerHoverProvider(local.selector, {
      async provideHover(doc, position, token) {
        const match = await lookup(doc, position, token);
        if (!match?.selected) return;
        const { name, detail, sources } = match.selected;
        const body = new MarkdownString()
          .appendText(name)
          .appendMarkdown("  \n")
          .appendText(detail);
        const places = sources.map(
          (row) => row.path + " · " + t("line {0}", row.line + 1),
        );
        for (const place of firstOf(places, 5))
          body.appendMarkdown("  \n").appendText(place);
        if (match.limited)
          body
            .appendMarkdown("\n\n")
            .appendText(t("Only part of this language folder was checked."));
        return new Hover(body, match.range);
      },
    }),
    languages.registerDefinitionProvider(local.selector, {
      async provideDefinition(doc, position, token) {
        const match = await lookup(doc, position, token);
        if (!match?.selected?.sources.length) return;
        return match.selected.sources.map(
          ({ path, line, column, length }) =>
            new Location(
              projectUri(match.folder, path),
              new Range(line, column, line, column + length),
            ),
        );
      },
    }),
  );
}
