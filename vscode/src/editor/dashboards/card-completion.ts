import {
  CompletionItem,
  CompletionItemKind,
  Range,
  type TextDocument,
} from "vscode";

import { t } from "../../i18n.ts";
import { optionItem } from "../completion/completion-items.ts";
import { completeInputs } from "../completion/required-command.ts";
import type { HomeData } from "../home/home-data.ts";
import { cardFieldPosition } from "./card-field-position.ts";
import { cardFields } from "./card-fields.ts";
import { cardAttributes } from "./card-options/live.ts";
import { cardChoices, cardOptionPosition } from "./card-options/position.ts";
import { cardPosition } from "./card-position.ts";
import { requiredFields } from "./card-requirements.ts";
import { cardTypes } from "./card-types.ts";
import { energyKeyPosition } from "./energy-keys.ts";

export async function cardItems(
  doc: TextDocument,
  text: string,
  start: number,
  offset: number,
  data?: HomeData,
) {
  const items = staticItems(doc, text, start, offset);
  if (!data) return items;
  const result = await cardAttributes(data, text, offset);
  if (!result) return items;
  const { slot, options } = result;
  const range = new Range(
    doc.positionAt(start + slot.start),
    doc.positionAt(start + slot.end),
  );
  const live = Array.from(options, ([value, kind]) => {
    const item = new CompletionItem(value, CompletionItemKind.Property);
    item.detail = slot.entity;
    item.documentation = t("{0} of {1}.", t(kind), slot.entity);
    item.range = range;
    item.insertText =
      slot.prefix + optionItem({ value }, slot.quote).insertText + slot.suffix;
    return item;
  });
  return slot.type === "weather-forecast" ? live : [...(items ?? []), ...live];
}

function staticItems(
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
      item.detail = t("{0} card", t(cardTypes[option.type].title));
      item.documentation = help && t(help);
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
      item.detail = t("Energy collection");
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
      { label: id, description: t(info.title) },
      CompletionItemKind.EnumMember,
    );
    item.detail = t("Dashboard card");
    item.range = range;
    item.filterText = id + " " + t(info.title);
    item.documentation = t(info.description);
    item.insertText = slot.prefix + id + slot.suffix;
    item.command = completeInputs();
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
      item.detail = type
        ? t("{0} card", t(cardTypes[type].title))
        : t("Dashboard card");
      item.range = range;
      item.documentation = help && t(help);
      item.insertText = name + (slot.colon ? "" : ": ");
      if (required.includes(name)) item.sortText = "!" + name;
      if (
        !slot.colon &&
        ((type && (cardChoices(type, name) || cardChoices(type, name, true))) ||
          [
            "type",
            "entity",
            "attribute",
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
          title: t("Suggest values"),
        };
      return item;
    });
}
