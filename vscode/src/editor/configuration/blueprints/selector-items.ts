import {
  CompletionItem,
  CompletionItemKind,
  Hover,
  MarkdownString,
  Range,
  SnippetString,
  type TextDocument,
} from "vscode";

import { t } from "../../../i18n.ts";
import { documentationUrl } from "../../home/documentation.ts";
import { selectorHelp } from "./selector-help.ts";
import { nestedSchema } from "./selector-nested.ts";
import {
  selectorPosition,
  type SelectorScope,
  selectorValuePosition,
} from "./selector-position.ts";
import { selectorSnippet } from "./selector-snippets.ts";
import {
  offersValues,
  selectorValues,
  suggestedValues,
} from "./selector-values.ts";

export function selectorCard(
  item: ReturnType<typeof selectorHelp>[number],
  selector?: string,
) {
  const title =
    selector && !nestedSchema(selector)
      ? selector + "." + item.name
      : item.name;
  const card = new MarkdownString(
    "**" + title + "**" + (item.required ? " · " + t("Required") : "") + "\n\n",
  );
  card.appendText(item.description);
  const values = selector ? selectorValues(selector, item.name) : [];
  if (values.length > 1)
    card.appendMarkdown("\n\n" + values.map((v) => "`" + v + "`").join(" · "));
  return card.appendMarkdown(
    "\n\n[" +
      t("Home Assistant selectors") +
      "](" +
      documentationUrl("/docs/blueprint/selectors/") +
      ")",
  );
}

export function selectorValueItems(
  doc: TextDocument,
  text: string,
  offset: number,
  base: number,
  scope: SelectorScope,
) {
  const value = selectorValuePosition(text, offset, scope);
  if (value) {
    const { selector, option, listed } = value;
    const fixed = selectorValues(selector, option);
    const field = selectorHelp(selector).find(({ name }) => name === option);
    if (!field) return;
    // The fixed choices are single values. Only names can fill a list.
    const values =
      fixed.length && !listed
        ? fixed
        : suggestedValues(selector, option, value.domains).filter(
            (name) => !listed?.includes(name),
          );
    // A new row in a list of mappings starts with a key.
    if (listed && !values.length) return;
    const boolean = values[0] === "true";
    const strip = boolean ? value.quote.length : 0;
    const replace = new Range(
      doc.positionAt(base + value.start - strip),
      doc.positionAt(base + value.end + strip),
    );
    return values.map((name) => {
      const item = new CompletionItem(name, CompletionItemKind.Value);
      item.insertText = name;
      item.range = replace;
      if (strip) item.filterText = value.quote + name + value.quote;
      item.detail = field.description;
      item.documentation = selectorCard(field, selector);
      return item;
    });
  }
}

export function selectorKeyItems(
  doc: TextDocument,
  text: string,
  offset: number,
  base: number,
  scope: SelectorScope,
) {
  const key = selectorPosition(text, offset, scope);
  if (!key) return;
  // A selector has one type. A second one is always a mistake.
  if (!key.selector && key.existing.length) return { ...key, items: [] };

  const colon = /^ *:/.test(text.slice(key.end));
  // A block would push a comment behind the cursor to another line.
  const comment = /^ *#/.test(text.slice(key.end));
  const indent = key.start - (text.lastIndexOf("\n", key.start - 1) + 1);
  const range = new Range(
    doc.positionAt(base + key.start),
    doc.positionAt(base + key.end),
  );
  const items = selectorHelp(key.selector)
    .filter(
      ({ name, legacy }) =>
        !legacy &&
        !key.existing.includes(name) &&
        !(key.choice && name === "choose"),
    )
    .map((field) => {
      const item = new CompletionItem(field.name, CompletionItemKind.Field);
      const snippet = comment
        ? { text: field.name + ": $0", suggest: false }
        : selectorSnippet(key.selector, field.name, indent);
      item.range = range;
      item.insertText = colon ? field.name : new SnippetString(snippet.text);
      // The snippet counts its own columns, list marker included.
      item.keepWhitespace = true;
      item.detail = field.required
        ? t("Required · {0}", field.description)
        : field.description;
      item.sortText = (field.required ? "0" : "1") + field.name;
      if (!colon && (snippet.suggest || offersValues(key.selector, field.name)))
        item.command = {
          command: "editor.action.triggerSuggest",
          title: t("Suggest selector values"),
        };
      item.documentation = selectorCard(field, key.selector);
      return item;
    });
  return { ...key, items };
}

export function selectorHover(
  doc: TextDocument,
  text: string,
  offset: number,
  base: number,
  scope: SelectorScope,
) {
  const key = selectorPosition(text, offset, scope);
  if (!key?.word) return;
  const field = selectorHelp(key.selector).find(
    ({ name }) => name === key.word,
  );
  if (!field) return;
  return new Hover(
    selectorCard(field, key.selector),
    new Range(doc.positionAt(base + key.start), doc.positionAt(base + key.end)),
  );
}
