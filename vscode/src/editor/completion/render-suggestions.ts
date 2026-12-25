import { CompletionItem, CompletionItemKind } from "vscode";

import type { HoverCard } from "../hover/hover-card.ts";
import { cardMarkdown } from "../hover/hover-markdown.ts";
import type { Span } from "../yaml/spans.ts";
import type { Suggestion } from "./completion-items.ts";
import type { SourceRequest } from "./request.ts";
import { completeInputs, suggestValues } from "./required-command.ts";

const kinds = {
  action: CompletionItemKind.Function,
  field: CompletionItemKind.Property,
  entity: CompletionItemKind.Reference,
  option: CompletionItemKind.EnumMember,
};

const cards = new WeakMap<CompletionItem, () => HoverCard>();

// Making a card costs time, so that waits until the person typing looks at the
// item.
export function attachCard(item: CompletionItem, card: () => HoverCard) {
  cards.set(item, card);
}

export function showCard(item: CompletionItem) {
  const card = cards.get(item);
  if (card) item.documentation = cardMarkdown(card());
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
  { doc, position, source, range: rangeIn }: SourceRequest,
  span: Span,
  indent?: string,
) {
  const range = rangeIn(span);

  // Nothing comes after the key yet, so its mapping can start below it.
  const opens = () =>
    !source.text.slice(span.start, span.end).includes(":") &&
    !doc.lineAt(position).text.slice(range.end.character).trim();

  return suggestions.map((suggestion) => {
    const { kind, label, entityPreview } = suggestion;
    const item = new CompletionItem(titleOf(suggestion), kinds[kind]);
    item.filterText = suggestion.filterText;
    if (entityPreview) attachCard(item, () => entityPreview.card());
    else {
      item.detail = suggestion.detail;
      item.documentation = suggestion.description;
    }

    item.insertText = suggestion.insertText ?? label;
    item.range = suggestion.replaceQuotes
      ? rangeIn({ start: span.start - 1, end: span.end + 1 })
      : range;
    if (indent !== undefined) {
      item.keepWhitespace = true;
      item.insertText = "\n" + indent + item.insertText;
    }
    if (suggestion.required || ("exclude" in span && label === "entity_id"))
      item.sortText = "!" + label;

    if (suggestion.suggestValues) item.command = suggestValues();
    if (suggestion.opensMapping && opens()) {
      item.keepWhitespace = true;
      item.insertText = label + ":\n" + " ".repeat(range.start.character + 2);
      item.command = suggestValues();
    }
    if (kind === "action") item.command = completeInputs();
    return item;
  });
}
