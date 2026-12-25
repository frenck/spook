import {
  CompletionItem,
  CompletionItemKind,
  CompletionList,
  Disposable,
  languages,
  Range,
} from "vscode";

import { t } from "../../i18n.ts";
import {
  type CompletionSource,
  type ResolveSource,
  yamlSelector,
} from "../completion/source.ts";
import { configurationYaml } from "../configuration/sections.ts";
import { cardImage } from "../hover/hover-markdown.ts";
import { iconChoices } from "./icon-catalog.ts";
import { registerIconLinks } from "./icon-links.ts";
import { registerIconPicker } from "./icon-picker.ts";
import { iconPosition } from "./icon-position.ts";
import { iconTooltip } from "./icon-preview.ts";

export function registerIconCompletion(resolve: ResolveSource) {
  const details = new WeakMap<
    CompletionItem,
    { source: CompletionSource; id: string; keywords: string[] }
  >();
  const completion = languages.registerCompletionItemProvider(
    yamlSelector,
    {
      async provideCompletionItems(doc, position, token) {
        const span = iconPosition(doc.getText(), doc.offsetAt(position), () =>
          configurationYaml(doc),
        );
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
              title: t("Choose icon"),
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
          item.documentation = iconTooltip(id, image, keywords);
        return item;
      },
    },
    " ",
    ":",
    "'",
    '"',
    "-",
  );
  return Disposable.from(
    completion,
    registerIconLinks(resolve),
    registerIconPicker(resolve),
  );
}
