import { cardOptionPosition, cardChoices } from "./card-options/position.ts";
import { optionItem } from "../completion/completion-items.ts";
import { energyKeyPosition } from "./energy-keys.ts";
import {
  CompletionItem,
  CompletionItemKind,
  Range,
  type TextDocument,
} from "vscode";
import { cardFields } from "./card-fields.ts";
import { cardFieldPosition } from "./card-field-position.ts";
import { requiredFields } from "./card-requirements.ts";
import { cardPosition } from "./card-position.ts";
import { cardTypes } from "./card-types.ts";

export function cardItems(
  doc: TextDocument,
  text: string,
  start: number,
  offset: number,
) {
  const option = cardOptionPosition(text, offset);
  if (option) {
    const help = cardFields(option.type)[option.key];
    return option.options.map((choice) => {
      const item = new CompletionItem(
        choice.label,
        CompletionItemKind.EnumMember,
      );
      item.range = new Range(
        doc.positionAt(start + choice.start),
        doc.positionAt(start + choice.end),
      );
      item.detail = cardTypes[option.type].title + " card";
      item.documentation = help;
      // A boolean replaces the surrounding quotes too. Monaco filters
      // against the whole replacement prefix, including the opening quote.
      if (choice.start < option.start)
        item.filterText = text.slice(choice.start, option.start) + choice.label;
      item.insertText = choice.insertText;
      return item;
    });
  }
  const key =
    text.includes("collection_key") && energyKeyPosition(text, offset);
  if (key) {
    if (!key.choices.length) return;
    const range = new Range(
      doc.positionAt(start + key.start),
      doc.positionAt(start + key.end),
    );
    return key.choices.map((value) => {
      const item = new CompletionItem(value, CompletionItemKind.Value);
      item.detail = "Energy collection";
      item.range = range;
      item.insertText =
        (key.prefix ?? "") + optionItem({ value }, key.quote).insertText;
      return item;
    });
  }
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
        ((type && (cardChoices(type, name) || cardChoices(type, name, true))) ||
          [
            "type",
            "entity",
            "area",
            "theme",
            "image_entity",
            "camera_image",
            "collection_key",
            "icon",
          ].includes(name))
      )
        item.command = {
          command: "editor.action.triggerSuggest",
          title: "Suggest values",
        };
      return item;
    });
}
