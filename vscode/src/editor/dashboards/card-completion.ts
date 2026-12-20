import {
  CompletionItem,
  CompletionItemKind,
  Range,
  type TextDocument,
} from "vscode";
import { cardPosition } from "./card-position.ts";
import { cardTypes } from "./card-types.ts";

export function cardItems(
  doc: TextDocument,
  text: string,
  start: number,
  offset: number,
) {
  const slot = cardPosition(text, offset);
  if (!slot || slot.word.startsWith("custom:")) return;
  const range = new Range(
    doc.positionAt(start + slot.start),
    doc.positionAt(start + slot.end),
  );
  return Object.entries(cardTypes).map(([id, info]) => {
    const item = new CompletionItem(
      { label: id, description: info.title },
      CompletionItemKind.EnumMember,
    );
    item.detail = "Dashboard card";
    item.range = range;
    item.filterText = id + " " + info.title;
    item.documentation = info.description;
    item.insertText = slot.prefix + id + slot.suffix;
    return item;
  });
}
