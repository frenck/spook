import {
  CompletionItem,
  CompletionItemKind,
  type Position,
  Range,
  type TextDocument,
} from "vscode";

import { t } from "../../i18n.ts";
import { cardMarkdown } from "../hover/hover-markdown.ts";
import type { Suggestion } from "./completion-items.ts";
import { completeInputs } from "./required-command.ts";
import type { CompletionSource } from "./source.ts";

const kinds = {
  action: CompletionItemKind.Function,
  field: CompletionItemKind.Property,
  entity: CompletionItemKind.Reference,
  option: CompletionItemKind.EnumMember,
};

// The card of an entity is only made for the item somebody looks at.
const cards = new WeakMap<
  CompletionItem,
  () => ReturnType<typeof cardMarkdown>
>();

export function showCard(item: CompletionItem) {
  const card = cards.get(item);
  if (card) item.documentation = card();
  return item;
}

function titleOf(suggestion: Suggestion) {
  const { kind, label, detail, displayName, entityPreview } = suggestion;
  if (entityPreview) return entityPreview.label;
  if (displayName) return { label: displayName, description: label };
  return kind === "entity" && detail ? { label, description: detail } : label;
}

// The span counts from the start of the text of the source. With an indent,
// the suggestions start on a line of their own below it.
export function renderSuggestions(
  suggestions: Suggestion[],
  doc: TextDocument,
  cursor: Position,
  { text, start }: CompletionSource,
  span: { start: number; end: number },
  indent?: string,
) {
  const range = new Range(
    doc.positionAt(start + span.start),
    doc.positionAt(start + span.end),
  );

  // Nothing comes after the key yet, so its mapping can start below it.
  const opens = () =>
    !text.slice(span.start, span.end).includes(":") &&
    !doc.lineAt(cursor).text.slice(range.end.character).trim();

  return suggestions.map((suggestion) => {
    const { kind, label, entityPreview } = suggestion;
    const item = new CompletionItem(titleOf(suggestion), kinds[kind]);
    item.filterText = suggestion.filterText;
    if (entityPreview)
      cards.set(item, () => cardMarkdown(entityPreview.card()));
    else {
      item.detail = suggestion.detail;
      item.documentation = suggestion.description;
    }

    item.insertText = suggestion.insertText ?? label;
    item.range = suggestion.replaceQuotes
      ? new Range(
          doc.positionAt(start + span.start - 1),
          doc.positionAt(start + span.end + 1),
        )
      : range;
    if (indent !== undefined) {
      item.keepWhitespace = true;
      item.insertText = "\n" + indent + item.insertText;
    }
    if (suggestion.required || ("exclude" in span && label === "entity_id"))
      item.sortText = "!" + label;

    let { suggestValues } = suggestion;
    if (suggestion.opensMapping && opens()) {
      item.keepWhitespace = true;
      item.insertText = label + ":\n" + " ".repeat(range.start.character + 2);
      suggestValues = true;
    }
    if (suggestValues)
      item.command = {
        command: "editor.action.triggerSuggest",
        title: t("Suggest values"),
      };
    if (kind === "action") item.command = completeInputs();
    return item;
  });
}
