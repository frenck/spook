import {
  CompletionItem,
  CompletionItemKind,
  SnippetString,
  type TextDocument,
  window,
} from "vscode";

import { t } from "../../../i18n.ts";
import { rangeOf } from "../../yaml/ranges.ts";
import type { KeySuggestion } from "../authoring/types.ts";
import { newId, snippetId } from "./new-id.ts";
import { idKeyAt, idWord, valuePlace } from "./places.ts";

// A new ID for a value that is still empty.
export function idItem(
  doc: TextDocument,
  offset: number,
  area: string | undefined,
) {
  const id = newId();
  const edit = valuePlace(doc, offset, area, id)?.edit;
  if (!edit) return;

  // VS Code puts the same text at every cursor, unless it is a snippet.
  const editor = window.activeTextEditor;
  const isMany = editor?.document === doc && editor.selections.length > 1;
  const item = new CompletionItem(
    isMany ? t("A new ID for every cursor") : id,
    CompletionItemKind.Value,
  );
  item.range = rangeOf(doc, edit);
  item.insertText = isMany
    ? new SnippetString(edit.text.replace(id, snippetId()))
    : edit.text;
  // Enter behind an ID that somebody types themselves should not replace it. So
  // it goes away while typing, except for who types what they look for.
  item.filterText = idWord;
  item.sortText = "0";
  item.detail = t("New unique ID");
  return item;
}

// A key together with a new ID behind it. Who wants another one types on.
export function withNewId(item: CompletionItem, key: string) {
  item.label = { label: key, description: t("With a new ID") };
  item.insertText = new SnippetString(key + ": " + snippetId());
}

// The other fields of an automation come from the home. It leaves out the ID, as
// it gives an automation that is made there its ID itself.
export function automationIdKey(
  doc: TextDocument,
  offset: number,
  area: string | undefined,
): KeySuggestion[] {
  if (idKeyAt(doc, offset, area) !== "id") return [];
  return [
    {
      key: "id",
      description: t(
        "Give the automation a unique, stable text ID to enable traces. Quote IDs made entirely of digits.",
      ),
      isId: true,
    },
  ];
}
