import {
  CompletionItem,
  CompletionItemKind,
  Range,
  type TextDocument,
} from "vscode";
import { cardFields } from "./card-fields.ts";
import { cardFieldPosition } from "./card-field-position.ts";
import { requiredFields } from "./card-problems.ts";
import { cardPosition } from "./card-position.ts";
import { cardTypes } from "./card-types.ts";

export function cardItems(
  doc: TextDocument,
  text: string,
  start: number,
  offset: number,
) {
  const slot = cardPosition(text, offset);
  if (!slot) return fieldItems(doc, text, start, offset);
  if (slot.word.startsWith("custom:")) return;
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

function fieldItems(
  doc: TextDocument,
  text: string,
  start: number,
  offset: number,
) {
  const slot = cardFieldPosition(text, offset);
  if (!slot) return;
  const { type, existing } = slot;
  const fields = type
    ? cardFields(type)
    : { type: "Choose the dashboard card type." };
  if (!Object.keys(fields).length) return;
  const required = type ? requiredFields(type, existing) : ["type"];
  const range = new Range(
    doc.positionAt(start + slot.start),
    doc.positionAt(start + slot.end),
  );
  return Object.entries(fields)
    .filter(([name]) => !existing.includes(name))
    .map(([name, help]) => {
      const item = new CompletionItem(name, CompletionItemKind.Property);
      item.detail = type ? cardTypes[type].title + " card" : "Dashboard card";
      item.range = range;
      item.documentation = help;
      item.insertText = name + (slot.colon ? "" : ": ");
      if (required.includes(name)) item.sortText = "!" + name;
      if (
        !slot.colon &&
        ["type", "entity", "area", "theme", "image_entity", "icon"].includes(
          name,
        )
      )
        item.command = {
          command: "editor.action.triggerSuggest",
          title: "Suggest values",
        };
      return item;
    });
}
