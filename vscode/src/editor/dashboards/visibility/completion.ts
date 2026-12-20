import {
  CompletionItem,
  CompletionItemKind,
  Range,
  type TextDocument,
} from "vscode";
import { optionItem } from "../../completion/completion-items.ts";
import { stateChoices } from "../../home/entities.ts";
import type { HomeData } from "../../home/home-data.ts";
import { conditionFields, conditionTypes } from "./catalog.ts";
import { visibilityPosition } from "./position.ts";

export async function visibilityItems(
  doc: TextDocument,
  text: string,
  start: number,
  offset: number,
  data: HomeData | undefined,
) {
  const slot = visibilityPosition(text, offset);
  if (!slot) return;
  const range = new Range(
    doc.positionAt(start + slot.start),
    doc.positionAt(start + slot.end),
  );
  const space = text[slot.start - 1] === ":" ? " " : "";
  const close = text[slot.end] === slot.quote ? "" : slot.quote;
  if (slot.kind === "state") {
    if (!data || !slot.entity) return;
    const entities = await data.entities().catch(() => []);
    const entity = entities.find((row) => row.id === slot.entity);
    if (!entity) return;
    return stateChoices(entity)
      .filter((value) => !slot.existingStates?.includes(value))
      .map((value) => {
        const item = new CompletionItem(value, CompletionItemKind.Value);
        item.detail = entity.id;
        item.range = range;
        item.insertText =
          space + optionItem({ value }, slot.quote).insertText + close;
        return item;
      });
  }
  const key = slot.kind === "key";
  const addColon = key && !slot.colon;
  const choices = key ? conditionFields(slot.condition) : conditionTypes;
  return Object.entries(choices)
    .filter(([name]) => {
      if (!key) return true;
      if (slot.existing.includes(name)) return false;
      if (name === "entity" && slot.existing.includes("entity_id"))
        return false;
      if (name === "state" && slot.existing.includes("state_not")) return false;
      if (name === "state_not" && slot.existing.includes("state")) return false;
      return true;
    })
    .map(([name, description]) => {
      const item = new CompletionItem(
        name,
        key ? CompletionItemKind.Property : CompletionItemKind.EnumMember,
      );
      item.documentation = description;
      item.range = range;
      item.insertText = space + name + close + (addColon ? ": " : "");
      if (
        addColon &&
        ["condition", "entity", "state", "state_not"].includes(name)
      )
        item.command = {
          command: "editor.action.triggerSuggest",
          title: "Suggest values",
        };
      return item;
    });
}
