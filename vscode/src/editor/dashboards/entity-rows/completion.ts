import {
  CompletionItem,
  CompletionItemKind,
  Range,
  type TextDocument,
} from "vscode";
import { isScalar } from "yaml";

import { t } from "../../../i18n.ts";
import { completeInputs } from "../../completion/required-command.ts";
import { keyPosition } from "../card-field-position.ts";
import { probeOption } from "../card-options/probe.ts";
import { cardTypes } from "../card-types.ts";
import { rowChoices, rowValueKeys } from "./fields.ts";
import { rowSlots } from "./slots.ts";

const suggested = new Set(["entity", "icon"]);

export function entityRowItems(
  doc: TextDocument,
  text: string,
  start: number,
  offset: number,
) {
  return (
    keyItems(doc, text, start, offset) ?? valueItems(doc, text, start, offset)
  );
}

function detail(card: string | undefined) {
  return card ? t("{0} card", t(cardTypes[card].title)) : t("Badge");
}

function keyItems(
  doc: TextDocument,
  text: string,
  start: number,
  offset: number,
) {
  const slot = keyPosition(text, offset, rowSlots);
  if (!slot) return;
  const { kind, card, fields, existing, colon } = slot;
  const range = new Range(
    doc.positionAt(start + slot.start),
    doc.positionAt(start + slot.end),
  );

  return Object.entries(fields)
    .map(([name, help], index) => {
      const item = new CompletionItem(name, CompletionItemKind.Property);
      item.detail = detail(card);
      item.documentation = t(help);
      item.range = range;
      item.insertText = name + (colon ? "" : ": ");
      // An entity ID fits here too. Keep the settings together above the IDs,
      // in the order of the catalog.
      item.sortText = "!" + String(index).padStart(2, "0");
      if (!colon && (suggested.has(name) || rowChoices(kind, name)))
        item.command = {
          command: "editor.action.triggerSuggest",
          title: t("Suggest values"),
        };
      return item;
    })
    .filter((item) => !existing.includes(item.label as string));
}

function valueItems(
  doc: TextDocument,
  text: string,
  start: number,
  offset: number,
) {
  const slot = probeOption(text, offset, rowValueKeys, rowSlots);
  if (!slot || !Object.hasOwn(slot.fields, slot.field)) return;
  const { quote, closed, space, list } = slot;
  if (list && slot.field !== "secondary_info") return;
  const existing = list?.map((node) => (isScalar(node) ? node.value : ""));
  const choices = rowChoices(slot.kind, slot.field)?.filter(
    (choice) => !existing?.includes(choice),
  );

  return choices?.map((choice) => {
    const value = String(choice);
    const item = new CompletionItem(value, CompletionItemKind.EnumMember);
    item.detail = detail(slot.card);
    // Quotes would turn a boolean into text, so replace those as well.
    const unquote = typeof choice === "boolean" && !!quote;
    item.range = new Range(
      doc.positionAt(start + slot.start - Number(unquote)),
      doc.positionAt(start + slot.end + Number(unquote && closed)),
    );
    if (unquote) item.filterText = quote + value;
    item.insertText = space + value + (unquote || closed ? "" : quote);
    if (slot.field === "type") item.command = completeInputs();
    return item;
  });
}
