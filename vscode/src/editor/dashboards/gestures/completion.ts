import {
  CompletionItem,
  CompletionItemKind,
  Range,
  type TextDocument,
} from "vscode";

import { t } from "../../../i18n.ts";
import { gestureActions, gestureFields } from "./catalog.ts";
import { gesturePosition } from "./position.ts";

export function gestureItems(
  doc: TextDocument,
  text: string,
  start: number,
  offset: number,
) {
  if (!text.includes("_action")) return;
  const slot = gesturePosition(text, offset);
  if (!slot) return;
  const field = slot.kind === "key";
  const rows = field
    ? gestureFields(slot.action).filter(
        (row) => !slot.existing.includes(row.key),
      )
    : gestureActions;
  const range = new Range(
    doc.positionAt(start + slot.start),
    doc.positionAt(start + slot.end),
  );
  const addColon =
    field && !slot.quote && !/^[ \t]*:/.test(text.slice(slot.end));
  return rows.map(({ key, title, description }, i) => {
    const item = new CompletionItem(
      { label: t(title), description: key },
      field ? CompletionItemKind.Property : CompletionItemKind.EnumMember,
    );
    item.range = range;
    item.filterText = key + " " + t(title);
    item.documentation = t(description);
    item.sortText = String(i).padStart(3, "0");
    item.insertText = key + (addColon ? ": " : "");
    if (
      addColon &&
      [
        "action",
        "perform_action",
        "service",
        "navigation_path",
        "entity",
      ].includes(key)
    )
      item.command = {
        command: "editor.action.triggerSuggest",
        title: t("Suggest values"),
      };
    return item;
  });
}
