import {
  CompletionItem,
  CompletionItemKind,
  CompletionList,
  languages,
  Range,
} from "vscode";

import { countText, t } from "../../../i18n.ts";
import { noSuggestions } from "../../completion/no-suggestions.ts";
import { type ResolveSource, yamlSelector } from "../../completion/source.ts";
import { domainName } from "../../home/domain-names.ts";
import { cardTypes } from "../card-types.ts";
import { partChoices } from "./choices.ts";
import { partSlot } from "./slot.ts";

// Start a card with the name of what it is about, and pick how it looks.
export function registerCardFirst(resolve: ResolveSource) {
  return languages.registerCompletionItemProvider(
    yamlSelector,
    {
      async provideCompletionItems(doc, position, token) {
        // Every line with a space gets here. A key has a colon.
        const { text: line } = doc.lineAt(position);
        if (!/^ *-? *[^\s:"'{-][^:"'{]*$/.test(line)) return;
        if (line.slice(position.character).trim()) return;

        const cursor = doc.offsetAt(position);
        const source = await resolve(doc, cursor);
        if (token.isCancellationRequested || !source?.current()) return;
        const { data, kind, text, start } = source;
        if (kind !== "dashboard" || !data) return;
        const slot = partSlot(text, cursor - start);
        if (!slot) return;
        const choices = await partChoices(data, slot).catch(noSuggestions);
        const titles = await data.domainTitles().catch(() => undefined);
        if (token.isCancellationRequested || !source.current()) return;

        const range = new Range(doc.positionAt(start + slot.start), position);
        const filterText = doc.getText(range);
        const items = choices.map((choice, index) => {
          const { name, id, type, count, domain, text } = choice;
          const what =
            count === undefined
              ? t(cardTypes[type].title)
              : [
                  countText(count, "{0} tile", "{0} tiles"),
                  domain && domainName(domain, titles),
                ]
                  .filter(Boolean)
                  .join(" · ");
          const item = new CompletionItem(
            { label: name + " · " + what, description: id },
            CompletionItemKind.Struct,
          );
          item.detail = t(slot.kind === "card" ? "New card" : "New section");
          item.range = range;
          item.filterText = filterText;
          item.sortText = "~" + String(index).padStart(3, "0");
          item.insertText = text;
          item.keepWhitespace = true;
          return item;
        });
        return new CompletionList(items, true);
      },
    },
    " ",
  );
}
