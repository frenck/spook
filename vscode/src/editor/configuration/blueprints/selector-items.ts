import { t } from "../../../i18n.ts";
import { documentationUrl } from "../../home/documentation.ts";
import {
  CompletionItem,
  CompletionItemKind,
  Range,
  MarkdownString,
  type TextDocument,
} from "vscode";
import { selectorHelp } from "./selector-help.ts";
import { selectorValues } from "./selector-values.ts";
import {
  selectorValuePosition,
  type SelectorScope,
} from "./selector-position.ts";

export function selectorCard(
  item: ReturnType<typeof selectorHelp>[number],
  selector?: string,
) {
  const title = selector ? selector + "." + item.name : item.name;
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
    const values = selectorValues(value.selector, value.option);
    const field = selectorHelp(value.selector).find(
      (field) => field.name === value.option,
    );
    if (!field) return;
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
      item.documentation = selectorCard(field, value.selector);
      return item;
    });
  }
}
