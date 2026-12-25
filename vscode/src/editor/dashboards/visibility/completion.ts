import {
  CompletionItem,
  CompletionItemKind,
  Range,
  type TextDocument,
} from "vscode";

import { t } from "../../../i18n.ts";
import { optionItem } from "../../completion/completion-items.ts";
import type { HomeData } from "../../home/home-data.ts";
import { stateSuggestions } from "../../home/state-suggestions.ts";
import { visibilityChoices } from "./catalog.ts";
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
  if (slot.kind === "state" || slot.kind === "attribute") {
    if (!data || !slot.entity) return;
    const entities = await data.entities().catch(() => []);
    const entity = entities.find((row) => row.id === slot.entity);
    if (!entity) return;
    const values =
      slot.kind === "attribute"
        ? (entity.attributeNames ?? []).map((value) => ({ value, detail: "" }))
        : await stateSuggestions(data, [entity]);
    return values
      .filter(({ value }) => !slot.existingStates?.includes(value))
      .map(({ value, detail }) => {
        const item = new CompletionItem(value, CompletionItemKind.Value);
        item.detail = detail ? entity.id + " · " + detail : entity.id;
        item.range = range;
        item.insertText =
          space + optionItem({ value }, slot.quote).insertText + close;
        return item;
      });
  }
  const key = slot.kind === "key";
  const addColon = key && !slot.colon;
  const choices = visibilityChoices(slot);
  const list = slot.field === "weekdays" && !slot.existingStates;
  // A list or boolean must replace any quotes surrounding the partial value.
  const unquote = !!slot.quote && (list || slot.field === "away");
  const replace = unquote
    ? new Range(
        doc.positionAt(start + slot.start - 1),
        doc.positionAt(start + slot.end + (close ? 0 : 1)),
      )
    : range;
  return Object.entries(choices)
    .filter(([name]) => {
      if (!key) return !slot.existingStates?.includes(name);
      if (name === "match_mode" && slot.existing.includes("locations"))
        return false;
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
      item.documentation = t(description);
      item.detail = t("Dashboard visibility");
      item.range = replace;
      const value = list ? "[" + name + "]" : name;
      item.insertText =
        space + value + (unquote ? "" : close) + (addColon ? ": " : "");
      if (unquote) item.filterText = slot.quote + name;
      if (
        addColon &&
        [
          "condition",
          "entity",
          "state",
          "state_not",
          "attribute",
          "away",
          "match_mode",
          "weekdays",
        ].includes(name)
      )
        item.command = {
          command: "editor.action.triggerSuggest",
          title: t("Suggest values"),
        };
      return item;
    });
}
