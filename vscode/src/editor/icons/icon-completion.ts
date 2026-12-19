import {
  CompletionItem,
  CompletionItemKind,
  CompletionList,
  Disposable,
  Hover,
  languages,
  MarkdownString,
  Range,
  type TextDocument,
} from "vscode";
import type { HomeData } from "../home/home-data.ts";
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

export function registerIconCompletion(
  dataFor: (doc: TextDocument) => HomeData | undefined,
) {
  const selector = { scheme: "spook" };
  const details = new WeakMap<
    CompletionItem,
    { doc: TextDocument; data: HomeData; id: string; keywords: string[] }
  >();
  const completion = languages.registerCompletionItemProvider(
    selector,
    {
      async provideCompletionItems(doc, position, token) {
        const data = dataFor(doc);
        if (!data?.iconCatalog) return;
        const version = doc.version;
        const span = iconPosition(doc.getText(), doc.offsetAt(position));
        if (!span) return;
        const catalog = await data.iconCatalog().catch(() => []);
        if (
          token.isCancellationRequested ||
          version !== doc.version ||
          dataFor(doc) !== data
        )
          return;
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
          details.set(item, { doc, data, id, keywords });
          items.push(item);
        }
        return new CompletionList(items, true);
      },
      async resolveCompletionItem(item, token) {
        const detail = details.get(item);
        if (!detail || dataFor(detail.doc) !== detail.data) return item;
        const { id, data, keywords, doc } = detail;
        const image = await cardImage(data, id, 36);
        if (!token.isCancellationRequested && dataFor(doc) === data)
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
  const hover = languages.registerHoverProvider(selector, {
    async provideHover(doc, position, token) {
      const data = dataFor(doc);
      if (!data?.icons) return;
      const version = doc.version;
      const span = iconPosition(doc.getText(), doc.offsetAt(position));
      if (!span || !iconId(span.value)) return;
      const image = await cardImage(data, span.value, 36);
      if (
        !image ||
        token.isCancellationRequested ||
        doc.version !== version ||
        dataFor(doc) !== data
      )
        return;
      return new Hover(
        preview(span.value, image),
        new Range(doc.positionAt(span.start), doc.positionAt(span.end)),
      );
    },
  });
  return Disposable.from(completion, hover, registerIconPicker(dataFor));
}
