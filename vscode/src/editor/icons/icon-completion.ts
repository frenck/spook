import {
  CompletionItem,
  CompletionItemKind,
  CompletionList,
  Disposable,
  Hover,
  languages,
  MarkdownString,
  Range,
} from "vscode";
import {
  yamlSelector,
  type ResolveSource,
  type CompletionSource,
} from "../completion/source.ts";
import { cardImage } from "../completion/hover-markdown.ts";
import { iconChoices, iconId } from "./icon-catalog.ts";
import { registerIconPicker } from "./icon-picker.ts";
import { iconPosition } from "./icon-position.ts";

function preview(
  id: string,
  image: string | undefined,
  keywords: string[] = [],
) {
  const content = new MarkdownString(image ? `![](${image}) ` : "");
  content.appendMarkdown("**").appendText(id).appendMarkdown("**");
  if (keywords.length)
    content.appendMarkdown("\n\n").appendText(keywords.slice(0, 5).join(" · "));
  return content;
}

export function registerIconCompletion(resolve: ResolveSource) {
  const details = new WeakMap<
    CompletionItem,
    { source: CompletionSource; id: string; keywords: string[] }
  >();
  const completion = languages.registerCompletionItemProvider(
    yamlSelector,
    {
      async provideCompletionItems(doc, position, token) {
        const span = iconPosition(doc.getText(), doc.offsetAt(position));
        if (!span) return;
        const source = await resolve(doc, span.start);
        if (
          !source?.data?.iconCatalog ||
          !source.current() ||
          token.isCancellationRequested
        )
          return;

        const catalog = await source.data.iconCatalog().catch(() => []);
        if (token.isCancellationRequested || !source.current()) return;
        const range = new Range(
          doc.positionAt(span.start),
          doc.positionAt(span.end),
        );
        const items: CompletionItem[] = [];
        if (!span.query.includes(":")) {
          const prefixes = new Set(catalog.map(({ id }) => id.split(":")[0]));
          for (const prefix of prefixes) {
            if (!prefix.startsWith(span.query)) continue;
            const item = new CompletionItem(
              prefix + ":",
              CompletionItemKind.Module,
            );
            item.range = range;
            item.sortText = "!" + prefix;
            item.command = {
              command: "editor.action.triggerSuggest",
              title: "Choose icon",
            };
            items.push(item);
          }
        }
        for (const { id, keywords } of iconChoices(catalog, span.query)) {
          const item = new CompletionItem(id, CompletionItemKind.Color);
          item.range = range;
          item.sortText = String(items.length).padStart(5, "0");
          item.filterText = [id, ...keywords].join(" ");
          details.set(item, { source, id, keywords });
          items.push(item);
        }
        return new CompletionList(items, true);
      },
      async resolveCompletionItem(item, token) {
        const detail = details.get(item);
        if (!detail?.source.data || !detail.source.current()) return item;
        const { id, keywords, source } = detail;
        const image = await cardImage(detail.source.data, id, 36);
        if (!token.isCancellationRequested && source.current())
          item.documentation = preview(id, image, keywords);
        return item;
      },
    },
    " ",
    ":",
    "'",
    '"',
    "-",
  );
  const hover = languages.registerHoverProvider(yamlSelector, {
    async provideHover(doc, position, token) {
      const span = iconPosition(doc.getText(), doc.offsetAt(position));
      if (!span || !iconId(span.value)) return;
      const source = await resolve(doc, span.start);
      if (
        !source?.data?.icons ||
        !source.current() ||
        token.isCancellationRequested
      )
        return;
      const image = await cardImage(source.data, span.value, 36);
      if (!image || token.isCancellationRequested || !source.current()) return;
      return new Hover(
        preview(span.value, image),
        new Range(doc.positionAt(span.start), doc.positionAt(span.end)),
      );
    },
  });
  return Disposable.from(completion, hover, registerIconPicker(resolve));
}
